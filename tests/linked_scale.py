"""End-to-end linked-folder import. Synthetic but complete DNGs in a fresh disk profile."""
from datetime import datetime,timedelta
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse, json, struct, subprocess, time
import numpy as np
from PIL import Image
import tifffile
from bridgeqa import editor, portable
from field_workflow import attach, ready, reload
from import_safety import picker
from metadata_export import download, tags
from metadata_schema import validate

def template(out,index):
    width,height=192,128
    model=['RICOH GR IV Monochrome','PENTAX K-3 Mark III Monochrome'][index]
    path=out/f'model-{index}.dng'
    plane=np.tile(np.arange(width,dtype=np.uint16)*82,(height,1))+128
    plane[20+index*10:80,65:117]//=2
    fields=[(271,'s',0,'RICOH IMAGING COMPANY, LTD.',False),(272,'s',0,model,False),
        (274,'H',1,1,False),(50706,'B',4,(1,4,0,0),False),(50707,'B',4,(1,1,0,0),False),
        (50708,'s',0,model,False),(50714,'H',1,128,False),(50717,'I',1,16383,False),(254,'I',1,0,False)]
    tifffile.imwrite(path,plane,metadata=None,photometric=34892,extratags=fields,rowsperstrip=height)
    subprocess.run(['exiftool','-overwrite_original','-ISO=320','-ExposureTime=1/125','-FNumber=2.8',
        '-FocalLength='+('77' if index else '18.3'),'-ExifImageWidth=192','-ExifImageHeight=128',
        '-DateTimeOriginal=2026:12:19 14:55:01','-SubSecTimeOriginal=008','-OffsetTimeOriginal=+03:00',path],check=True)
    # Supply a real IFD1 JPEG, without editing the LinearRaw strip.
    jpg=BytesIO()
    Image.fromarray((plane/64).astype(np.uint8)).resize((96,64)).convert('RGB').save(jpg,'JPEG',quality=87)
    thumb=jpg.getvalue()
    b=bytearray(path.read_bytes())
    assert b[:2]==b'II' and b.count(b'2026:12:19 14:55:01')==1
    base=struct.unpack_from('<I',b,4)[0]
    end=base+2+12*struct.unpack_from('<H',b,base)[0]
    assert b[end:end+4]==bytes(4)
    struct.pack_into('<I',b,end,len(b))
    entries=[(254,4,1,1),(256,4,1,96),(257,4,1,64),(259,3,1,6),(262,3,1,6),(274,3,1,1),
        (513,4,1,len(b)+6+12*8),(514,4,1,len(thumb))]
    b+=struct.pack('<H',len(entries))+b''.join(struct.pack('<HHII',*e) for e in entries)+bytes(4)+thumb
    path.write_bytes(b)
    assert tags(path)['ExifTool:Validate']=='0 0 0'
    return path

def exercise(p,out,count):
    attach(p)
    p.evaluate("()=>af.createProject('Серия')")
    paths=[template(out,i) for i in range(2)]
    picker(p,paths)
    offsets=[f.read_bytes().index(b'2026:12:19 14:55:01') for f in paths]
    report={'count':count,'inputBytes':sum(f.stat().st_size for f in paths)*count//2}
    p.expose_function('milestone',lambda label,n:print(label,n,flush=True))
    report['cards']=p.evaluate("""async ([count,offsets])=>{
        const root=await navigator.storage.getDirectory(),report=[];
        for(let camera=0;camera<2;camera++){
            const start=performance.now(),card=await root.getDirectoryHandle('Card'+camera,{create:true});
            const folder=await card.getDirectoryHandle('DCIM',{create:true});
            const bytes=new Uint8Array(await cardFiles.files[camera].arrayBuffer());
            const encoder=new TextEncoder();
            let written=0;
            async function write(){
              for(;;){
                const i=written++;
                if(i>=count/2)return;
                const stamp=new Date(Date.UTC(2026,11,19,14,55,1+2*i+camera*38));
                const date=stamp.toISOString().slice(0,19).replaceAll('-',':').replace('T',' ');
                const file=await folder.getFileHandle(String(i+1).padStart(6,'0')+'.dng',{create:true});
                const data=bytes.slice();
                data.set(encoder.encode(date),offsets[camera]);
                const sink=await file.createWritable();
                await sink.write(data);
                await sink.close();
              }
            }
            await Promise.all(Array.from({length:6},write));
            const created=performance.now();
            await milestone('DNG files written',count/2);
            let next=500;
            const progress=setInterval(()=>{
              const n=[...af.imports.values()].at(-1)?.done;
              if(n>=next){milestone('Indexed',n);next+=500;}
            },1500);
            try{await af.linked.pick(card);}finally{clearInterval(progress);}
            if(af.errorLog.length)throw Error(af.errorLog.slice(0,2).join(', '));
            if(af.photos.length!==(camera+1)*count/2)throw Error('Incomplete ingest');
            report.push({writeMs:created-start,importMs:performance.now()-created});
            await milestone('Card complete',af.photos.length);
        }
        return report;
    }""",[count,offsets])
    start=datetime(2026,12,19,11,55,0)
    track=out/'test.gpx'
    track.write_text('<gpx creator="Test" version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>'+''.join(
        f'<trkpt lat="{10+i*.000001:.6f}" lon="20"><time>{(start+timedelta(seconds=i)).isoformat()}Z</time></trkpt>'
        for i in range(0,count+11,10))+'</trkseg></trk></gpx>',encoding='utf8')
    p.locator('#tracksInput').set_input_files(track)
    ready(p,"af.survey.tracks.length===1&&!af.imports.size")
    p.keyboard.press('Escape')
    p.evaluate("af.survey.change({sort:'time',clocks:{'pentax-k-3-mark-iii-monochrome':{seconds:-37}}},'Часы')")
    start=time.monotonic()
    reload(p)
    ready(p,'af.photos.length==='+str(count),90)
    report['reloadMs']=round(1000*(time.monotonic()-start))
    report['catalog']=p.evaluate("""async()=>{
        const shots=af.survey.ordered(),copies=[];
        for(const dir of [af.db.originals,af.db.proxies]){
            if(!dir)continue;
            for await(const key of dir.keys())copies.push(key);
        }
        if(!af.db.originals)copies.push(...(await af.db.all('files')).map(x=>x.id));
        return {deferred:shots.filter(p=>p.meta.previewOnly).length,
            headers:shots.filter(p=>p.meta.headerBytes>0&&!p.meta.linearBits).length,
            folders:af.survey.folders.length,tracks:af.survey.tracks.length,copies:copies.length,
            ready:shots.filter(p=>p.sourceHandle&&p.thumb?.size&&p.tile?.length).length};
    }""")
    catalog=report['catalog']
    assert catalog['folders']==2 and catalog['copies']==0 and catalog['tracks']==1,catalog
    assert catalog['deferred']==catalog['headers']==catalog['ready']==count,catalog
    report['summary']=p.evaluate("""async()=>{
        const root=await navigator.storage.getDirectory(),ordered=af.survey.ordered();
        const start=performance.now();
        const result=await af.exporter.start(ordered,{reconstruction:true,title:'Index',
          jsonOnly:true,mode:'full',format:'jpeg',original:true,separate:true,neutral:true,
          destination:'folder',metadata:{gps:true,time:'corrected'}},true,root);
        const elapsedMs=performance.now()-start;
        const dir=await root.getDirectoryHandle(result.folder);
        const json=await(await dir.getFileHandle('metadata.json')).getFile();
        const shots=JSON.parse(await json.text()).photos;
        const fail=shots.findIndex((p,i)=>p.id!==ordered[i].id||p.originalWidth!==192||p.originalHeight!==128||
          p.geometry.source!=='libraw-header'||p.focalLengthMm!==(i%2?77:18.3)||p.clockOffsetSeconds!==(i%2?-37:0)||
          Date.parse(p.captureTimeCorrected)!==Date.UTC(2026,11,19,11,55,i+1,8)||
          p.gpsSource!=='gpx-interpolated'||Math.abs(p.latitude-(10+(i+1.008)*.000001))>1e-9);
        if(fail!==-1)throw Error('Clock, order, optical data or GPS mismatch at '+fail);
        return {unique:new Set(shots.map(p=>p.relativePath)).size,bytes:json.size,elapsedMs,
            unchanged:ordered.filter(p=>p.meta.previewOnly).length};
    }""")
    assert report['summary']['unique']==report['summary']['unchanged']==count
    print('Confirmed timestamps, paths and interpolated GPS for all',count,flush=True)
    # The final two files have the same name in different directories.
    target=download(p,out/'Last.zip',"""()=>af.exporter.start(af.survey.ordered().slice(-2),
        {reconstruction:true,format:'jpeg',mode:'full',destination:'zip',title:'Last',
         neutral:true,quality:.96,original:true,separate:true,metadata:{camera:true,time:'corrected',gps:true}})""")
    validate(target)
    cdp=p.context.new_cdp_session(p)
    cdp.send('HeapProfiler.collectGarbage')
    report['heapMiB']=round(cdp.send('Runtime.getHeapUsage')['usedSize']/1048576,1)
    assert not p.evaluate('af.errorLog')
    (out/'linked.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print('PASS',report)

if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('output',type=Path)
    cli.add_argument('--count',type=int,default=10000)
    edition=cli.add_mutually_exclusive_group()
    edition.add_argument('--native',action='store_true')
    edition.add_argument('--html',type=Path)
    args=cli.parse_args()
    if not 4<=args.count<=50000 or args.count%2:
        cli.error('count must be an even integer from 4 through 50000')
    args.output.mkdir(parents=True,exist_ok=True)
    with TemporaryDirectory(prefix='af-linked-') as profile:
        with portable(args.html) if args.html else editor(args.native,profile=profile) as page:
            exercise(page,args.output,args.count)
