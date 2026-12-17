"""Compare cached and uncached linear output, including specialised GLSL and ROI changes."""
import sys
from session import browser,write_measurement,Path
files=Path(sys.argv[1])
with browser('tests/lab.html') as (p,errors):
    p.locator('input').set_input_files([files/k for k in ['noisy.dng','gradient.jpg','precision.tif']])
    data=p.evaluate("""async()=>{
       const {createRenderer}=await import('/src/engine/render.js');
       const {decode}=await import('/src/engine/decode.js');
       const {defaults}=await import('/src/core/settings.js');
       const {NeuralEngine}=await import('/src/engine/onnx.js');
       const {fullRect}=await import('/src/engine/geometry.js');
       const engine=await createRenderer(),gpu=engine.gpu;
       const net=new NeuralEngine();
       const srcs=[];
       for(const file of document.querySelector('input').files)srcs.push(await gpu.upload(await decode(file)));
       srcs.push(engine.makeProxy(srcs[1],512));
       // Use the general radius implementation and individual RGBA32F
       // passes as an independent GPU reference, on the exact same texels.
       gpu.files.referenceSharp=await (await fetch('/tests/sharpen-reference.glsl')).text();
       gpu.preparePrograms(['referenceSharp']);
       const pass=gpu.pass.bind(gpu);
       let reference=false,draws;
       const alias={rasterUV:'ingest',camera16:'sensor',linearUV:'ingest',sharpen:'referenceSharp'};
       gpu.pass=(name,src,params,...other)=>{
           if(reference&&name==='basic') {
              const light=pass('tone',src,params);
              draws.push('tone','color');
              try{return pass('color',light,params);}
              finally{gpu.release(light);}
           }
           if(reference&&alias[name])name=alias[name];
           draws.push(name);
           return pass(name,src,params,...other);
       };
       const cases=[],peak={},totals={};
       const baseline=srcs.reduce((sum,t)=>sum+t.size,16384);
       let keyNo=0,peakActive=0,peakCache=0;
       function diff(a,b) {
          if(!a&&!b)return {max:0,lsb:0,different:0};
          if(!a||!b||a.length!==b.length)throw new Error('Unmatched reference size');
          let max=0,lsb=0,different=0;
          for(let i=0;i<a.length;i++){
             const delta=Math.abs(a[i]-b[i]);
             if(!Number.isFinite(delta))throw new Error('Invalid preview');
             max=Math.max(max,delta);
             if(delta>0){
                 different++;
                 lsb=Math.max(lsb,Math.abs(Math.round(a[i]*65535)-Math.round(b[i]*65535)));
             }
          }
          return {max,lsb,different};
       }
       async function measure(label,src,s,params={}) {
         const opts={w:336,h:252,network:net,rect:fullRect(),...params};
         const cacheKey=JSON.stringify([keyNo,opts.w,opts.h,opts.rect,s.crop]);
         async function one(fresh) {
            reference=fresh;
            draws=[];
            const start=performance.now();
            const {target,compare}=await engine.develop(src,s,{...opts,cacheKey:fresh?'':cacheKey});
            const data=gpu.read(target);
            const second=compare?gpu.read(compare):null;
            const time=performance.now()-start;
            const encoded=engine.output(target,{format:'float'});
            const rgba=gpu.read(encoded);
            gpu.release(encoded);gpu.release(target);gpu.release(compare);
            peakActive=Math.max(peakActive,gpu.stats().active);
            const {stageBytes,stageLimit}=engine.stages.stats();
            if(stageBytes>stageLimit)throw new Error('Exceeded cache budget');
            peakCache=Math.max(stageBytes,peakCache);
            return {data,second,rgba,draws,time};
         }
         const cached=await one(false),fresh=await one(true);
         const linear=diff(cached.data,fresh.data),comparison=diff(cached.second,fresh.second);
         const output=diff(cached.rgba,fresh.rgba);
         const row={label,linear,comparison,output,hits:engine.stages.stats().stageHits,
                passes:cached.draws.slice(0,-1),freshPasses:fresh.draws.slice(0,-1),ms:cached.time,fullMs:fresh.time};
         cases.push(row);
         if(label.startsWith('remix')){
            for(const k of ['ms','fullMs'])totals[k]=(totals[k]||0)+row[k];
         }
         return row;
       }
       const basic={Exposure2012:.36,Contrast2012:7,Vibrance:8,Saturation:-9};
       const presence={Texture:42,Clarity2012:15,Dehaze:3};
       const noise={LuminanceSmoothing:73,ColorNoiseReduction:64,DenoiseDetail:50};
       const raw=srcs[0],settings={...defaults(raw.meta),...basic};
       await measure('first',raw,settings);
       await measure('new contrast',raw,{...settings,Contrast2012:20});
       await measure('activate noise',raw,{...settings,...noise});
       await measure('activate local contrast',raw,{...settings,...noise,...presence});
       for(let i=0;i<8;i++){
          await measure('remix '+i,raw,{...settings,...noise,...presence,Texture:i*12-36,Clarity2012:50-i*10,Sharpness:44,
             SharpenRadius:[.5,.6,.74,.88,.96,1,1.2,2.8][i]});
       }
       await measure('changed light',raw,{...settings,...noise,...presence,Exposure2012:-.7});
       await measure('changed noise',raw,{...settings,...noise,...presence,LuminanceSmoothing:84},{noiseBefore:true});
       await measure('off',raw,settings,{before:true});
       await measure('return',raw,{...settings,...noise,...presence});
       const crop={...settings.crop,x:.033,y:.04,w:.91,h:.85,angle:9,turn:1,flipX:true};
       await measure('rotate and crop',raw,{...settings,crop,...noise,...presence});
       await measure('other viewport',raw,{...settings,crop,...noise,...presence},{rect:{x:.12,y:.22,w:.31,h:.41}});
       const onnx={...settings,...noise,neural:{...settings.neural,engine:'onnx',provider:'wasm'}};
       await measure('network',raw,onnx,{w:140,h:105,noiseBefore:true});
       await measure('network strength',raw,{...onnx,LuminanceSmoothing:33},{w:140,h:105,noiseBefore:true});
       net.clearCache();
       for(const [i,src] of srcs.entries()) {
          // A source or a viewport switch must invalidate all dependent stages.
          const s={...defaults(src.meta),...basic,crop};
          await measure('preset '+i,src,{...s,ConvertToGrayscale:true,GrayMixerOrange:26,ToneCurvePV2012:[[0,8],[80,53],[255,240]]});
          await measure('colour '+i,src,{...s,Temperature:6700,Whites2012:-21,Highlights2012:-55});
          await measure('grading '+i,src,{...s,...presence,ColorGradeMidtoneHue:52,ColorGradeMidtoneSat:19});
       }
       // Impose an intentionally tiny limit to exercise reference release
       // and least-recent eviction with multiple still-active passes.
       engine.stages.clear();
       engine.stages.limit=336*252*16;
       keyNo++;
       for(let i=0;i<3;i++)
          await measure('eviction '+i,raw,{...settings,...noise,...presence,Texture:22*i});
       engine.stages.clear();
       await net.dispose();
       const active=gpu.stats().active;
       for(const src of srcs)gpu.destroy(src);
       gpu.trim();
       const final=gpu.stats();
       const stats=engine.stages.stats();
       engine.dispose();
       return {cases,baseline,active,final,peakActive,peakCache,stats,totals};
    }""")
    data['errors']=errors
    write_measurement('preview-graph',data)
    print('Max',max(r['linear']['max'] for r in data['cases']),max(r['output']['lsb'] for r in data['cases']))
    print('Bytes',data['baseline'],data['active'],data['final']['active'],'remix',data['totals'])
    assert not errors and data['active']==data['baseline'] and data['final']['active']==16384
    assert data['stats']['stageBytes']==0 and data['final']['pooled']==0
    for row in data['cases']:
        assert row['linear']['max']<1e-5 and row['comparison']['max']<1e-5 and row['output']['lsb']<=1,row
        if row['label'].startswith('remix'):
            assert not set(row['passes']) & {'pyramid','guided','denoise','camera16','sensor'},row
            assert 'pyramid' in row['freshPasses'] and 'denoise' in row['freshPasses']
    print('PASS',len(data['cases']),'preview revisions')

