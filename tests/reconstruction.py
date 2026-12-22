"""Check the 3D export against the actual JPEG, ZIP and directory contents."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile
from xml.etree import ElementTree
import numpy as np
from PIL import Image
from bridgeqa import ROOT,editor,portable
from field_workflow import ready,click,load,fixtures,attach
from metadata_export import download,tags

def take_file(p,folder,name,path):
    with p.expect_download() as start:
        p.evaluate("""async ([folder,name])=>{
          let h=await navigator.storage.getDirectory();
          for(const k of folder.split('/').filter(Boolean))h=await h.getDirectoryHandle(k);
          const blob=await (await h.getFileHandle(name)).getFile();
          const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;
          a.click();
        }""",[folder,name])
    start.value.save_as(path)

def package(p,root,out):
    load(p,root)
    p.locator('#tracksInput').set_input_files([root/'walk-1.1.gpx'])
    ready(p,"af.survey.tracks.length===1&&!af.imports.size")
    p.keyboard.press('Escape')
    p.evaluate("""()=>{
      const r=shot('W-001'),a=shot('A-002');
      af.survey.change({clocks:{'pentax-k-3-mark-iii-monochrome':{seconds:-37}}},'Часы');
      af.project.collections=[{id:'walk',name:'Прогулка'}];
      const rows=[r,a].map(p=>({id:p.id,before:{name:p.name,collections:[]},after:{
        name:'Одинаковое',originalName:'same.jpg',collections:['walk']}}));
      rows[1].after.association={referencePhotoId:r.id,status:'confirmed',method:'manual'};
      af.applyChanges(rows,'Имена');
      af.select([a.id],a.id);
      af.adjust({Exposure2012:1,crop:{...a.state.crop,w:.5,h:.75,x:.15,y:.1,angle:4}},true,'Проверка кропа');
      window.firstId=r.id;window.secondId=a.id;
    }""")
    def open3d():
        click(p,'full-export')
        click(p,'reconstruction')
    open3d()
    assert p.input_value('#scope3D')=='selection'
    p.select_option('#scope3D','walk')
    p.fill('#title3D','Series 01')
    p.check('#gps3D')
    p.check('#track3D')
    p.select_option('#destination3D','zip')
    if p.locator('#disk3D').count():p.uncheck('#disk3D')
    p.wait_for_timeout(200)
    p.screenshot(path=out/'technical.png')
    p.locator('#dialog').screenshot(path=out/'dialog-technical.png',animations='disabled')
    with p.expect_download() as start:p.click('#begin3D')
    start.value.save_as(out/'series.zip')
    with ZipFile(out/'series.zip') as z:
        base='Series 01/'
        assert z.testzip() is None
        names=z.namelist()
        assert len(names)==6,names
        data=json.loads(z.read(base+'metadata.json'))
        assert data['schemaVersion']=='1.0.0' and data['processing']=='neutral'
        assert data['trackIncluded'] and data['photoCount']==len(data['photos'])==2 and data['imagesWritten']
        cameras=json.loads(z.read(base+'cameras.json'))['cameras']
        assert len(cameras)==2
        assert all(r['monochrome'] and r['sensorWidthMm']==23.3 for r in cameras)
        groups=json.loads(z.read(base+'groups.json'))['groups']
        assert len(groups)==1 and groups[0]['referencePhotoId']==p.evaluate('firstId')
        assert groups[0]['members'][0]['photoId']==p.evaluate('secondId')
        assert groups[0]['members'][0]['status']=='confirmed'
        route=ElementTree.fromstring(z.read(base+'track.gpx'))
        assert route.find('.//{*}trk/{*}name').text==next(r['track']['id'] for r in data['photos'] if r.get('track'))
        assert len(route.findall('.//{*}trkseg'))==2 and len(route.findall('.//{*}trkpt'))==6
        assert len({r['relativePath'] for r in data['photos']})==2
        for row in data['photos']:
            name=base+row['relativePath']
            assert name in names and row['exportedFileName']=='same.jpg' and row['originalFileName']=='same.jpg'
            assert row['groupId']==groups[0]['id']
            assert row['geometry']['crop']['width']==1
            target=out/(row['cameraId']+'.jpg')
            target.write_bytes(z.read(name))
            exif=tags(target)
            assert exif['IFD0:Model']==row['cameraModel'] and exif['IFD0:Orientation']==1
            assert exif['ExifIFD:DateTimeOriginal']=='2026:12:19 14:55:01'
            with Image.open(target) as image:
                assert image.size==(row['exportedWidth'],row['exportedHeight'])
            if row['id']==p.evaluate('secondId'):
                assert row['gpsSource']=='gpx-interpolated' and row['referencePhotoId']==p.evaluate('firstId')
                assert row['azimuthDeg'] is None and row['courseDeg']==270
                assert row['exportedHeight']==480 and row['exportedWidth']==320
            else:
                assert row['azimuthDeg']==190 and row['gpsSource']=='exif'
    open3d()
    assert not p.is_checked('#gps3D')
    p.select_option('#scope3D','walk')
    p.fill('#title3D','Art')
    p.select_option('#look3D','edited')
    p.select_option('#size3D','limit')
    p.fill('#long3D','270')
    p.uncheck('#names3D')
    p.uncheck('#folders3D')
    p.screenshot(path=out/'art.png')
    with p.expect_download() as start:p.click('#begin3D')
    start.value.save_as(out/'art.zip')
    with ZipFile(out/'art.zip') as z:
        assert 'Art/track.gpx' not in z.namelist()
        edited=json.loads(z.read('Art/metadata.json'))['photos']
        assert {r['id'] for r in edited}=={r['id'] for r in data['photos']}
        assert {r['exportedFileName'] for r in edited}=={'Одинаковое.jpg','Одинаковое (2).jpg'}
        for row in edited:
            assert row['gpsSource'] is None and row['latitude'] is None
            with Image.open(z.open('Art/'+row['relativePath'])) as image:
                assert image.size==(row['exportedWidth'],row['exportedHeight']) and max(image.size)==270
                assert 34853 not in image.getexif()
            if row['id']==p.evaluate('secondId'):
                assert row['exportedWidth']==120 and row['exportedHeight']==270,row
                assert row['geometry']['crop']['width']==.5 and row['geometry']['straightenDeg']==4
    open3d()
    p.select_option('#scope3D','all')
    p.check('#onlyJson')
    assert not p.is_enabled('#track3D')
    p.fill('#title3D','Metadata')
    with p.expect_download() as start:p.click('#begin3D')
    start.value.save_as(out/'metas.zip')
    with ZipFile(out/'metas.zip') as z:
        assert len(z.namelist())==3
        doc=json.loads(z.read('Metadata/metadata.json'))
        assert not doc['imagesWritten'] and len(doc['photos'])==6
        assert all(r['captureTimeExported'] is None for r in doc['photos'])
        empty=next(r for r in doc['photos'] if r['originalFileName']=='Empty.jpg')
        assert all(empty[k] is None for k in ['horizontalFovDeg','verticalFovDeg','focalLengthMm','cameraModel','cameraHeightM','monochrome','captureTimeCorrected'])
    # Metadata-only remains useful offline even if the original isn't on the machine.
    nonexistent="""()=>af.exporter.start([{...af.photos[0],id:'detached-file',sourceHandle:null}],
      {...af.exporter.last.settings,title:'Offline'})"""
    download(p,out/'offline.zip',nonexistent)
    with ZipFile(out/'offline.zip') as z:
        assert json.loads(z.read('Offline/metadata.json'))['photos'][0]['id']=='detached-file'
    for w,h in [(412,740),(1170,640)]:
        p.set_viewport_size({'width':w,'height':h})
        p.evaluate("af.exporter.show(false)")
        click(p,'reconstruction')
        p.select_option('#destination3D','parts')
        assert p.input_value('#split3D')=='28'
        p.wait_for_timeout(170)
        assert not p.evaluate("document.querySelector('#dialog .modal-content').scrollWidth>document.querySelector('#dialog .modal-content').clientWidth+1")
        p.screenshot(path=out/f'parts-{w}.png')
        p.keyboard.press('Escape')
    print('OK · 3D catalog, scopes, art vs neutral, real paths, GPX, privacy and no-render JSON',flush=True)
    if not p.evaluate('!!navigator.storage.getDirectory'):return
    # The native File System API (in an isolated origin's private file system).
    p.evaluate("""async()=>{
      window.dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('out',{create:true});
      window.cfg={reconstruction:true,mode:'full',title:'Survey',original:true,separate:false,
         neutral:true,format:'jpeg',quality:1,destination:'folder',metadata:{exif:true,json:true,gps:false}};
      await dir.getDirectoryHandle('Survey',{create:true});
      await af.exporter.start(af.photos,cfg,true,dir);
    }""")
    assert p.evaluate("af.exporter.last.folder")=='Survey (2)'
    saved=p.evaluate("""async()=>{
      const f=await dir.getDirectoryHandle('Survey (2)');
      const d=JSON.parse(await (await (await f.getFileHandle('metadata.json')).getFile()).text());
      const photos=await f.getDirectoryHandle('photos');
      const contents=[];
      for(const row of d.photos)contents.push((await (await photos.getFileHandle(row.exportedFileName)).getFile()).size);
      return contents;
    }""")
    assert len(saved)==6 and min(saved)>100
    rng=np.random.default_rng(43)
    Image.fromarray(rng.integers(0,256,(1150,1750,3),np.uint8)).save(root/'Noise.png')
    p.locator('#files').set_input_files(root/'Noise.png')
    ready(p,"!!shot('Noise')&&!af.imports.size")
    p.evaluate("""async()=>af.exporter.start([shot('Noise'),...af.photos.slice(0,2)],
      {...cfg,destination:'parts',title:'Max',splitMiB:1},true,dir)""")
    parts=p.evaluate("af.exporter.last.files")
    extract=out/'unpacked'
    assert len(parts)>=2 and max(f['size'] for f in parts)<=1048576
    assert p.evaluate("af.exporter.last.fragments")>0
    for part in parts:
        path=out/part['name']
        take_file(p,'out',part['name'],path)
        assert path.stat().st_size==part['size']
        with ZipFile(path) as z:
            assert z.testzip() is None
            z.extractall(extract)
    subprocess.run([sys.executable,ROOT/'tools/join_volumes.py',extract],check=True)
    for row in json.loads((extract/'Max/metadata.json').read_text())['photos']:
        with Image.open(extract/'Max'/row['relativePath']) as im:
            assert im.size==(row['exportedWidth'],row['exportedHeight'])
    print('OK · non-overwriting folder, split archive cap, manifest, oversized single photo and reassembly',flush=True)
    if not a.large:return
    # A genuine 28 MiB cap, no fragmented entries. All eight JPEGs are developed.
    p.evaluate("""async()=>{
      const items=Array.from({length:10},(_,i)=>({...shot('Noise'),name:'Shot '+i+'.png',originalName:'Noise.png'}));
      await af.exporter.start(items,{...cfg,original:false,destination:'parts',title:'Limit',splitMiB:28},true,dir);
    }""")
    parts=p.evaluate('af.exporter.last.files')
    assert 2<=len(parts)<5 and p.evaluate('!af.exporter.last.fragments')
    all_names=[]
    for part in parts:
        target=out/part['name']
        take_file(p,'out',part['name'],target)
        assert target.stat().st_size==part['size']<=28*1048576
        with ZipFile(target) as z:
            assert z.testzip() is None
            all_names.extend(z.namelist())
    assert len(set(all_names))==13
    print('OK · 28 MiB disk ZIPs',parts)

if __name__=='__main__':
    arg=argparse.ArgumentParser()
    arg.add_argument('out',type=Path)
    arg.add_argument('--native',action='store_true')
    arg.add_argument('--html',type=Path)
    arg.add_argument('--large',action='store_true')
    a=arg.parse_args()
    a.out.mkdir(exist_ok=True,parents=True)
    with portable(a.html) if a.html else editor(a.native) as p:
        p.on('pageerror',lambda e:print('Browser error',str(e)[:320],flush=True))
        try:package(p,fixtures(a.out/'fixtures'),a.out)
        except Exception:
            p.screenshot(path=a.out/'failure.png')
            raise
