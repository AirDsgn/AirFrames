"""Exercise real storage, reload during RAW import, cancellation and linked originals.

Only the isolated browser profile is written to. Optional --raw input is read-only.
"""
from pathlib import Path
import argparse
import hashlib
import numpy as np
from bridgeqa import editor, portable
from field_workflow import attach, ready, fixtures, reload, click
from fixtures import dng
from metadata_export import tags, download


def picker(p, paths):
    p.evaluate("""()=>{
        document.getElementById('cardFiles')?.remove();
        const el=document.createElement('input');el.id='cardFiles';
        el.type='file';el.multiple=true;el.hidden=true;document.body.append(el);
    }""")
    p.locator('#cardFiles').set_input_files(paths)


def abort_transactions(p):
    # Abort an actual transaction between an owner write and its descriptor,
    # both synchronously and from a later batch's success callback.
    attempt=p.evaluate("""async()=>{
        const log=[],unhandled=[],proto=IDBObjectStore.prototype,put=proto.put;
        const rejected=e=>unhandled.push(String(e.reason));
        window.addEventListener('unhandledrejection',rejected);
        try{
            for(const at of [1,72,129]){
                const key='test-rollback-'+at;
                const photos=Array.from({length:150},(_,i)=>({id:key+'-'+i,project:key,rating:2}));
                let count=0,caught=false,ended=false;
                proto.put=function(...args){
                    const request=put.apply(this,args);
                    if(this.name==='photos'&&++count===at){
                        this.transaction.addEventListener('abort',()=>ended=true,{once:true});
                        this.transaction.abort();
                    }
                    return request;
                };
                try{await af.db.write({preferences:[{id:key}],photos});}
                catch(e){caught=e.name==='Error'&&e.message.includes('Запись каталога прервана');}
                finally{proto.put=put;}
                const clean=!(await af.db.get('preferences',key))&&!(await af.db.list(key)).length&&
                  !(await af.db.related('photoData',key,true)).length;
                // Chromium runs a microtask checkpoint between listeners.
                // Observe both the rejection and the abort event after the
                // read transaction, independently of their callback order.
                log.push([count,caught,ended,clean]);
            }
            await new Promise(r=>setTimeout(r,30));
            return [log,unhandled];
        }finally{
            proto.put=put;
            window.removeEventListener('unhandledrejection',rejected);
        }
    }""")
    assert attempt==[[[i,True,True,True] for i in (1,72,129)],[]],attempt
    print('PASS interrupted IDB writes in batches 1–3, no partial rows or unhandled rejections')


def recover(p,root):
    attach(p)
    abort_transactions(p)
    path=root/'recover.dng'
    dng(path,np.tile(np.arange(3000,dtype=np.uint16)*21,(2000,1)))
    p.evaluate("()=>af.createProject('Восстановление')")
    picker(p,[path])
    # Navigate after the original's stream closes and before publishing its
    # descriptor. Do not wait for the indexer or for an explicit catalog flush.
    token=p.evaluate("""async()=>{
        window.work=af.addFiles([...cardFiles.files]);
        for(let i=0;i<2000;i++){
            const [row]=await af.db.all('ingest');
            if(row)try{
                const f=await af.db.original(row.id);
                if(f.size===row.size&&af.byId(row.id)?.pending)return row.id;
            }catch(e){if(e.name!=='NotFoundError')throw e;}
            await new Promise(r=>setTimeout(r,3));
        }
        return null;
    }""")
    assert token,'Missed journal transition'
    p.reload(wait_until='domcontentloaded')
    attach(p)
    ready(p,'af.project&&!af.imports.size&&af.photos.length===1&&!af.photos[0].pending',90)
    state=p.evaluate("""async()=>{
        const x=af.photos[0],file=await af.db.original(x.id);
        const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
        return [x.id,x.meta.linearBits,x.meta.width,x.meta.height,
          (await af.db.all('ingest')).length,Array.from(new Uint8Array(digest))];
    }""")
    assert state[:5]==[token,16,3000,2000,0],state[:5]
    assert bytes(state[5])==hashlib.sha256(path.read_bytes()).digest()
    # Simulate an incomplete stream and a previously published descriptor.
    # Do not let either overwrite a valid image.
    p.evaluate("""async()=>{
        const x=af.photos[0],row={project:x.project,originalName:x.originalName,size:x.meta.size,created:Date.now()};
        await af.db.write({ingest:['partial','absent',x.id].map(id=>({...row,id}))});
        await af.db.store('partial',new Blob(['short copy']));
    }""")
    # Read immediately when the opened project signals readiness. A reload
    # must never leave a race with a still-running journal reconciliation.
    reload(p)
    after=p.evaluate("""async()=>{
        const files=[];
        if(af.db.originals)for await(const k of af.db.originals.keys())files.push(k);
        else files.push((await af.db.original(af.photos[0].id))&&af.photos[0].id);
        return [af.photos.length,files,(await af.db.all('ingest')).length,(await af.db.all('cleanup')).length];
    }""")
    assert after==[1,[token],0,0],after
    assert not p.evaluate('af.errorLog')
    print('PASS interrupted import, SHA-256, stale + short + missing files',flush=True)


def cancel(p,root):
    pickup=p.locator('[data-action=stop-import]')
    picker(p,[root/'W-001.jpg'])
    p.evaluate("""()=>{window.adding=af.addFiles(Array(240).fill(cardFiles.files[0]))}""")
    ready(p,"af.imports.size>0&&af.photos.filter(x=>!x.pending).length>=3")
    pickup.first.click(timeout=10000)
    p.evaluate('()=>window.adding')
    info=p.evaluate("""async()=>{
        const ids=new Set(af.photos.map(x=>x.id)),orphans=[];
        for(const dir of [af.db.originals,af.db.proxies])if(dir)
            for await(const key of dir.keys())if(!ids.has(key))orphans.push(key);
        return [ids.size,af.project.count,af.photos.some(x=>x.pending),af.imports.size,
            (await af.db.all('ingest')).length,(await af.db.list(af.project.id)).length,orphans];
    }""")
    n=info[0]
    assert 3<=n<241 and info==[n,n,False,0,0,n,[]],info
    reload(p)
    assert p.evaluate('af.photos.length')==n
    # Repeat cancellation at different points around the first cache write.
    picker(p,[root/'W-001.jpg'])
    attempts=p.evaluate("""async()=>{
        const rows=[];
        for(const delay of [0,3,16,40]){
            let stopping=false;
            const deadline=performance.now()+20000;
            const added=af.addFiles(Array(24).fill(cardFiles.files[0]));
            while(!stopping){
                if(performance.now()>deadline)throw Error('Import never reached a cancellable state');
                const job=[...af.imports.values()][0];
                if(job&&af.photos.some(x=>x.processing)){
                    await new Promise(r=>setTimeout(r,delay));
                    job.cancel();stopping=true;
                }else await new Promise(r=>requestAnimationFrame(r));
            }
            await added;
            const ids=new Set(af.photos.map(p=>p.id)),orphans=[];
            if(af.db.originals){
                for(const folder of [af.db.originals,af.db.proxies])
                    for await(const key of folder.keys())if(!ids.has(key))orphans.push(key);
            }else{
                for(const file of await af.db.all('files')){
                    if(/^(originals|linear)\\//.test(file.id)&&!ids.has(file.id.split('/')[1]))orphans.push(file.id);
                }
            }
            rows.push([orphans,(await af.db.all('ingest')).length,(await af.db.all('cleanup')).length,
                (await af.db.list(af.project.id)).length===ids.size]);
        }
        return rows;
    }""")
    assert attempts==[[[],0,0,True]]*4,attempts
    for reconstruction in (False,True):
        p.evaluate("""async flag=>{
            const root=await navigator.storage.getDirectory();
            const dest=await root.getDirectoryHandle(flag?'cancel-3d':'cancel-plain',{create:true});
            const photos=Array(160).fill(shot('W-001'));
            const settings={reconstruction:flag,title:'Stop',mode:'full',format:'jpeg',quality:.94,
                neutral:true,destination:'folder',metadata:{json:true}};
            window.exporting=af.exporter.start(photos,settings,true,dest);
        }""",reconstruction)
        ready(p,"af.exporter.busy&&af.exporter.completed>=1")
        click(p,'stop-export')
        p.evaluate('()=>window.exporting')
        check=p.evaluate("""async flag=>{
            const root=await navigator.storage.getDirectory(),files=[];
            async function collect(dir){
                for await(const entry of dir.values()){
                    if(entry.kind==='directory')await collect(entry);
                    else files.push([entry.name,(await entry.getFile()).size]);
                }
            }
            await collect(await root.getDirectoryHandle(flag?'cancel-3d':'cancel-plain'));
            return [af.exporter.busy,af.exporter.cancelled,files];
        }""",reconstruction)
        assert check[:2]==[False,True] and 0<len(check[2])<160,check
        assert all(name.endswith('.jpg') and size>0 for name,size in check[2]),check
    assert not p.evaluate('af.errorLog')
    print('PASS cancelled import and ordinary + 3D exports, no abandoned files or success manifests',flush=True)


def references(p,root,out,raw):
    attach(p)
    p.evaluate("()=>af.createProject('Карта')")
    picker(p,[root/'W-001.jpg',*raw])
    # The OPFS card directory provides real browser FileSystemDirectoryHandles
    # in headless mode. No permissions or copies of the host directory are needed.
    active=p.evaluate("""async()=>{
        const root=await navigator.storage.getDirectory();
        const card=await root.getDirectoryHandle('card',{create:true});
        const dir=await card.getDirectoryHandle('DCIM',{create:true});
        for(const file of cardFiles.files){
            const copy=await dir.getFileHandle(file.name,{create:true});
            await file.stream().pipeTo(await copy.createWritable());
        }
        await af.linked.pick(card);
        const saved=await af.db.list(af.project.id);
        const duplicated=[];
        for(const dir of [af.db.originals,af.db.proxies])if(dir)
            for await(const key of dir.keys())duplicated.push(key);
        return [af.photos.length,(await af.db.related('folders',af.project.id)).length,
            saved.every(x=>!x.sourceHandle&&x.sourcePath?.join('/')==='DCIM/'+x.originalName&&!x.meta.proxy),
            duplicated,af.photos.filter(x=>x.meta.previewOnly).length];
    }""")
    assert active[:4]==[1+len(raw),1,True,[]],(active,p.evaluate('af.errorLog'))
    reload(p)
    assert p.evaluate('af.photos.every(x=>x.sourceHandle?.kind==="directory")')
    initial=p.evaluate("""()=>Object.fromEntries(af.photos.filter(p=>p.meta.headerBytes)
        .map(({name,meta:m})=>[name,[m.width,m.height,m.orientation,m.headerBytes,m.size]]))""")
    p.evaluate("()=>af.linked.access()")
    assert 'доступ открыт' in p.locator('#dialog').inner_text()
    p.screenshot(path=out/'folder.png')
    p.keyboard.press('Escape')
    for index,path in enumerate(raw):
        p.evaluate("name=>af.openDetail(af.photos.find(x=>x.name===name).id)",path.name)
        ready(p,'af.drawn===af.renderId&&!af.active.meta.previewOnly&&af.active.meta.linearBits===16',120)
        if path.name in initial:
            width,height,orientation,consumed,size=initial[path.name]
            assert p.evaluate('()=>{const m=af.active.meta;return [m.width,m.height,m.orientation]}')==[width,height,orientation]
            assert 0<consumed<=min(8*1024**2,size)
            print('PASS linked RAW',index+1,'header reads',consumed,'of',size,'bytes, geometry confirmed')
        target=out/f'raw-{index}.jpg'
        download(p,target,"()=>af.exporter.start([af.active],{format:'jpeg',mode:'long',longEdge:1000,quality:.92,single:true})")
        original=tags(path,False)
        result=tags(target)
        fields=['IFD0:Make','IFD0:Model']+['ExifIFD:'+name for name in (
            'DateTimeOriginal','SubSecTimeOriginal','OffsetTimeOriginal','LensMake','LensModel',
            'ISO','FocalLength','FocalLengthIn35mmFormat','FNumber','ExposureTime','ExposureCompensation',
            'ExposureProgram','ExposureMode','Flash','MeteringMode','WhiteBalance','DigitalZoomRatio')]
        if original.get('ExifIFD:LensInfo') and 'undef' not in str(original['ExifIFD:LensInfo']).lower():
            fields.append('ExifIFD:LensInfo')
        matched=0
        for key in fields:
            if key not in original:continue
            if key in ('ExifIFD:DigitalZoomRatio','ExifIFD:FocalLengthIn35mmFormat') and not original[key]:continue
            assert original[key]==result.get(key),(key,original[key],result.get(key))
            matched+=1
        print('PASS real RAW',index+1,'preserved photographic fields',matched,flush=True)
        assert result['IFD0:Orientation']==1
        assert all('SerialNumber' not in k and 'MakerNote' not in k for k in result)
        p.evaluate('()=>af.exitDetail()')
    target=download(p,out/'linked.jpg',"()=>af.exporter.start([shot('W-001')],{format:'jpeg',mode:'full',quality:.92,single:true})")
    assert tags(target)['ExifIFD:DateTimeOriginal']=='2026:12:19 14:55:01'
    error=p.evaluate("""async()=>{
        const dir=await af.survey.folders[0].handle.getDirectoryHandle('DCIM');
        const f=await dir.getFileHandle('W-001.jpg'),stream=await f.createWritable();
        await stream.write('another file');await stream.close();
        try{await af.exporter.start([shot('W-001')],{format:'jpeg',mode:'full',single:true});}
        catch(e){return e.message}
    }""")
    assert error and 'изменён' in error,error
    remaining=p.evaluate("""async()=>{
        const {id}=af.project,dir=af.survey.folders[0].handle;
        await af.goHome();await af.db.deleteProject(id);
        const card=await dir.getDirectoryHandle('DCIM'),names=[];
        for await(const k of card.keys())names.push(k);
        return [(await af.db.related('folders',id)).length,names.length];
    }""")
    assert remaining==[0,len(raw)+1],remaining
    print(f'PASS linked originals, {len(raw)} real RAW, {active[4]} deferred decodes, modification conflict + catalog deletion',flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('out',type=Path)
    parser.add_argument('--native',action='store_true')
    parser.add_argument('--html',type=Path)
    parser.add_argument('--raw',type=Path,nargs='+',default=[])
    args=parser.parse_args()
    root=fixtures(args.out/'fixtures')
    def browser():
        return portable(args.html) if args.html else editor(args.native)
    with browser() as p:
        recover(p,root)
        cancel(p,root)
    with browser() as p:
        references(p,root,args.out,args.raw)
