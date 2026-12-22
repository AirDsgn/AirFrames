"""Independent verification of written image tags, scan payloads, 16-bit samples and privacy."""
from pathlib import Path
from zipfile import ZipFile
import json, argparse, subprocess, hashlib
from PIL import Image
from bridgeqa import editor,portable
from field_workflow import load,fixtures,click,ready

def jpeg_scan(data):
    """Bytes after the first SOS marker. A TIFF or ICC field can itself contain FF DA."""
    assert data.startswith(b'\xff\xd8') and data.endswith(b'\xff\xd9')
    pos = 2
    while pos < len(data):
        assert data[pos] == 0xff, 'Expected a JPEG marker'
        while pos < len(data) and data[pos] == 0xff:
            pos += 1
        assert pos < len(data)
        marker = data[pos]
        pos += 1
        if marker == 0xda:
            return data[pos:]
        if marker == 1 or 0xd0 <= marker <= 0xd7:
            continue
        size = int.from_bytes(data[pos:pos+2], 'big')
        assert size >= 2 and pos + size <= len(data)
        pos += size
    raise AssertionError('Missing JPEG SOS marker')

def tags(path,validate=True):
    command=['exiftool','-j','-n','-a','-G1']
    if validate:command+=['-validate','-warning','-all']
    return json.loads(subprocess.check_output(command+[str(path)]))[0]

def download(p,target,expression):
    with p.expect_download(timeout=120000) as started:
        p.evaluate(expression)
    started.value.save_as(target)
    return target

def unread_legacy(p,out):
    # Use an actual original already in storage, but give the exporter a
    # partial 1.1.3 row, as if a background upgrade were still in progress.
    for package in (False,True):
        options=dict(format='jpeg',mode='full',quality=.94,metadata=dict(gps=True,json=True,time='corrected'))
        if package:
            options.update(reconstruction=True,neutral=True,separate=True,original=True,
                           title='Legacy',destination='zip')
        path=download(p,out/('early-3d.zip' if package else 'early.zip'),"""async()=>{
            const src=shot('A-002');
            const {width,height,orientation,size,bits,format,kelvin}=src.meta;
            const meta={width,height,orientation,size,bits,format,kelvin};
            await af.exporter.start([{...src,meta}],"""+json.dumps(options)+""");
            if(meta.clock||meta.gps||meta.metadataVersion)throw Error('Modified the input descriptor');
        }""")
        with ZipFile(path) as z:
            base='Legacy/' if package else ''
            row=json.loads(z.read(base+'metadata.json'))['photos'][0]
            name=row['relativePath']
            if package:
                assert name.startswith('photos/PENTAX K-3 Mark III Monochrome/')
                assert json.loads(z.read(base+'cameras.json'))['cameras'][0]['id']==row['cameraId']
            image=path.with_suffix('.jpg')
            image.write_bytes(z.read(base+name))
            m=tags(image)
            assert row['clockOffsetSeconds']==-37 and row['gpsSource']=='gpx-interpolated',row
            assert m['ExifIFD:DateTimeOriginal']=='2026:12:19 14:55:01'
            assert m['IFD0:Model']==row['cameraModel'] and 'GPS:GPSLatitude' in m
            assert m['IFD0:Orientation']==1 and row['exportedWidth']==320
    print('PASS early export before legacy metadata scan, JPEG, JSON, camera folder, GPX and correction')

def check(p,root,out):
    load(p,root)
    original=hashlib.sha256((root/'W-001.jpg').read_bytes()).hexdigest()
    p.evaluate("""()=>{
        const a=shot('A-002');
        af.survey.change({clocks:{'pentax-k-3-mark-iii-monochrome':{seconds:-37}}},'Часы');
        af.select([shot('W-001').id],shot('W-001').id);
    }""")
    p.locator('#tracksInput').set_input_files([root/'walk-1.1.gpx'])
    ready(p,"af.survey.tracks.length===1&&!af.imports.size")
    p.keyboard.press('Escape')
    for fmt,ext in [('jpeg','jpg'),('png','png'),('webp','webp'),('tiff','tif')]:
        target=out/('tagged.'+ext)
        bare=out/('untagged.'+ext)
        for enabled,path in [(True,target),(False,bare)]:
            options=dict(format=fmt,mode='full',quality=.95,single=True,metadata=dict(gps=True,exif=enabled))
            download(p,path,"()=>af.exporter.start([shot('W-001')],"+json.dumps(options)+")")
        m=tags(target)
        (out/(ext+'.json')).write_text(json.dumps(m,indent=2),encoding='utf-8')
        print(fmt,[(k,v) for k,v in m.items() if 'Validate' in k or 'Warning' in k],flush=True)
        assert m['ExifTool:Validate']=='0 0 0'
        assert m['IFD0:Orientation']==1 and m['IFD0:Model']=='RICOH GR IV Monochrome',m
        assert m['ExifIFD:LensModel'].startswith('GR IV') and m['ExifIFD:FocalLength']==18.3
        assert m['ExifIFD:SubSecTimeOriginal']=='008' and m['ExifIFD:OffsetTimeOriginal']=='+03:00'
        assert m['ExifIFD:DateTimeOriginal']=='2026:12:19 14:55:01'
        assert abs(m['ExifIFD:ExposureCompensation']+1/3)<1e-6
        assert m['GPS:GPSTrack']==72 and m['GPS:GPSImgDirection']==190
        assert m['Composite:GPSLatitude']==50.25 and m['Composite:GPSLongitude']==-7.5
        assert m['Composite:GPSAltitude']==-4.5
        assert m['GPS:GPSHPositioningError']==2.3
        assert m['GPS:GPSProcessingMethod']=='GPS'
        assert b'DO-NOT-COPY' not in target.read_bytes()
        assert all(not any(word in key for word in ['SerialNumber','ThumbnailImage','MakerNote']) for key in m)
        b=tags(bare,False)
        assert not any(k.startswith(('GPS:','ExifIFD:')) or k in ['IFD0:Make','IFD0:Model'] for k in b)
        if fmt=='jpeg':
            assert jpeg_scan(bare.read_bytes())==jpeg_scan(target.read_bytes())
        with Image.open(target) as a,Image.open(bare) as b:
            assert a.size==b.size==(480,320) and a.tobytes()==b.tobytes()
            assert a.info.get('icc_profile') == b.info.get('icc_profile')
            if fmt=='tiff':
                assert a.tag_v2[258]==(16,16,16) and a.info['icc_profile']==b.info['icc_profile']
                import tifffile
                import numpy as np
                values=tifffile.imread(target)
                assert np.array_equal(values,tifffile.imread(bare)) and values.dtype==np.uint16
    # A neutral export of the 8-bit JPEG should only use 8-bit input codes.
    # Feed a full 16-bit ramp before testing low bits of the TIFF samples.
    ramp=np.arange(65536,dtype=np.uint16).reshape(256,256)
    rgb=np.stack([ramp,65535-ramp,np.flip(ramp,axis=1)],-1)
    tifffile.imwrite(root/'Ramp.tif',rgb,photometric='rgb',metadata=None,
        extratags=[(272,'s',0,'Depth chart',False)])
    p.locator('#files').set_input_files(root/'Ramp.tif')
    ready(p,"!!shot('Ramp')&&!af.imports.size")
    download(p,out/'ramp.tif',"()=>af.exporter.start([shot('Ramp')],{format:'tiff',mode:'full',single:true})")
    depth=tifffile.imread(out/'ramp.tif')
    assert tags(out/'ramp.tif')['IFD0:Model']=='Depth chart'
    assert np.unique(depth[:,:,0]).size>65000 and np.any(depth%257)
    # Actual export dialog and public override.
    p.evaluate("af.select([shot('A-002').id,shot('W-001').id])")
    click(p,'full-export')
    p.click('#metaOptions summary')
    p.check('#keepGps')
    p.check('#withJson')
    p.select_option('#keepTime','corrected')
    p.screenshot(path=out/'full.png')
    p.locator('#dialog').screenshot(path=out/'dialog-full.png',animations='disabled')
    with p.expect_download() as started:
        click(p,'zip','#dialog')
    started.value.save_as(out/'both.zip')
    with ZipFile(out/'both.zip') as z:
        assert z.testzip() is None
        assert sorted(z.namelist())==['A-002.jpg','W-001.jpg','metadata.json']
        rows=json.loads(z.read('metadata.json'))['photos']
        for row in rows:
            path=out/row['relativePath']
            path.write_bytes(z.read(row['relativePath']))
            m=tags(path)
            with Image.open(path) as image:
                assert image.size==(row['exportedWidth'],row['exportedHeight'])
            assert m['ExifIFD:ExifImageWidth']==row['exportedWidth'] and m['ExifIFD:ExifImageHeight']==row['exportedHeight']
            if row['originalFileName'].startswith('A'):
                assert m['ExifIFD:DateTimeOriginal']=='2026:12:19 14:55:01' and m['IFD0:Orientation']==1
                assert row['gpsSource']=='gpx-interpolated' and row['gpsEstimated'] and row['azimuthDeg'] is None
                assert row['courseDeg']==270 and 'GPS:GPSImgDirection' not in m
                assert 'GPX' in m['ExifIFD:UserComment']
                assert abs(row['horizontalFovDeg']-11.495)<.05 and row['exportedWidth']==320
                assert row['clockOffsetSeconds']==-37 and row['captureTimeOriginal'].startswith('2026-12-19T14:55:38')
    click(p,'web-export')
    p.click('#metaOptions summary')
    p.check('#keepGps')
    p.check('#forPublic')
    assert not p.is_checked('#keepGps')
    p.check('#withJson')
    p.select_option('#outFormat','webp')
    p.select_option('#keepTime','none')
    p.uncheck('#keepCamera')
    p.screenshot(path=out/'quick.png')
    with p.expect_download() as started:click(p,'zip','#popover')
    started.value.save_as(out/'private.zip')
    with ZipFile(out/'private.zip') as z:
        rows=json.loads(z.read('metadata.json'))['photos']
        for row in rows:
            path=out/row['relativePath']
            path.write_bytes(z.read(row['relativePath']))
            m=tags(path)
            assert all(not k.startswith('GPS:') for k in m) and 'IFD0:Model' not in m and 'ExifIFD:DateTimeOriginal' not in m
            assert all(row[k] is None for k in ('cameraModel','focalLengthMm','latitude','longitude','gpsTime','azimuthDeg','captureTimeOriginal','track','courseDeg'))
            assert 'gps' not in row['sources']
    assert original==hashlib.sha256((root/'W-001.jpg').read_bytes()).hexdigest()
    p.evaluate("af.select([shot('W-001').id])")
    click(p,'full-export')
    assert p.is_checked('#keepGps') and p.is_checked('#withJson') and p.input_value('#keepTime')=='corrected'
    p.keyboard.press('Escape')
    unread_legacy(p,out)
    # Re-import the derived location, plus a photograph whose method of
    # location acquisition was never stated. Do not invent a measurement.
    p.locator('#files').set_input_files([root/'Unspecified.jpg',out/'A-002.jpg'])
    ready(p,"af.photos.length===9&&!af.imports.size")
    gps=p.evaluate("af.photos.find(x=>x.name==='A-002.jpg'&&x.meta.gps)?.meta.gps")
    assert gps and gps['source']=='gpx-interpolated' and gps['estimated'] and gps['via']=='exif',gps
    for fmt in ['jpeg','tiff']:
        target=download(p,out/('unspecified.'+fmt),"()=>af.exporter.start([shot('Unspecified')],{format:'"+fmt+
            "',mode:'full',single:true,metadata:{gps:true}})")
        m=tags(target)
        assert m['Composite:GPSLatitude']==50.25 and 'GPS:GPSProcessingMethod' not in m
        # TIFF's mandatory method cannot truthfully be supplied from this source.
        if fmt=='tiff':assert 'GPSProcessingMethod' in m.get('ExifTool:Warning','') and m['ExifTool:Validate']=='0 1 0'
        else:assert m['ExifTool:Validate']=='0 0 0'
    print('OK · JPEG entropy stream unchanged, WebP/PNG pixels unchanged, TIFF 16-bit ICC, orientation, clock correction, GPX and removal of GPS')

if __name__=='__main__':
    arg=argparse.ArgumentParser()
    arg.add_argument('out',type=Path)
    arg.add_argument('--native',action='store_true')
    arg.add_argument('--html',type=Path)
    a=arg.parse_args()
    a.out.mkdir(exist_ok=True,parents=True)
    with portable(a.html) if a.html else editor(a.native) as p:
        p.on('pageerror',lambda e:print(str(e)[:200],flush=True))
        try:check(p,fixtures(a.out/'fixtures'),a.out)
        except Exception:
            p.screenshot(path=a.out/'failure.png')
            raise
