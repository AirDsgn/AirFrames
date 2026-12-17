"""Whole native graph vs cropped 1:1 and 2:1 view, including filter support and grain."""
from session import *
import sys
source=Path(sys.argv[1]).resolve()
with browser('tests/lab.html') as (p,errors):
    p.locator('input').set_input_files(str(source/'noisy.dng'))
    result=p.evaluate("""async()=>{
      const {createRenderer}=await import('/src/engine/render.js');
      const {developViewport}=await import('/src/engine/viewport.js');
      const {sizeOf}=await import('/src/engine/geometry.js');
      const {decode}=await import('/src/engine/decode.js');
      const {defaults}=await import('/src/core/settings.js');
      const {NeuralEngine}=await import('/src/engine/onnx.js');
      const engine=await createRenderer(),gpu=engine.gpu;
      const source=await gpu.upload(await decode(document.querySelector('input').files[0]));
      const network=new NeuralEngine();
      const report=[];
      for(const mode of ['gpu','airframes-d','airframes-s']){
        const s=defaults(source.meta);
        Object.assign(s,{LuminanceSmoothing:77,ColorNoiseReduction:84,DenoiseDetail:54,Sharpness:66,SharpenRadius:2.5,
          Exposure2012:.3,Contrast2012:17,Texture:25,Clarity2012:30,Dehaze:9,Vibrance:24,PostCropVignetteAmount:-24,
          PostCropVignetteRoundness:16,GrainAmount:38,GrainSize:49,GrainFrequency:71});
        if(mode==='airframes-s')Object.assign(s.crop,{turn:1,w:.92,h:.85,x:.04,y:.03,angle:6.7,flipX:true});
        if(mode!=='gpu')Object.assign(s.neural,{engine:'onnx',model:mode,provider:'wasm',tile:256,overlap:48});
        const full=sizeOf(source.meta,s.crop);
        const {target}=await engine.develop(source,s,{...full,network});
        const data=gpu.read(target);gpu.release(target);
        const regions=[[310,246,299,215,1],[314,297,184,115,2],[0,0,113,93,1],[full.w-129,full.h-101,129,101,2]];
        for(const [x0,y0,w,h,z] of regions){
           const rect={x:x0/full.w,y:y0/full.h,w:w/full.w,h:h/full.h};
           const out=await developViewport(engine,source,s,{w:w*z,h:h*z,rect,network});
           const window=gpu.read(out.target);gpu.release(out.target);
           let max=0,border=0,sum=0,diff=0,byteDiff=0;
           for(let y=0;y<h*z;y++)for(let x=0;x<w*z;x++){
             const src=4*((Math.floor(y/z)+y0)*full.w+Math.floor(x/z)+x0);
             const dst=4*(y*w*z+x);
             for(let k=0;k<3;k++){
               const a=data[src+k],b=window[dst+k],err=Math.abs(a-b);
               max=Math.max(max,err);sum+=err;diff+=Number(err>0);
               if(x<16||y<16||x>=w*z-16||y>=h*z-16)border=Math.max(border,err);
               if(Math.round(a*65535)!==Math.round(b*65535))byteDiff++;
             }
           }
           report.push({mode,x0,y0,w,h,z,max,border,mae:sum/(3*w*h*z*z),diff,byteDiff});
        }
      }
      gpu.destroy(source);gpu.trim();await network.dispose();
      return {regions:report,stats:gpu.stats()};
    }""")
    for k in result['regions']:print(k,flush=True)
    result['errors']=errors
    write_measurement('viewport',result)
    assert not errors and result['stats']['active']==16384
    assert len(result['regions'])==12
    assert max(z['max'] for z in result['regions'])<.00001
    print('PASS viewport 1:1 2:1')

