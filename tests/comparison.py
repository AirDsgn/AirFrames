"""Check both sides of a moving split at pixel level and interrupt in-flight inference."""
from session import *
import sys
source=Path(sys.argv[1]).resolve()
with browser('tests/lab.html') as (p,errors):
    p.locator('input').set_input_files(str(source/'noisy.dng'))
    out=p.evaluate("""async()=>{
        const {WorkerPool}=await import('/src/core/pool.js');
        const {defaults}=await import('/src/core/settings.js');
        const file=document.querySelector('input').files[0];
        const worker=new WorkerPool(1,'Просмотр');
        const meta={width:1024,height:768,raw:true,kelvin:6500};
        const state={...defaults(meta),Exposure2012:.77,Contrast2012:20,ConvertToGrayscale:true};
        const input={id:'raw',name:file.name,file,meta,state,w:512,h:384,native:true};
        const bitmap=async b=>{
            const canvas=new OffscreenCanvas(b.width,b.height),ctx=canvas.getContext('2d');
            ctx.drawImage(b,0,0);
            b.close();
            const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
            return data;
        };
        const render=async (split,noiseBefore=false)=>{
            const time=performance.now();
            const r=await worker.run('render',{...input,split,noiseBefore},{key:'loupe'});
            const ms=performance.now()-time;
            const pixels=await bitmap(r.bitmap);
            return {pixels,stats:r.stats,ms,hist:r.hist};
        };
        function compare(left,right){
            const a=left.pixels,b=right.pixels;
            let changed=0,outer=0;
            for(let i=0;i<a.length;i+=4){
                const x=i/4%input.w;
                if(a[i]===b[i]&&a[i+1]===b[i+1]&&a[i+2]===b[i+2])continue;
                if(x<input.w*.25||x>=input.w*.75)outer++;
                else changed++;
            }
            return {changed,outer,sameHistogram:left.hist.every((v,i)=>v===right.hist[i]),
              hits:right.stats.comparisonHits-left.stats.comparisonHits,paired:right.stats.pair,
              firstMs:left.ms,nextMs:right.ms};
        }
        const start=await render(.25),next=await render(.75);
        const report={initial:compare(start,next)};
        const end=await render(0);
        report.released=(await worker.run('stats',{})).pair===false;
        state.LuminanceSmoothing=85;state.ColorNoiseReduction=92;
        Object.assign(state.neural,{engine:'onnx',model:'airframes-d',tile:128,overlap:32,provider:'wasm'});
        let interrupted=0,tiles=0,exit='';
        try{
            const cancelled=await worker.run('render',{...input,split:.5,noiseBefore:true},{key:'loupe',oninfo:i=>{
                if(i.phase==='inference'){interrupted=i.index;tiles=i.total;if(i.index===1)worker.cancelPending('loupe');}
            }});
            cancelled.bitmap.close();
        }catch(e){exit=e.name}
        report.cancellation={interrupted,tiles,exit};
        state.neural.tile=256;state.neural.overlap=48;
        const before=await render(.25,true),after=await render(.75,true);
        report.loupe=compare(before,after);
        state.Exposure2012=-.66;
        const updated=await render(.75,true);
        report.invalidated=!after.hist.every((v,i)=>v===updated.hist[i])&&after.stats.comparisonHits===updated.stats.comparisonHits;
        await worker.run('release',{});
        report.idle=await worker.run('stats',{});
        worker.close();
        return report;
    }""")
    print(out,flush=True)
    for key in ['initial','loupe']:
        row=out[key]
        assert not row['outer'] and row['changed']>1000 and row['sameHistogram'] and row['paired'] and row['hits']==1,row
    stop=out['cancellation']
    assert stop['exit']=='AbortError' and 0<stop['interrupted']<stop['tiles']
    end=out['idle']
    assert out['released'] and out['invalidated'] and not end['pair']
    assert end['active']==16384 and not end['pooled'] and not end['retained']
    assert not errors,errors
    out['errors']=errors
    write_measurement('comparison',out)
    print('PASS comparison',flush=True)
