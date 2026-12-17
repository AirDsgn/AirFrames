"""Optional ARW 6/Lossless camera check. Compare all channels of real TIFF downloads."""
from session import *
import hashlib,zipfile,io,sys
import numpy as np,tifffile
from camera_inputs import file_hash
from exports import download_zip

inputs=list(map(Path,sys.argv[1:]))
assert len(inputs)==2
report={'files':[]}
Path('exports').mkdir(exist_ok=True)
for path in inputs:
    tag='arw6' if '3_2' in path.name else 'lossless'
    def export(suffix):
        arc,measure=download_zip(p,'full-export','tiff',filename=tag+suffix)
        with zipfile.ZipFile(arc) as z:
            entry,=z.infolist()
            assert entry.compress_type==zipfile.ZIP_STORED
            payload=z.read(entry)
        with tifffile.TiffFile(io.BytesIO(payload)) as tif:
            img=tif.pages[0].asarray()
            assert img.dtype==np.uint16 and img.shape[2]==3
        bands=[[round(float(b[...,1].mean()),3),round(float(b[...,1].std()),3)] for b in np.array_split(img,16)]
        assert min(v[1] for v in bands)>100,bands
        G=int(np.unique(img[...,1]).size)
        assert G>256,G
        check[suffix]={'size':list(img.shape[:2][::-1]),'bits':16,'levelsG':G,'bandsG':bands,
            'sha256':hashlib.sha256(payload).hexdigest(),'seconds':measure['time']}
        return img
    with browser(size=(1376,824)) as (p,errors):
        env=ready(p)
        import_files(p,[path])
        ck=file_hash(path)
        check={'name':path.name,'sha256':ck}
        meta=p.evaluate('af.photos[0].meta')
        check['meta']=meta
        assert meta['raw'] and meta['bits']==14 and meta['linearBits']==16
        assert [meta['width'],meta['height']]==[4608,3072] and meta['activeInset']==[12,8]
        assert meta['rawLoader']==('sony_arw6_load_raw()' if tag=='arw6' else 'sony_ljpeg_load_raw()')
        full=export('-full')
        assert full.shape==(3072,4608,3)
        p.locator('.photo-card .card-image').first.click()
        wait_render(p)
        action(p,'i-crop')
        wait_render(p)
        p.evaluate("""()=>af.inspector.setCrop({...af.inspector.crop,w:4482/4608,h:2554/3072})""")
        assert p.locator('#cropSize').inner_text()=='4482 × 2554 px'
        action(p,'i-done')
        wait_render(p)
        saved(p)
        crop=export('-crop')
        assert crop.shape==(2554,4482,3)
        ref=full[:2554,:4482,:]
        diff=np.abs(ref.astype('int32')-crop)
        check['compared']=int(diff.size)
        check['differentChannels']=int(np.count_nonzero(diff))
        check['maxDifference']=int(diff.max())
        check['avgDifference']=float(diff.mean())
        print(tag,'TIFF comparison',check['compared'],check['differentChannels'],check['maxDifference'],flush=True)
        report['files'].append(check)
        write_measurement('sony-crop-export',report)
        assert not check['differentChannels'],(check['avgDifference'],check['maxDifference'])
        clean(p,errors)
        del full,ref,crop,diff
print('PASS both Sony TIFFs',flush=True)
