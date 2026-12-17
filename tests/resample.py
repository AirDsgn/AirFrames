"""Measure WebGL Lanczos and mip decimation against a double precision NumPy implementation."""
from session import browser,write_measurement
import numpy as np,os
cases=[
 (97,81,192,160),(317,199,317,199),(447,311,295,205),(639,581,320,291),
 (817,467,322,184),(1281,713,411,229),(1651,852,195,101),(1536,768,96,48),
 (1919,53,215,6),(3712,3,217,1),(8191,1,482,1)
]
label=os.getenv('AF_LABEL','resample')
def line(n,scale,native):
    x=(np.arange(n)+.5)*scale-.5
    support=max(1.,scale)
    radius=int(np.ceil(3*support))
    ix=np.floor(x).astype('int32')[:,None]+np.arange(1-radius,radius+1)
    d=(ix-x[:,None])/support
    k=np.sinc(d)*np.sinc(d/3)*(np.abs(d)<3)
    return np.clip(ix,0,native-1),k/k.sum(axis=1)[:,None]
def reference(W,H,w,h):
    x=np.arange(W)[None,:]
    y=np.arange(H)[:,None]
    # Red contains isolated discontinuities. Green is an alternating grid.
    # The constant blue channel checks normalization at all boundaries.
    rgba=np.stack([((x*71+y*347+x*y*83)%499)/498.,(x+y)%2,np.ones((H,W))*.18],axis=-1).astype('float32').astype('float64')
    sx,sy=W/w,H/h
    while min(sx,sy)>2:
        rgba=np.pad(rgba,((0,rgba.shape[0]%2),(0,rgba.shape[1]%2),(0,0)),mode='edge')
        rgba=rgba.reshape(len(rgba)//2,2,rgba.shape[1]//2,2,3).mean(axis=(1,3))
        sx/=2;sy/=2
    ix,k=line(w,sx,rgba.shape[1])
    tmp=np.zeros((len(rgba),w,3))
    for j in range(ix.shape[1]):tmp+=rgba[:,ix[:,j]]*k[None,:,j,None]
    iy,k=line(h,sy,len(tmp))
    out=np.zeros((h,w,3))
    for j in range(iy.shape[1]):out+=tmp[iy[:,j]]*k[:,j,None,None]
    return out

with browser('tests/lab.html') as (p,errors):
    rows=[]
    for args in cases:
        data=p.evaluate("""async ([W,H,w,h])=>{
            const {createRenderer}=await import('/src/engine/render.js');
            window.engine??=await createRenderer();
            const gpu=engine.gpu;
            const a=new Float32Array(W*H*4);
            for(let y=0;y<H;y++)for(let x=0;x<W;x++){
                const i=(y*W+x)*4;
                a[i]=(x*71+y*347+x*y*83)%499/498;
                a[i+1]=(x+y)%2;a[i+2]=.18;a[i+3]=1;
            }
            const t=gpu.texture(W,H,'float',a);
            const start=performance.now();
            const target=engine.resize(t,w,h,W/w,H/h,0,0,false);
            const pixels=gpu.read(target);
            const ms=performance.now()-start;
            const samples=[];
            for(let i=0;i<w*h;i++)if(i%17===0||i<w||i>w*(h-1)||i%w===0||i%w===w-1)
                samples.push([i,pixels[4*i],pixels[4*i+1],pixels[4*i+2]]);
            gpu.release(target);gpu.trim();
            return {ms,samples,stats:gpu.stats()};
        }""",args)
        ref=reference(*args)
        a=np.array(data.pop('samples'))
        expected=ref.reshape(-1,3)[a[:,0].astype(int)]
        delta=np.abs(expected-a[:,1:])
        data.update(dims=args,pixels=len(delta),max=float(np.max(delta)),mae=float(delta.mean()),
                    dcError=float(delta[:,2].max()),checkerStd=float(a[:,2].std()))
        print(args,'maximum',data['max'],'DC',data['dcError'],'Nyquist',data['checkerStd'],flush=True)
        rows.append(data)
    write_measurement(label,dict(rows=rows,errors=errors))
    assert all(r['stats']['active']==16384 for r in rows) and not errors
    if label=='resample':
        assert max(r['max'] for r in rows)<1.2e-6
        assert max(r['dcError'] for r in rows)<3e-7
        assert rows[7]['checkerStd']<.000001
    print('PASS',label)
