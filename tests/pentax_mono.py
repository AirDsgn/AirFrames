"""Optional CC0 real-camera check. No network unless explicitly requested."""
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile
import argparse, hashlib, json, math
from PIL import Image, ImageChops
from bridgeqa import editor, portable
from camera_inputs import file_hash
from field_workflow import attach, ready, reload
from linked_raw import linked
from metadata_export import download, tags
from metadata_schema import validate

# K-3 Mark III Monochrome samples published under CC0 1.0 by raw.pixls.us.
# These are the camera's actual 75 mm exposures, NOT the 77 mm synthetic chart.
samples = {
    '7081.DNG': ('1afc1071451a3a3737c29ae319e1411551b6893d0e6a34db29903318266b0066',6192,4128),
    '7082.PEF': ('2d47df9825d1f0fa14321b589f2934678b19dcb28d74210b86bf8a0efc7d514a',6224,4160)
}

def inputs(directory,fetch):
    directory.mkdir(parents=True,exist_ok=True)
    for name,(checksum,_,_) in samples.items():
        path=directory/name
        if fetch and not path.exists():
            url=(f'https://raw.pixls.us/getfile.php/{path.stem}/nice/'
                 'Pentax%20-%20K-3%20Mark%20III%20Monochrome%20-%2014bit%20(3:2)'+path.suffix)
            with urlopen(url,timeout=90) as response:
                data=response.read(40*1024*1024)
            if hashlib.sha256(data).hexdigest()!=checksum:
                raise ValueError('Unexpected contents for '+name)
            with path.open('xb') as f:
                f.write(data)
        if not path.is_file() or file_hash(path)!=checksum:
            raise ValueError('Expected a verified '+name+' in '+str(directory)+' (see --download)')
        yield path

def check(p, files, output, full):
    attach(p)
    p.evaluate("()=>af.createProject('Pentax · DNG и PEF')")
    for i,path in enumerate(files,1):
        p.locator('#files').set_input_files(path)
        ready(p,f'af.photos.length==={i}&&!af.imports.size||af.errorLog.length',120)
        assert not p.evaluate('af.errorLog'),p.evaluate('af.errorLog')
    reload(p)
    assert p.evaluate("""()=>af.photos.length===2&&af.photos.every(x=>
        x.meta.monochrome&&x.meta.rawChannels===1&&x.meta.linearBits===16&&
        x.meta.codec.startsWith('LibRaw')&&x.meta.clock.offset===null&&!x.meta.gps)""")
    stored=p.evaluate("""async()=>Promise.all(af.photos.map(async shot=>{
        const original=await af.db.original(shot.id);
        const bytes=await crypto.subtle.digest('SHA-256',await original.arrayBuffer());
        return [shot.originalName,Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')];
    }))""")
    assert dict(stored)=={name:entry[0] for name,entry in samples.items()}
    options=dict(reconstruction=True,format='jpeg',mode='full' if full else 'limit',longEdge=1536,
        destination='zip',title='Pentax',neutral=True,quality=.96,original=True,separate=True,
        track=False,metadata=dict(camera=True,time='original',gps=True))
    target=download(p,output/'Pentax.zip',"()=>af.exporter.start(af.photos,"+json.dumps(options)+")")
    validate(target)
    with ZipFile(target) as z:
        records=json.loads(z.read('Pentax/metadata.json'))['photos']
        assert {r['originalFileName'] for r in records}==set(samples)
        for r in records:
            filename=r['originalFileName']
            _,w,h=samples[filename]
            assert r['monochrome'] and r['cameraId']=='pentax-k-3-mark-iii-monochrome'
            assert r['sensorWidthMm']==23.3 and r['sensorHeightMm']==15.5
            assert (r['originalWidth'],r['originalHeight'])==(w,h)
            assert r['focalLengthMm']==75 and r['equivalentMm']==115
            assert abs(r['horizontalFovDeg']-math.degrees(2*math.atan(23.3/150)))<.0001
            assert all(r[k] is None for k in ('captureInstantUtc','latitude','longitude','gpsSource','lensModel'))
            original=tags(next(x for x in files if x.name==filename),False)
            target=output/(Path(filename).stem+'.jpg')
            target.write_bytes(z.read('Pentax/'+r['relativePath']))
            result=tags(target)
            assert result['ExifTool:Validate']=='0 0 0'
            assert result['IFD0:Orientation']==1
            assert r['pitchDeg']==original['Pentax:PitchAngle']==result['ExifIFD:CameraElevationAngle']==1.5
            assert r['rollDeg']==original['Pentax:RollAngle']==(.5 if filename=='7081.DNG' else 1)
            assert r['sources']['pitch']==r['sources']['roll']=='electronic-level'
            assert not any('SerialNumber' in k or 'MakerNote' in k or k.startswith('GPS:') for k in result)
            for key in ['IFD0:Make','IFD0:Model']+['ExifIFD:'+n for n in
                        ['DateTimeOriginal','SubSecTimeOriginal','FocalLength','FocalLengthIn35mmFormat',
                         'ISO','FNumber','ExposureTime','Flash']]:
                assert result[key]==original[key],(key,result[key],original[key])
            assert r['captureTimeOriginal'].endswith('.'+str(original['ExifIFD:SubSecTimeOriginal']))
            assert 'ExifIFD:OffsetTimeOriginal' not in result
            with Image.open(target) as image:
                assert image.size==(r['exportedWidth'],r['exportedHeight'])
                assert image.size==(w,h) if full else image.width==1536
                image.thumbnail((512,512))
                red,green,blue=image.convert('RGB').split()
                lo,hi=green.getextrema()
                assert hi-lo>120
                for channel in (red,blue):
                    assert ImageChops.difference(green,channel).getextrema()[1]<=2
            print('PASS',filename,w,h,'16-bit monochrome, JPEG',r['exportedWidth'],r['exportedHeight'],
                  '10 EXIF fields, real pitch and roll, no invented timezone or lens and unchanged original')
    assert not p.evaluate('af.errorLog')

if __name__=='__main__':
    cli=argparse.ArgumentParser()
    cli.add_argument('output',type=Path)
    cli.add_argument('--samples',type=Path)
    cli.add_argument('--download',action='store_true',help='download the two CC0 files, about 72 MiB')
    cli.add_argument('--full',action='store_true',help='export both images at native resolution')
    edition=cli.add_mutually_exclusive_group()
    edition.add_argument('--native',action='store_true')
    edition.add_argument('--html',type=Path)
    opt=cli.parse_args()
    opt.output.mkdir(parents=True,exist_ok=True)
    files=list(inputs(opt.samples or opt.output/'samples',opt.download))
    with portable(opt.html) if opt.html else editor(opt.native) as page:
        check(page,files,opt.output,opt.full)
        linked(page,files,opt.output)
