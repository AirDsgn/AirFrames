"""Real single-channel LinearRaw DNG containers, synthetic pixels and EXIF."""
from pathlib import Path
import argparse
import json
import hashlib
import subprocess
from zipfile import ZipFile
import numpy as np
from PIL import Image
import tifffile
from bridgeqa import editor, portable
from field_workflow import attach,ready,reload,fixtures
from metadata_export import download,tags

def make_dng(path,model,vertical,width=960,height=640):
    ramp=np.linspace(0,959*14,width,dtype=np.uint16)+128
    plane=np.tile(ramp,(height,1))
    plane[height*180//640:height*405//640,width//6:width*5//12]//=2
    # LinearRaw is a one-component image without a colour filter array.
    fields=[(271,'s',0,'RICOH IMAGING COMPANY, LTD.',False),(272,'s',0,model,False),
        (274,'H',1,6 if vertical else 1,False),(50706,'B',4,(1,4,0,0),False),
        (50707,'B',4,(1,1,0,0),False),(50708,'s',0,model,False),(50714,'H',1,128,False),
        (50717,'I',1,16383,False),(254,'I',1,0,False)]
    path.parent.mkdir(parents=True,exist_ok=True)
    tifffile.imwrite(path,plane,metadata=None,photometric=34892,extratags=fields,rowsperstrip=len(plane))
    subprocess.run(['exiftool','-overwrite_original','-ISO=320','-ExposureTime=1/125','-ExposureCompensation=-1/3',
        '-FNumber=2.8','-FocalLength='+('77' if vertical else '18.3'),
        '-LensModel='+('smc PENTAX-FA 77mm F1.8 Limited' if vertical else 'GR IV LENS 18.3mm F2.8'),
        f'-ExifImageWidth={width}',f'-ExifImageHeight={height}',
        '-DateTimeOriginal=2026:12:19 14:55:'+('38' if vertical else '01'),'-SubSecTimeOriginal=008',
        '-OffsetTimeOriginal=+03:00','-SerialNumber=TEST-PRIVATE',path],check=True)
    with tifffile.TiffFile(path) as f:
        assert f.pages[0].samplesperpixel==1 and f.pages[0].photometric==34892

def check(p,root,out,full=False):
    w,h=(6192,4128) if full else (960,640)
    attach(p)
    p.evaluate("()=>af.createProject('Две карты')")
    files=[]
    for folder,model,vertical in [('one','RICOH GR IV Monochrome',False),('two','PENTAX K-3 Mark III Monochrome',True)]:
        path=root/folder/'IMGP0001.dng'
        make_dng(path,model,vertical,w,h)
        files.append(hashlib.sha256(path.read_bytes()).hexdigest())
        p.locator('#files').set_input_files(path)
        ready(p,'af.photos.length==='+str(len(files))+'&&!af.imports.size||af.errorLog.length',150 if full else 60)
        assert not p.evaluate('af.errorLog'),p.evaluate('af.errorLog')
    reload(p)
    assert p.evaluate("af.photos.every(x=>x.meta.linearBits===16&&x.meta.codec.startsWith('LibRaw')&&x.meta.focal>0&&x.meta.rawChannels===1)")
    assert p.evaluate("af.photos.map(s=>[s.meta.width,s.meta.height])")==[[w,h],[h,w]]
    # Old profiles can include a dark cached plane, which must not survive
    # the fix. Leave the original DNG and all user edits untouched.
    p.evaluate("""async()=>{
        const id=af.photos[0].id,row=await af.db.get('photos',id);
        delete row.meta.rawChannels; delete row.meta.monochrome;
        row.rating=4;row.meta.wb=[0,1,0];row.thumbRevision=row.revision;
        const proxy=row.meta.proxy;
        await af.db.store(id,new Blob([new Uint8Array(proxy.w*proxy.h*16)]),af.db.proxies||'linear');
        await af.db.write({photos:[row]});
    }""")
    reload(p)
    ready(p,"af.photos[0].meta.rawChannels===1&&af.photos[0].meta.proxy&&!af.dirtyThumbs.size",150 if full else 45)
    assert p.evaluate("""async()=>{
        const id=af.photos[0].id,dir=af.db.proxies;
        const blob=dir?await (await dir.getFileHandle(id)).getFile():await af.db.binary('linear',id);
        return af.photos[0].rating===4&&new Float32Array(await blob.arrayBuffer()).some(x=>x>.25);
    }""")
    p.locator('#tracksInput').set_input_files(root/'walk-1.1.gpx')
    ready(p,"af.survey.tracks.length===1&&!af.imports.size")
    p.keyboard.press('Escape')
    p.evaluate("af.survey.change({clocks:{'pentax-k-3-mark-iii-monochrome':{seconds:-37}}},'Часы')")
    target=download(p,out/'raw.zip',"""()=>af.exporter.start(af.photos,{reconstruction:true,format:'jpeg',mode:'full',
        destination:'zip',title:'RAW',neutral:true,quality:.97,original:true,separate:false,track:false,
        metadata:{camera:true,time:'corrected',gps:true}})""")
    with ZipFile(target) as z:
        assert z.testzip() is None
        data=json.loads(z.read('RAW/metadata.json'))
        assert sorted(x['exportedFileName'] for x in data['photos'])==['IMGP0001 (2).jpg','IMGP0001.jpg']
        for i,row in enumerate(data['photos']):
            assert row['monochrome'] and row['cameraId']==['ricoh-gr-iv-monochrome','pentax-k-3-mark-iii-monochrome'][i]
            assert abs(row['horizontalFovDeg']-[64.963,11.495][i])<.03
            assert row['captureTimeCorrected']=='2026-12-19T14:55:01.008+03:00'
            assert row['gpsSource']=='gpx-interpolated'
            target=out/row['exportedFileName']
            target.write_bytes(z.read('RAW/'+row['relativePath']))
            m=tags(target)
            assert m['ExifTool:Validate']=='0 0 0' and m['ExifIFD:DateTimeOriginal']=='2026:12:19 14:55:01'
            assert m['ExifIFD:LensModel']==row['lensModel'] and m['IFD0:Orientation']==1
            assert b'TEST-PRIVATE' not in target.read_bytes()
            with Image.open(target) as image:
                assert image.size==[(w,h),(h,w)][i]
                assert (m['ExifIFD:ExifImageWidth'],m['ExifIFD:ExifImageHeight'])==image.size
                assert (row['exportedWidth'],row['exportedHeight'])==image.size
                pixels=np.asarray(image.convert('RGB'))
                assert np.max(np.ptp(pixels,axis=2))<=2 and np.ptp(pixels)>180
                # The gradient turns through 90 degrees on the vertical frame.
                strip=(pixels[:,50,0] if i else pixels[50,:,0])
                assert abs(int(strip[0])-int(strip[-1]))>180
    stored=p.evaluate("""async()=>Promise.all(af.photos.map(async x=>{
        const data=await (await af.db.original(x.id)).arrayBuffer();
        return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
    }))""")
    assert stored==files
    print(f'PASS two {w}×{h} 1-channel DNGs, 16-bit decode, 90° orientation, 18.3/77 mm, -37 s, GPX, duplicate filenames and unchanged originals')

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('out',type=Path)
    parser.add_argument('--native',action='store_true')
    parser.add_argument('--html',type=Path)
    parser.add_argument('--full',action='store_true',help='two 6192 × 4128 synthetic LinearRaw frames')
    args=parser.parse_args()
    with portable(args.html) if args.html else editor(args.native) as p:
        check(p,fixtures(args.out/'fixtures'),args.out,args.full)
