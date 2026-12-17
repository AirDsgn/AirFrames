"""Compare ONNX Runtime Web on a real reflected patch against source network outputs."""
import argparse,json
from pathlib import Path
from session import browser,write_measurement
ap=argparse.ArgumentParser()
ap.add_argument('folder',type=Path)
ap.add_argument('models',nargs='*',default=['DnCNN','NAFNet','SCUNet','Restormer','SwinIR'])
ap.add_argument('--size',type=int,default=128)
ap.add_argument('--backend',choices=['wasm','webgpu'],default='wasm')
ap.add_argument('--runs',type=int,default=3)
args=ap.parse_args()
root=args.folder.resolve()
for key in args.models:
    size=args.size;base=f'{key}-{size}'
    report=json.loads((root/(base+'.json')).read_text())
    with browser('tests/lab.html',backend='webgpu' if args.backend=='webgpu' else 'swiftshader') as (p,errors):
        p.locator('input').set_input_files([str(root/f) for f in [base+'.onnx',base+'.f32',f'noisy-{size}.f32',f'clean-{size}.f32']])
        output=p.evaluate("""async ({size,backend,key,runs})=>{
          const [file,ref,source,ideal]=document.querySelector('input').files;
          const {NeuralEngine}=await import('/src/engine/onnx.js');
          const engine=new NeuralEngine(),n=size-64;
          const data=async f=>new Float32Array(await f.arrayBuffer());
          const [expected,rgb,clean]=await Promise.all([ref,source,ideal].map(data));
          const rgba=new Float32Array(n*n*4);
          for(let i=0;i<n*n;i++)rgba.set([rgb[i*3],rgb[i*3+1],rgb[i*3+2],1],i*4);
          const config={model:key,provider:backend,overlap:32,tile:size,domain:'srgb',output:'image',sigma:25};
          const first=performance.now();
          await engine.open(config,file);
          const report={provider:engine.provider,openMs:performance.now()-first,schema:engine.schema,runs:[],patch:n};
          for(let i=0;i<runs;i++){
            const start=performance.now();
            let tiles=0;
            const result=await engine.run(rgba,n,n,config,()=>tiles++);
            const ms=performance.now()-start;
            let sum=0,max=0,noise=0,damage=0;
            const toSRGB=x=>x>.0031308?1.055*Math.pow(x,1/2.4)-.055:12.92*x;
            for(let j=0;j<n*n;j++)for(let k=0;k<3;k++){
              const ix=j*3+k,v=toSRGB(result[j*4+k]),d=Math.abs(v-expected[ix]);
              const y=toSRGB(clean[ix]);
              max=Math.max(max,d);sum+=d;
              noise+=(toSRGB(rgb[ix])-y)**2;
              damage+=(v-y)**2;
            }
            report.runs.push({ms,tiles,mae:sum/rgb.length,max,psnrGain:10*Math.log10(noise/damage),provider:engine.provider});
          }
          report.provider=engine.provider;report.providerError=engine.providerError;
          report.browser=navigator.userAgent;
          if(backend==='webgpu'&&navigator.gpu) {
              const adapter=await navigator.gpu.requestAdapter().catch(()=>null);
              if(adapter){
                const {vendor,architecture,device,description,isFallbackAdapter}=adapter.info||{};
                report.adapter={vendor,architecture,device,description,isFallbackAdapter};
              }
          }
          await engine.dispose();
          return report;
        }""",dict(key=key,backend=args.backend,size=size,runs=args.runs))
        report['web']=output;report['errors']=errors
        print(base,output['provider'],round(output['openMs']),'ms to open',output['runs'],flush=True)
        write_measurement('external-'+base+'-'+args.backend,report)
        assert not errors,errors
        assert all(r['mae']<.00008 and r['max']<.005 and r['tiles']==1 for r in output['runs'])
        print('PASS',base,args.backend,flush=True)
