"""Fingerprint each camera mosaic separately from embedded previews and file-level metadata."""
from pathlib import Path
from session import write_measurement
import rawpy,hashlib,numpy as np,sys
images=[]
mosaics=[]
for file in sorted(map(Path,sys.argv[1:]),key=lambda f:f.name):
    with rawpy.imread(str(file)) as raw:
        data=raw.raw_image.copy()
        mosaics.append(data)
        thumb=raw.extract_thumb().data
        row={'name':file.name,'fileBytes':file.stat().st_size,
             'fileSHA256':hashlib.sha256(file.read_bytes()).hexdigest(),'mosaicShape':data.shape,
             'mosaicSHA256':hashlib.sha256(data.astype('<u2').tobytes()).hexdigest(),
             'thumbSHA256':hashlib.sha256(thumb).hexdigest(),'thumbBytes':len(thumb),'libraw':rawpy.libraw_version}
        print(file.name,row['mosaicSHA256'])
        images.append(row)
assert len(images)==2
diff=int(np.count_nonzero(mosaics[0]!=mosaics[1]))
write_measurement('sony-mosaics',{'images':images,'differentPhotosites':diff})
print('Photosites compared',mosaics[0].size,'different',diff)
assert images[0]['fileSHA256']!=images[1]['fileSHA256'] and images[0]['thumbSHA256']!=images[1]['thumbSHA256']
assert mosaics[0].size==12212224 and diff==0
print('PASS sony-mosaics')
