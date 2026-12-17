"""Generate a regression set of 50 distinct JPEG frames at the four requested sizes.
An optional RGB TIFF from exports.py supplies the real photographic signal. The centre
fiducial gives an independent measurement of anisotropy and patch color in every file.
"""
from pathlib import Path
import argparse,math,io,zipfile
from PIL import Image,ImageDraw,ImageOps
import numpy as np
import tifffile
sizes=((1920,1080),(4000,3200),(3000,4000),(6000,4000))

def create(root,archive=None,count=50):
    root.mkdir(exist_ok=True,parents=True)
    if archive:
        with zipfile.ZipFile(archive) as z:
            name=next(k for k in z.namelist() if k.lower().startswith('dsc'))
            arr=tifffile.imread(io.BytesIO(z.read(name)))
            base=Image.fromarray((arr>>8).astype('uint8'))
            del arr
    else:
        from PIL import ImageFilter
        y,x=np.mgrid[0:1250,0:1700]
        a=81+43*np.sin(x/470)+19*np.cos(y/140.)
        base=Image.fromarray(np.stack([a+x/30,a+30,a+y/15],axis=-1).clip(0,255).astype('uint8'))
    for i in range(count):
        w,h=sizes[i%len(sizes)]
        # Scale/pan each stress input independently. The verification chart is common.
        f=1+(i%13)/27
        bw,bh=base.width/f,base.height/f
        x=int((base.width-bw)*(.5+.45*math.cos(i)))
        y=int((base.height-bh)*(.5+.45*math.sin(i)))
        signal=base.crop((x,y,x+round(bw),y+round(bh)))
        if i%7==3:signal=ImageOps.mirror(signal)
        image=ImageOps.fit(signal,(w,h),method=Image.Resampling.BICUBIC)
        art=ImageDraw.Draw(image)
        u,v=w//2,h//2
        r=round(min(w,h)*.077)
        art.rectangle((u-2*r,v-2*r,u+2*r,v+2*r),(38,38,38))
        art.ellipse((u-r,v-r,u+r,v+r),(212,57,139))
        colors=((52,107,145),(230,194,74),(62,150,106),(107,107,107),(192,192,192))
        for k,col in enumerate(colors):
            xx=u-2*r+int((k+.15)*r*.8)
            art.rectangle((xx,v+int(r*1.26),xx+int(r*.57),v+int(r*1.84)),col)
        for k in range(6):
            if i & (1<<k):art.rectangle((u-2*r+k*r*.65,v-2*r,u-2*r+(k+.6)*r*.65,v-1.82*r),(210,210,210))
        metadata=Image.Exif()
        metadata[271]='AirFrames';metadata[272]='Mixed %02d'%(i+1)
        name=root/('Frame %02d.jpg'%(i+1))
        image.save(name,quality=91,subsampling=0,exif=metadata)
    print(count,'frames, total input pixels',sum(math.prod(sizes[i%4]) for i in range(count)))
if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('root',type=Path)
    ap.add_argument('--archive',type=Path)
    ap.add_argument('--count',type=int,default=50)
    create(**vars(ap.parse_args()))

