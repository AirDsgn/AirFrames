"""Measure tiled full-size denoise on two synthetic 16-bit DNGs, including >8192px."""
import sys,json
from pathlib import Path
from fixtures import dng
from browser import browser
from meter import Meter
import numpy as np
out=Path('measurements');out.mkdir(exist_ok=True)
folder=Path(sys.argv[1]);folder.mkdir(exist_ok=True,parents=True)
for w,h in [(6000,4000),(8256,5504)]:
    path=folder/f'large-{w}.dng'
    if not path.exists():
        rng=np.random.default_rng(551)
        a=np.empty((h,w),dtype=np.uint16)
        x=np.arange(w)[None,:]
        for j in range(0,h,128):
            y=np.arange(j,min(j+128,h))[:,None]
            clean=.1+.005*np.sin(x*.007)+.2*((x//70+y//860)%2)+.04*np.cos(y*.55)
            a[j:j+len(y)]=np.clip((rng.poisson(clean*620)/620+rng.normal(0,.006,clean.shape))*32767,0,65535)
        dng(path,a)
        del a
    with browser('tests/lab.html') as (page,errors):
        page.locator('input').set_input_files(str(path))
        meter=Meter(page)
        meter.collect('start')
        def phase(name):
            meter.phase=name
            print(w,name,flush=True)
        page.expose_function("phase",phase)
        result=page.evaluate("""async()=>{
            const {decode}=await import('/src/engine/decode.js');
            const {createRenderer}=await import('/src/engine/render.js');
            const {NeuralEngine}=await import('/src/engine/onnx.js');
            const {defaults}=await import('/src/core/settings.js');
            const engine=await createRenderer(),gpu=engine.gpu;
            await phase('decode');
            const start=performance.now();
            const src=await gpu.upload(await decode(document.querySelector('input').files[0]));
            const {w,h}=src;
            const result={decodeUploadMs:performance.now()-start,w,h,codec:src.meta.codec,layerSize:src.layerSize,device:navigator.userAgent};
            const network=new NeuralEngine();
            for(const mode of ['gpu','onnx','demosaic']) {
                await phase(mode);
                gpu.peak=gpu.bytes;
                const s=defaults(src.meta);
                Object.assign(s,{LuminanceSmoothing:88,DenoiseDetail:48,ColorNoiseReduction:92});
                Object.assign(s.neural,{provider:'wasm',engine:mode==='gpu'?'gpu':'onnx',model:mode==='demosaic'?'airframes-d':'airframes-s',tile:512,overlap:48});
                const t=performance.now(),halo=mode==='gpu'?18:48,step=mode==='gpu'?1600:1152;
                let count=0,sum=0,tiles=0,outer=0;
                for(let y=0;y<h;y+=step) for(let x=0;x<w;x+=step) {
                    const left=Math.max(0,x-halo),top=Math.max(0,y-halo);
                    const tw=Math.min(w,x+step+halo)-left,th=Math.min(h,y+step+halo)-top;
                    const rect={x:left/w,y:top/h,w:tw/w,h:th/h};
                    const {target}=await engine.develop(src,s,{w:tw,h:th,rect,network,progress:()=>tiles++});
                    outer++;
                    const rw=Math.min(step,w-x),rh=Math.min(step,h-y);
                    const p=gpu.read(target,x-left,y-top,rw,rh);
                    for(let i=0;i<p.length;i+=4*397)sum+=p[i];
                    gpu.release(target);
                    count+=rw*rh;
                }
                result[mode]={ms:performance.now()-t,pixels:count,sum,stats:gpu.stats(),provider:network.provider,model:network.model,step,halo,outer,tiles};
                gpu.trim();
            }
            gpu.destroy(src);await network.dispose();
            result.end=gpu.stats();
            return result;
        }""")
        meter.collect('end')
        result['memory']=meter.finish()
        for name in ['decode','gpu','onnx','demosaic']:
            samples=[m for m in result['memory']['chromium'] if m['phase']==name]
            result.setdefault(name,{})['pssPeak']=max(m['pss'] for m in samples) if samples else None
        result['errors']=errors
        (out/f'large-{w}.json').write_text(json.dumps(result,indent=2))
        print({k:v for k,v in result.items() if k!='memory'},flush=True)
        assert not errors and result['gpu']['pixels']==result['onnx']['pixels']==result['demosaic']['pixels']==w*h
        assert result['gpu']['sum']>0 and result['onnx']['sum']>0 and result['demosaic']['sum']>0
        assert result['end']['active']==16384 and result['end']['pooled']==0
        print('PASS',w,flush=True)
