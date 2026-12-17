"""Numerically check supported byte input encodings including sRGB sampler EOTF."""
from session import *
with browser('tests/lab.html') as (p,errors):
    results=p.evaluate("""async()=>{
        const {createRenderer}=await import('/src/engine/render.js');
        const engine=await createRenderer(),gpu=engine.gpu;
        const {defaultCrop}=await import('/src/core/settings.js');
        const {fullRect}=await import('/src/engine/geometry.js');
        const w=256,h=4;
        const raw=Uint8Array.from({length:w*h*4},(_,i)=>i%4===3?255:((i>>2)+(i%4)*65)&255);
        const expected=Float32Array.from(raw,(x,i)=>{
            if(i%4===3)return 1;
            const y=x/255;
            return y<=.04045?y/12.92:((y+.055)/1.055)**2.4;
        });
        const rows=[];
        for(const format of ['byte','srgb']) {
            const src=Object.assign(gpu.texture(w,h,format,raw),{encoding:format==='srgb'?2:0,orientation:1,meta:{width:w,height:h}});
            const t=engine.ingest(src,defaultCrop(),fullRect(),w,h);
            const linear=gpu.read(t);
            const out=engine.output(t);
            const codes=gpu.read(out);
            let error=0,sum=0,codeMax=0;
            for(let i=0;i<linear.length;i++){
                const diff=Math.abs(linear[i]-expected[i]);
                error=Math.max(diff,error);sum+=diff;
                codeMax=Math.max(codeMax,Math.abs(codes[i]-raw[i]));
            }
            rows.push({format,maxError:error,meanError:sum/(w*h*3),codeMax});
            gpu.release(out);gpu.release(t);gpu.destroy(src);
        }
        gpu.trim();
        return {rows,gpu:gpu.stats()};
    }""")
    print(results,flush=True)
    write_measurement('transfer',dict(**results,errors=errors))
    assert not errors and results['rows'][0]['maxError']<1e-6
    assert all(row['codeMax']==0 for row in results['rows'])
