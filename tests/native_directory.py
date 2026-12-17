"""Native file-picker integration. Select only the printed temporary directories.
Run from the result directory with a visible Chromium (ordinary user permissions).
"""
import sys,json,shutil,tempfile,hashlib,zipfile,io
from pathlib import Path
from session import browser,ready,action,saved,write_measurement,clean
from PIL import Image
import tifffile,numpy as np

root=Path(tempfile.mkdtemp(prefix="airframes-disk-"))
src=root/'import'
out=root/'output'
(src/'set-2').mkdir(parents=True)
out.mkdir()
charts=Path(sys.argv[1])
for name in ['precision.tif','portrait.tif','range.dng']:
    shutil.copyfile(charts/name,(src if name=='precision.tif' else src/'set-2')/name)
# Pre-existing valid image, with the same basename as one of the requested files.
shutil.copyfile(charts/'portrait.tif',out/'precision.tif')
(out/'precision.jpg').write_bytes((charts/'gradient.jpg').read_bytes())
def sha(file):
    with file.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()
previous={f.name:sha(f) for f in out.iterdir()}
before={f.name:sha(f) for f in src.rglob('*') if f.is_file()}
result={'before':previous,'inputs':before}
results=Path('screens')/'native'
results.mkdir(exist_ok=True,parents=True)
print('Select for import',src,'then twice for export',out,flush=True)
with browser(size=(1220,750),headed=True) as (p,errors):
    result['env']=ready(p)
    assert result['env']['picker']
    downloads=[]
    p.on('download',lambda file:downloads.append(file))
    action(p,'add-folder')
    p.wait_for_function("()=>af.errorLog.length||af.photos.length===3&&!af.imports.size",timeout=900000)
    clean(p,errors)
    saved(p)
    result['import']=p.evaluate("af.photos.map(f=>({name:f.name,width:f.meta.width,height:f.meta.height,bits:f.meta.bits}))")
    assert sorted(r['name'] for r in result['import'])==sorted(before)
    p.screenshot(path=str(results/'import.png'))
    print('Folders PASS',result['import'],flush=True)
    for quick in [True,False]:
        mode='web' if quick else 'full'
        action(p,'web-export' if quick else 'full-export')
        host='#popover' if quick else '#dialog'
        p.select_option(host+' #outFormat','jpeg' if quick else 'tiff')
        if quick:p.locator('#popover [name=web-size][value=long]').check()
        p.screenshot(path=str(results/(mode+'-options.png')))
        print('Select for',mode,out,flush=True)
        count=len(downloads)
        action(p,'folder',host)
        p.wait_for_function("()=>af.errorLog.length||!af.exporter.choosing&&!af.exporter.busy",timeout=900000)
        clean(p,errors)
        result[mode]=p.evaluate("af.exporter.last")
        assert len(result[mode]['results'])==3
        p.screenshot(path=str(results/(mode+'-complete.png')))
        if not all((out/e['name']).exists() and e['name'] not in previous for e in result[mode]['results']):
            # A managed browser can deny both filesystem guards. In that case
            # the same click must really download the fallback ZIP.
            if count==len(downloads):p.wait_for_event("download",timeout=12000)
            assert len(downloads)==count+1
            zipfile_path=root/(mode+'.zip')
            downloads[-1].save_as(zipfile_path)
            assert not downloads[-1].failure()
            with zipfile.ZipFile(zipfile_path) as archive:
                assert archive.testzip() is None and len(archive.infolist())==3
                assert all(f.compress_type==zipfile.ZIP_STORED for f in archive.infolist())
                contents={info.filename:archive.read(info.filename) for info in archive.infolist()}
            result[mode]['destination']='fallback-zip'
            result[mode]['archiveHash']=sha(zipfile_path)
        else:
            assert len(downloads)==count
            result[mode]['destination']='native-folder'
            contents={e['name']:(out/e['name']).read_bytes() for e in result[mode]['results']}
        for entry in result[mode]['results']:
            name=entry['name']
            buf=contents[name]
            entry['sha256']=hashlib.sha256(buf).hexdigest()
            f=io.BytesIO(buf)
            assert len(buf)==entry['size']
            if quick:
                with Image.open(f) as image:
                    image.load()
                    assert image.format=='JPEG' and image.size==(entry['width'],entry['height'])
                    assert max(image.size)==1920 and min(image.size)==1440
            else:
                a=tifffile.imread(f)
                assert a.dtype==np.uint16 and a.shape==(entry['height'],entry['width'],3)
                if name in ['precision (2).tif','precision.tif']:
                    ref=tifffile.imread(charts/'precision.tif')
                    entry['maxLSB']=int(np.max(np.abs(a.astype(np.int32)-ref)))
                    assert entry['maxLSB']<=1
        print('PASS',mode,result[mode]['destination'],sorted(contents),flush=True)
    for name,digest in previous.items():assert sha(out/name)==digest
    for f in src.rglob('*'):
        if f.is_file():assert sha(f)==before[f.name]
    direct=sum(result[k]['destination']=='native-folder' for k in ['web','full'])
    assert len(list(out.iterdir()))==2+3*direct
    result['final']={f.name:sha(f) for f in out.iterdir()}
    result.update(errors=errors,originalsUnchanged=True,previousFilesUnchanged=True,nativeExports=direct)
    write_measurement('native-directory',result)
    print('PASS native_directory',flush=True)
