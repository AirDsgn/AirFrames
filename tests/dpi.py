"""At 100/200% prove the actual composited device pixels match an odd-sized input."""
from session import *
import os,sys,io,numpy as np,tifffile
from PIL import Image
label=os.getenv('AF_LABEL','dpi')
folder=Path(sys.argv[1]).resolve()
folder.mkdir(parents=True,exist_ok=True)
path=folder/'pixel-grid.tif'
rng=np.random.default_rng(8701)
frame=rng.integers(8,246,(971,1367,3),np.uint8)
tifffile.imwrite(path,frame.astype('uint16')*257,photometric='rgb',metadata=None)
samples=[]
screen=Path('screens')/label
screen.mkdir(parents=True,exist_ok=True)
checks=[]
for dpr in (1,1.25,1.5,2,2.25):
    with browser(size=(1037,694),dpr=dpr) as (p,errors):
        env=ready(p)
        import_files(p,[path])
        p.locator('.photo-card').first.dblclick()
        p.wait_for_function("()=>af.page==='detail'")
        wait_render(p)
        for scale in (1,2,0):
            if scale:
                action(p,'zoom-'+str(scale*100))
                wait_render(p)
                p.mouse.move(1,1)
                p.evaluate('()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
                desc=p.evaluate("""()=>{
                  const c=document.querySelector('#liveDetail'),b=c.getBoundingClientRect(),r=af.detail.visible.rect;
                  const s=af.detail.scale,fw=af.active.meta.width,fh=af.active.meta.height;
                  return {ratio:devicePixelRatio,scale:s,left:b.left,top:b.top,width:b.width,height:b.height,
                          pixelW:c.width,pixelH:c.height,x:r.x*fw,y:r.y*fh,srcW:r.w*fw,srcH:r.h*fh,
                          dx:r.w*fw*s-c.width,dy:r.h*fh*s-c.height};
                }""")
            else:
                p.evaluate("()=>af.denoise.open()")
                p.wait_for_selector('#loupe canvas:visible')
                p.wait_for_selector('#dialog [data-action=noise-apply]:enabled')
                p.mouse.move(1,1)
                desc=p.evaluate("""()=>{
                    const c=document.querySelector('#loupe canvas'),b=c.getBoundingClientRect(),o=af.denoise;
                    const {width:w,height:h}=af.active.meta;
                    return {ratio:devicePixelRatio,scale:1,left:b.left,top:b.top,width:b.width,height:b.height,
                        pixelW:c.width,pixelH:c.height,x:Math.round(o.x*w-c.width/2),y:Math.round(o.y*h-c.height/2),
                        srcW:c.width,srcH:c.height,dx:b.width*devicePixelRatio-c.width,dy:b.height*devicePixelRatio-c.height};
                }""")
            desc['surface']='detail' if scale else 'loupe'
            assert desc['scale']==(scale or 1) and abs(desc['ratio']-dpr)<.001
            png=p.screenshot(scale='device')
            image=np.asarray(Image.open(io.BytesIO(png)).convert('RGB'),dtype=np.int16)
            # Compare a central 192x128 region. The visual overlay lies
            # outside the measurement rectangle. Account only for the
            # browser rounding the final CSS origin to a device coordinate.
            x=desc['pixelW']//(2 if scale else 4)-96;y=desc['pixelH']//2-64
            sx=np.floor(desc['x']+(np.arange(x,x+192)+.5)/desc['scale']+1e-7).astype('int32')
            sy=np.floor(desc['y']+(np.arange(y,y+128)+.5)/desc['scale']+1e-7).astype('int32')
            source=frame[sy[:,None],sx]
            tx=round(desc['left']*dpr)+x;ty=round(desc['top']*dpr)+y
            assert min(tx,ty)>0 and tx+192<image.shape[1] and ty+128<image.shape[0],desc
            reports=[]
            for oy in [-1,0,1]:
                for ox in [-1,0,1]:
                    region=image[ty+oy:ty+oy+128,tx+ox:tx+ox+192]
                    diff=np.abs(region-source)
                    reports.append(dict(ox=ox,oy=oy,mae=float(diff.mean()),max=int(diff.max()),bad=int(np.count_nonzero(diff>1))))
            best=min(reports,key=lambda r:r['mae'])
            desc['display']=best
            print(dpr,scale,round(desc['dx'],4),round(desc['dy'],4),best,flush=True)
            samples.append(desc)
            if dpr in [1.25,1.5] and scale==1:
                (screen/f'grid-{dpr}.png').write_bytes(png)
        clean(p,errors)
        checks+=errors
write_measurement(label,{'samples':samples,'errors':checks})
if label=='dpi':
    assert all(max(abs(v['dx']),abs(v['dy']))<.001 for v in samples)
    assert max(v['display']['max'] for v in samples)<=1
    assert all(v['display']['ox']==0 and v['display']['oy']==0 for v in samples)
print('PASS',label)
