"""Use the optional CC0 camera set to verify EXIF in a mixed JPEG export."""
from pathlib import Path
from zipfile import ZipFile
import argparse, math, json
from bridgeqa import editor
from camera_inputs import file_hash, samples
from field_workflow import attach, ready, reload
from linked_raw import linked
from metadata_export import tags
from metadata_schema import validate

# This separate colour Ricoh check is optional. It does not model the GR IV
# Monochrome. Keep the original native-vs-WASM test sample list unchanged.
GR3='05513ee72f7cac4165534c9f64995412084f414a033c80c473c79fd94154292e'

def compare(src,dst):
    a=tags(src,False)
    b=tags(dst)
    assert b['ExifTool:Validate']=='0 0 0',(src.name,b.get('ExifTool:Warning'))
    assert b['IFD0:Orientation']==1 and not any('SerialNumber' in k or 'MakerNote' in k for k in b)
    assert not any(k.startswith('GPS:') for k in b)
    checks=0
    for name in ['Make','Model','LensMake','LensModel','DateTimeOriginal','SubSecTimeOriginal',
                 'OffsetTimeOriginal','ISO','FNumber','ExposureTime','ExposureCompensation',
                 'FocalLength','FocalLengthIn35mmFormat','ExposureProgram','ExposureMode','WhiteBalance',
                 'MeteringMode','Flash']:
        k=('IFD0:' if name in ('Make','Model') else 'ExifIFD:')+name
        if k not in a:
            continue
        original=a[k]
        if src.name=='1204.SRW' and name in ('FocalLength','ExposureMode'):
            # EX1 has a rational 0/0 and an out-of-spec mode (3).
            assert original==('undef' if name=='FocalLength' else 3)
            assert k not in b
            continue
        if name=='FocalLengthIn35mmFormat' and original==0:
            assert k not in b
            continue
        actual=b.get(k)
        if isinstance(original,(float,int)):
            assert isinstance(actual,(float,int)) and math.isclose(original,actual,abs_tol=1e-7),(src.name,k,original,actual)
        else:
            assert str(original).strip()==str(actual),(src.name,k,original,actual)
        checks+=1
    assert checks>=10
    return checks

def check(files,output):
    output.mkdir(parents=True,exist_ok=True)
    target=output/'Cameras.zip'
    with editor() as p:
        attach(p)
        p.evaluate("()=>af.createProject('RAW')")
        p.locator('#files').set_input_files(list(files.values()))
        ready(p,f'af.photos.length==={len(files)}&&!af.imports.size||af.errorLog.length',600)
        assert not p.evaluate('af.errorLog'),p.evaluate('af.errorLog')
        reload(p)
        assert p.evaluate('af.photos.every(x=>x.meta.linearBits===16&&x.meta.codec.startsWith("LibRaw"))')
        print('Imported',len(files),'real camera originals',flush=True)
        with p.expect_download(timeout=600000) as download:
            p.evaluate("""()=>af.exporter.start(af.photos,{reconstruction:true,format:'jpeg',
              destination:'zip',title:'Cameras',neutral:true,quality:.95,original:true,separate:true,
              mode:'limit',longEdge:1280,metadata:{camera:true,time:'original',gps:false}})""")
        download.value.save_as(target)
        assert not p.evaluate('af.errorLog'),p.evaluate('af.errorLog')
        linked(p,files.values(),output)
    validate(target)
    with ZipFile(target) as z:
        records=json.loads(z.read('Cameras/metadata.json'))['photos']
        assert {r['originalFileName'] for r in records}==set(files)
        count=0
        for r in records:
            name=r['originalFileName']
            src=files[name]
            dst=output/(src.stem+'.jpg')
            dst.write_bytes(z.read('Cameras/'+r['relativePath']))
            if name=='1477.RW2':
                assert (r['iso'],r['equivalentMm'])==(100,90)
                assert r['sources']['iso']=='rw2' and r['sources']['equivalent']=='embedded-exif'
                assert r['originalWidth']>1920
            if name in ('1479.DNG','1480.PEF'):
                raw=tags(src,False)
                assert r['pitchDeg']==raw['Pentax:PitchAngle']==tags(dst)['ExifIFD:CameraElevationAngle']==-.5
                assert r['rollDeg']==raw['Pentax:RollAngle']==-.5
                assert r['sources']['pitch']==r['sources']['roll']=='electronic-level'
            if name=='3115.DNG':
                assert r['lensModel']=='18.3mm F2.8' and r['sources']['lens']=='lens-id'
                assert tags(dst)['ExifIFD:LensModel']==r['lensModel']
                assert tags(src,False)['Pentax:LevelOrientation']==0
                assert r['rollDeg'] is None and r['pitchDeg'] is None
            fields=compare(src,dst)
            count+=fields
            print('PASS',name,fields,'fields',flush=True)
    print('PASS',count,'camera fields on',len(files),'originals')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    parser.add_argument('--samples',required=True,type=Path)
    parser.add_argument('--ricoh',type=Path,help='optional verified CC0 file 3115.DNG')
    args=parser.parse_args()
    files={}
    for rec in samples:
        src=args.samples/rec['filename']
        if file_hash(src)!=rec['sha256']:
            raise ValueError(src)
        files[src.name]=src
    if args.ricoh:
        if file_hash(args.ricoh)!=GR3 or args.ricoh.name!='3115.DNG':
            raise ValueError('Expected 3115.DNG')
        files[args.ricoh.name]=args.ricoh
    check(files,args.output)
