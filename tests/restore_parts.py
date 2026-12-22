"""Verify the recovery UI and native FileSystemDirectoryHandle path on a split photo and JSON."""
from pathlib import Path
import argparse
import json
from tempfile import TemporaryDirectory
import zlib

from bridgeqa import editor, portable
from field_workflow import click, ready
from metadata_fixtures import fixtures


def parts(root, relative, data):
    target=root/relative
    target.parent.mkdir(parents=True,exist_ok=True)
    crc=zlib.crc32(data)
    names=[]
    for i,chunk in enumerate((data[:len(data)//2],data[len(data)//2:]),1):
        fragment=target.with_name(target.name+f'.afpart-{i:05d}')
        fragment.write_bytes(chunk)
        names.append(fragment)
    desc=target.with_name(target.name+'.afparts.json')
    desc.write_text(json.dumps(dict(name=relative,bytes=len(data),parts=2,crc32=crc)),encoding='utf-8')
    return names,desc


def open_parts(page):
    click(page,'settings')
    click(page,'restore-parts','#dialog')
    assert page.locator('#joinPick').is_visible()
    if page.locator('#joinDisk').count():
        page.locator('#joinDisk').uncheck()


def select(page,root):
    with page.expect_file_chooser() as choose:
        page.locator('#joinPick').click()
    choose.value.set_files(root)
    page.locator('#joinStart').wait_for(state='visible',timeout=10000)


def inspect(page,out,name):
    for width,height in [(1280,800),(390,700),(320,495)]:
        page.set_viewport_size({'width':width,'height':height})
        dialog=page.locator('#dialog')
        dialog.screenshot(path=out/(name+f'-{width}.png'),animations='disabled')
        assert page.evaluate("""()=>[...document.querySelectorAll(
          '#dialog .modal-content,#dialog .modal-footer,#dialog button,#dialog a,#joinItems'
        )].every(n=>n.scrollWidth<=n.clientWidth+2)""")
    page.set_viewport_size({'width':1280,'height':800})


def restore_downloads(page,root,out,layout=False):
    open_parts(page)
    select(page,root)
    if layout:
        inspect(page,out,'selected')
    page.locator('#joinStart').click()
    ready(page,"!document.getElementById('joinPick').disabled")
    assert not page.locator('#joinItems .form-error').count(),page.locator('#joinItems').inner_text()
    found={}
    if layout:
        inspect(page,out,'complete')
    for a in page.locator('#joinItems a').all():
        with page.expect_download() as event:
            a.click()
        name=event.value.suggested_filename
        assert name not in found and Path(name).name==name
        target=out/name
        event.value.save_as(target)
        found[name]=target
    page.keyboard.press('Escape')
    return found


def ui(page,root,out):
    original=(fixtures(out/'charts')/'W-001.jpg').read_bytes()
    data=json.dumps({'photos':[{'id':str(i)} for i in range(10240)]}).encode()
    entry='Серия/photos/Основная/Фасад (2).jpg'
    chunks,info=parts(root,entry,original)
    parts(root,'Серия/metadata.json',data)
    found=restore_downloads(page,root,out,True)
    assert set(found)=={'Фасад (2).jpg','metadata.json'}
    assert found['Фасад (2).jpg'].read_bytes()==original
    assert found['metadata.json'].read_bytes()==data
    assert not (root/entry).exists() and not (root/'Серия/metadata.json').exists()

    def expect_issue(message):
        open_parts(page)
        select(page,root)
        page.locator('#joinStart').click()
        ready(page,"!document.getElementById('joinPick').disabled")
        assert page.locator('#joinItems a').count()==1
        assert message in page.locator('#joinItems .form-error').inner_text()
        page.keyboard.press('Escape')

    tail=chunks[1].read_bytes()
    chunks[1].unlink()
    expect_issue('Не найдена часть')
    chunks[1].write_bytes(tail[:-1])
    expect_issue('Размер собранного файла не совпал')
    chunks[1].write_bytes(bytes([tail[0]^1])+tail[1:])
    expect_issue('CRC32')
    chunks[1].write_bytes(tail)
    desc=json.loads(info.read_text())
    desc['name']='../'+desc['name']
    info.write_text(json.dumps(desc))
    expect_issue('описание фрагментов')
    info.write_text('{')
    expect_issue('описание фрагментов')
    print('PASS downloads, JPEG and JSON bytes, three widths, missing, corrupt, invalid and unsafe parts')


def directory(page):
    # Genuine OPFS handles in an isolated test profile. No native picker substitution.
    result=page.evaluate("""async()=>{
      const {partSets,restoreFile}=await import('/src/core/restore.js');
      const {crc32}=await import('/src/core/archive.js');
      const root=await navigator.storage.getDirectory();
      const f=await root.getDirectoryHandle('parts',{create:true});
      const sub=await f.getDirectoryHandle('2026',{create:true});
      const write=async(name,data)=>{
        const stream=await (await sub.getFileHandle(name,{create:true})).createWritable();
        await stream.write(data);await stream.close();
      };
      const name='metadata.json', desc=name+'.afparts.json', a='{"a":',b='"Прогулка"}';
      const data=new Blob([a,b]);
      await write(name+'.afpart-00001',a);await write(name+'.afpart-00002',b);
      await write(desc,JSON.stringify({name:'2026/'+name,parts:2,bytes:data.size,crc32:await crc32(data)}));
      const ctrl=new AbortController(),cancel=new AbortController();
      const [set]=await partSets(f,ctrl.signal);
      let stopped=false;
      try{await restoreFile(set,cancel.signal,()=>cancel.abort());}catch(e){stopped=e.name==='AbortError';}
      if(!stopped)throw Error('Cancellation not observed');
      try{await sub.getFileHandle(name);throw Error('Destination created on cancellation');}
      catch(e){if(e.name!=='NotFoundError')throw e;}
      const first=await restoreFile(set,ctrl.signal);
      const get=async()=>await (await (await sub.getFileHandle(name)).getFile()).text();
      if(!first.written||await get()!==a+b)throw Error('Incorrect result');
      if(!(await restoreFile(set,ctrl.signal)).existing)throw Error('Retry wrote again');
      await write(name,'different');
      let refused=false;
      try{await restoreFile(set,ctrl.signal);}catch(e){refused=e.message.includes('уже существует');}
      if(!refused||await get()!=='different')throw Error('Existing file modified');
      for(const bad of ['.hidden.jpg','launch.exe','NUL.jpg','data.cmd','test.html','foo.jpg:alt']){
        let ok=false;
        try{await partSets([new File([a],bad+'.afparts.json')],ctrl.signal);}catch{ok=true;}
        if(!ok)throw Error('Unsafe name '+bad);
      }
      const names=[];
      for await (const key of sub.keys())names.push(key);
      return names.sort();
    }""")
    assert result==['metadata.json','metadata.json.afpart-00001','metadata.json.afpart-00002','metadata.json.afparts.json']
    print('PASS disk folder, cancel and retry, matching existing, conflict, reserved names, no overwrite')


if __name__=='__main__':
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('out',type=Path)
    launch=ap.add_mutually_exclusive_group()
    launch.add_argument('--native',action='store_true')
    launch.add_argument('--html',type=Path)
    args=ap.parse_args()
    args.out.mkdir(parents=True,exist_ok=True)
    with TemporaryDirectory() as tmp:
        ctx=portable(args.html) if args.html else editor(args.native)
        with ctx as page:
            ui(page,Path(tmp)/'Series',args.out)
            if not args.html:
                directory(page)
