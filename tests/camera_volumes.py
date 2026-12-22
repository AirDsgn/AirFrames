"""Optional disk integration with three verified CC0 originals, repeated on two cards."""
import argparse
import json
from collections import Counter
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from bridgeqa import ROOT, editor
from camera_exif import GR3, compare
from camera_inputs import file_hash
from field_workflow import attach, reload
from import_safety import picker
from metadata_export import download
from metadata_schema import validate
from pentax_mono import inputs
from reconstruction import take_file
from restore_parts import restore_downloads


def check(page, root, files):
    attach(page)
    page.evaluate("()=>af.createProject('Серия с повторяющимися именами')")
    picker(page, list(files.values()))
    page.evaluate("""async()=>{
      const root=await navigator.storage.getDirectory();
      for(const label of ['Card A','Card B']){
        const card=await root.getDirectoryHandle(label,{create:true});
        for(const f of cardFiles.files){
          const item=await card.getFileHandle(f.name,{create:true});
          await f.stream().pipeTo(await item.createWritable());
        }
        await af.linked.pick(card);
      }
      if(af.errorLog.length)throw Error(af.errorLog[0]);
    }""")
    reload(page)
    assert page.evaluate("""af.photos.length===6&&new Set(af.photos.map(p=>p.sessionId)).size===2
       &&af.photos.every(p=>p.meta.previewOnly&&p.meta.headerBytes&&!p.meta.proxy)""")
    # The plan is generated before opening a single full-resolution RAW.
    index=download(page,root/'plan.zip',"""()=>{
      window.options={reconstruction:true,title:'Survey',format:'jpeg',mode:'full',
        original:true,separate:true,quality:1,neutral:true,metadata:{gps:false,time:'original'}};
      return af.exporter.start(af.photos,{...options,jsonOnly:true,destination:'zip'});
    }""")
    validate(index)
    with ZipFile(index) as archive:
        plan=json.loads(archive.read('Survey/metadata.json'))
    assert not plan['imagesWritten'] and page.evaluate('af.photos.every(p=>p.meta.previewOnly)')
    assert Counter(row['originalFileName'] for row in plan['photos'])=={name:2 for name in files}
    expected={row['id']:row for row in plan['photos']}
    print('PASS header-only plan, six different IDs, repeated camera filenames',flush=True)
    result=page.evaluate("""async()=>{
      const folder=await (await navigator.storage.getDirectory()).getDirectoryHandle('output',{create:true});
      const occupied=await folder.getFileHandle('Survey-001.zip',{create:true});
      const stream=await occupied.createWritable();
      await stream.write('previous output');await stream.close();
      const start=performance.now();
      const r=await af.exporter.start(af.photos,{...options,destination:'parts',
         stream:true,splitMiB:28},true,folder);
      if(await (await occupied.getFile()).text()!=='previous output')throw Error('File overwritten');
      if(af.errorLog.length)throw Error(af.errorLog[0]);
      return {seconds:(performance.now()-start)/1000,files:r.files,fragments:r.fragments};
    }""")
    print('Exported',result,flush=True)
    parts=result['files']
    assert len(parts)>=2
    assert parts[0]['name']!='Survey-001.zip'
    merged=root/'merged'
    names=set()
    for part in parts:
        item=root/part['name']
        take_file(page,'output',item.name,item)
        assert item.stat().st_size==part['size']<=28*1024**2
        with ZipFile(item) as z:
            assert not z.testzip() and not names.intersection(z.namelist())
            assert all(not Path(n).is_absolute() and '..' not in Path(n).parts for n in z.namelist())
            names.update(z.namelist())
            z.extractall(merged)
    assert len(list(merged.rglob('*.afparts.json')))==result['fragments']
    if result['fragments']:
        page.evaluate('()=>af.goHome()')
        joined=restore_downloads(page,merged,root)
        subprocess.run([sys.executable,ROOT/'tools/join_volumes.py',merged],check=True)
        assert len(joined)==result['fragments']
        for manifest in merged.rglob('*.afparts.json'):
            target=manifest.with_name(manifest.name.removesuffix('.afparts.json'))
            assert file_hash(joined[target.name])==file_hash(target)
        print('PASS browser and command line recovery, identical SHA-256',flush=True)
    assert len(list(merged.rglob('*.jpg')))==6
    validate(merged)
    output=json.loads((merged/'Survey/metadata.json').read_text(encoding='utf8'))
    assert output['imagesWritten'] and output['photoCount']==6
    assert {row['id'] for row in output['photos']}==expected.keys()
    checks=0
    for row in output['photos']:
        planned=expected[row['id']]
        for key in ('sessionId','originalFileName','relativePath','cameraId','cameraModel','lensModel',
                    'originalWidth','originalHeight','exportedWidth','exportedHeight','captureTimeOriginal',
                    'captureTimeCorrected','focalLengthMm','horizontalFovDeg','verticalFovDeg','rollDeg','pitchDeg'):
            assert row[key]==planned[key],(key,row[key],planned[key])
        checks+=compare(files[row['originalFileName']],merged/'Survey'/row['relativePath'])
    print('PASS original dimensions and names, no overwrite, ZIP cap, CRC, schema and',checks,'EXIF values')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('samples',type=Path,help='Directory with 3115.DNG, 7081.DNG and 7082.PEF')
    parser.add_argument('--native',action='store_true')
    options=parser.parse_args()
    ricoh=options.samples/'3115.DNG'
    if file_hash(ricoh)!=GR3:
        raise ValueError('Expected the verified CC0 3115.DNG')
    files={path.name:path for path in [ricoh,*inputs(options.samples,False)]}
    initial={name:file_hash(path) for name,path in files.items()}
    with TemporaryDirectory(prefix='airframes-volumes-') as tmp,editor(options.native) as page:
        check(page,Path(tmp),files)
    assert initial=={name:file_hash(path) for name,path in files.items()}
