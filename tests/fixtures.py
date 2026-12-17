"""Deterministic, uncompressed 16-bit mosaiced DNGs and high-depth codec charts."""
import argparse
from pathlib import Path
import numpy as np
import tifffile
import imagecodecs
from PIL import Image, ImageDraw

def dng(path, values):
    # Camera primaries coincident with Rec.709, D65 illuminant. No preview IFD.
    xyz2cam=[3.240454,-1.537139,-.498531,-.969266,1.876011,.041556,.055643,-.204026,1.057225]
    matrix=tuple(j for k in xyz2cam for j in (round(k*100000),100000))
    tags=[
        (271,'s',0,'AirFrames',False),(272,'s',0,'Test 16',False),(274,'H',1,1,False),
        (33421,'H',2,(2,2),False),(33422,'B',4,(0,1,1,2),False),
        (50706,'B',4,(1,4,0,0),False),(50707,'B',4,(1,1,0,0),False),
        (50708,'s',0,'AirFrames Test 16',False),(50714,'H',1,0,False),(50717,'I',1,65535,False),
        (50721,'2i',9,matrix,False),(50728,'2I',3,(1,1,1,1,1,1),False),(50778,'H',1,21,False)]
    tifffile.imwrite(path,values.astype('<u2'),photometric=32803,metadata=None,extratags=tags,rowsperstrip=len(values))
def make(folder):
    folder.mkdir(exist_ok=True,parents=True)
    w,h=1024,768
    y,x=np.mgrid[:h,:w]
    ramp=(x*65535/(w-1)).astype(np.uint16)
    chart=np.where(y<240,np.where((x//64)%2,62200,47800),
        np.where(y<448,np.where((x//64)%2,37,79),ramp))
    dng(folder/'range.dng',chart)
    # Adjacent codes indistinguishable after quantization to 8 bits.
    dng(folder/'fine.dng',np.where(y<384,50000+((x//64)%2)*17,70+((x//64)%2)*13))
    rng=np.random.default_rng(713)
    a=np.where(y<320,.105,np.where(x<512,.065,.29))
    a=np.where(y>565,np.where((x//np.where(x<512,5,12))%2,.30,.07),a)
    noisy=rng.poisson(a*620)/620+rng.normal(0,.006,size=(h,w))
    dng(folder/'noisy.dng',np.rint(np.clip(noisy*.5,0,1)*65535))
    dng(folder/'clean.dng',np.rint(a*.5*65535))
    rgb=np.stack([ramp,65535-ramp,np.full_like(ramp,37261)],axis=2)
    rgb[:200,:512,0]=20161
    rgb[:200,512:,0]=20184
    tifffile.imwrite(folder/'precision.tif',rgb,photometric='rgb',compression='deflate',predictor=True,tile=(128,128))
    (folder/'precision.png').write_bytes(imagecodecs.png_encode(rgb))
    tifffile.imwrite(folder/'portrait.tif',rgb.transpose(2,0,1),photometric='rgb',compression='lzw',
                     planarconfig='separate',extratags=[(274,'H',1,6,False)])
    for ext in ('png','jpg','webp'):
        Image.fromarray((rgb>>8).astype('uint8')).save(folder/f'gradient.{ext}',quality=98)
    print(folder.resolve())
if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('folder',type=Path)
    make(ap.parse_args().folder)
