"""Generate small DNGs for the WASM decoder parity test, without camera files."""
from pathlib import Path
from struct import pack
import subprocess
from tempfile import TemporaryDirectory

import numpy as np
import tifffile
from fixtures import dng


def lossless_scan(pixels, predictor=1):
    """An independent, canonical four-bit DC code per difference category."""
    h,w=pixels.shape
    out=bytearray(b'\xff\xd8\xff\xc3'+pack('>HBHHB',14,14,h,w//2,2))
    out+=bytes.fromhex('00 11 00 01 11 00 ff c4 00 22 00')
    out+=bytes([0,0,0,15]+[0]*12)+bytes(range(15))
    out+=bytes.fromhex('ff da 00 0a 02 00 00 01 00')+bytes([predictor,0,0])
    samples=pixels.astype(np.int32)
    pred=np.empty_like(samples)
    pred[0,:2]=8192
    pred[1:,:2]=samples[:-1,:2]
    pred[:,2:]=samples[:,:-2]
    if predictor==2:
        pred[1:,2:]=samples[:-1,2:]
    bits=count=0
    for diff in (samples-pred).ravel().tolist():
        width=abs(diff).bit_length()
        bits=(bits<<(4+width)) | (width<<width) | (diff if diff>=0 else (1<<width)-1+diff)
        count+=4+width
        while count>=8:
            count-=8
            b=bits>>count
            bits&=(1<<count)-1
            out.append(b)
            if b==255:out.append(0)
    if count:
        out.append((bits<<(8-count))+(1<<(8-count))-1)
        if out[-1]==255:out.append(0)
    return out+b'\xff\xd9'


def compressed(file, pixels, mono, predictor):
    if mono:
        tags=[(254,'I',1,0,False),(271,'s',0,'RICOH IMAGING COMPANY, LTD.',False),
              (272,'s',0,'RICOH GR IV Monochrome',False),(50706,'B',4,(1,4,0,0),False),
              (50707,'B',4,(1,1,0,0),False),(50708,'s',0,'RICOH GR IV Monochrome',False),
              (50714,'H',1,128,False),(50717,'I',1,16383,False)]
        tifffile.imwrite(file,pixels,metadata=None,photometric=34892,extratags=tags,rowsperstrip=len(pixels))
    else:
        dng(file,pixels)
    encoded=lossless_scan(pixels,predictor)
    with tifffile.TiffFile(file,mode='r+') as f:
        tags=f.pages[0].tags
        offset=tags[273].value[0]
        tags[258].overwrite(14)
        tags[259].overwrite(7)
        tags[50717].overwrite(16383)
        tags[279].overwrite(len(encoded))
    with file.open('r+b') as dst:
        dst.seek(offset)
        dst.write(encoded)
        dst.truncate()


def fixtures(root):
    rng=np.random.default_rng(4892)
    for i,pattern in enumerate([(0,1,1,2),(2,1,1,0),(1,0,2,1),(1,2,0,1)]):
        for j,(w,h) in enumerate([(191,193),(196,196),(399,385),(448,320)]):
            path=root/f'bayer-{i}-{j}.dng'
            values=rng.integers(0,65536,(h,w),np.uint16)
            values[:,0::33]=65535
            values[0::67]=0
            dng(path,values)
            with tifffile.TiffFile(path,mode='r+') as f:
                f.pages[0].tags[33422].overwrite(bytes(pattern))
    for mono in [True,False]:
        for predictor in [1,2]:
            pix=rng.integers(0,16384,(224,382),np.uint16)
            pix[:7,:]=8192
            pix[10:,::7]=16383
            pix[10:,2::7]=0
            compressed(root/f'jpeg{predictor}-{"mono" if mono else "bayer"}.dng',pix,mono,predictor)
    dng(root/'board.dng',rng.integers(0,65536,(1280,1920),np.uint16))


if __name__=='__main__':
    with TemporaryDirectory() as temp:
        fixtures(Path(temp))
        subprocess.run(['node',str(Path(__file__).with_suffix('.mjs')),temp],check=True)
