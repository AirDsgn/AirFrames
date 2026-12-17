from pathlib import Path
import sys,json
from browser import browser
out=Path('measurements')
out.mkdir(exist_ok=True)
backend=sys.argv[2] if len(sys.argv)>2 else 'swiftshader'
model=sys.argv[3] if len(sys.argv)>3 else 'airframes-s'
with browser('tests/lab.html',backend=backend) as (page,errors):
    page.locator('input').set_input_files([str(Path(sys.argv[1])/f) for f in ('noisy.dng','clean.dng')])
    result=page.evaluate("""async ([backend,model])=>{
        const {decode}=await import('/src/engine/decode.js');
        const {createRenderer}=await import('/src/engine/render.js');
        const {NeuralEngine}=await import('/src/engine/onnx.js');
        const {defaults}=await import('/src/core/settings.js');
        const engine=await createRenderer(),gpu=engine.gpu;
        const [noiseFile,cleanFile]=document.querySelector('input').files;
        const src=await gpu.upload(await decode(noiseFile)),clean=await gpu.upload(await decode(cleanFile));
        const s=defaults(src.meta),{w,h}=src;
        const network=new NeuralEngine();
        const dims={w,h,network};
        const l=(arr,x,y)=>{const i=4*(x+y*w);return .2126*arr[i]+.7152*arr[i+1]+.0722*arr[i+2]};
        function metrics(a) {
            let sum=0,sq=0,count=0,chrom=0,gradient=0,contrast=0;
            for(let y=32;y<288;y++) for(let x=28;x<w-28;x++) {
                const v=l(a,x,y),i=4*(x+y*w);sum+=v;sq+=v*v;count++;
                chrom+=(a[i]-a[i+1])**2+(a[i+2]-a[i+1])**2;
            }
            for(let y=355;y<545;y++) gradient+=(l(a,514,y)-l(a,509,y))/190;
            let bars=0;
            for(let y=590;y<730;y++) for(let x=525;x<984;x++) if(x%24===6){
                contrast+=l(a,x+12,y)-l(a,x,y);bars++;
            }
            return {variance:sq/count-(sum/count)**2, chroma:chrom/count,gradient,contrast:contrast/bars,mean:sum/count};
        }
        async function measure(source,settings) {
            const start=performance.now();
            const {target}=await engine.develop(source,settings,dims);
            const data=gpu.read(target);gpu.release(target);
            return {...metrics(data),ms:performance.now()-start};
        }
        const ref=await measure(clean,s),before=await measure(src,s);
        const edits={...s,LuminanceSmoothing:88,DenoiseDetail:48,ColorNoiseReduction:92};
        const wavelet=await measure(src,edits);
        const neural={...edits,neural:{...s.neural,model,engine:'onnx',provider:backend==='webgpu'?'webgpu':'wasm'}};
        const onnx=await measure(src,neural);
        const work=engine.ingest(src,s.crop,{x:0,y:0,w:1,h:1},w,h);
        const pixels=gpu.read(work);
        gpu.release(work);
        const tileResult=await network.run(pixels,w,h,neural.neural);
        // Compare to a true single inference over the whole image.
        const fp=new Float32Array(w*h*3);
        for(let i=0;i<w*h;i++) for(let k=0;k<3;k++) fp[i+k*w*h]=pixels[i*4+k];
        const input=new network.ort.Tensor('float32',fp,[1,3,h,w]);
        const full=(await network.session.run({linear_rgb:input})).clean_rgb;
        let maximum=0,total=0,count=0,seamError=0,seams=0;
        const border=model==='airframes-d'?12:8;
        for(let y=border;y<h-border;y++) for(let x=border;x<w-border;x++) for(let c=0;c<3;c++) {
            const v=Math.abs(full.data[y*w+x+c*w*h]-tileResult[(y*w+x)*4+c]);
            maximum=Math.max(maximum,v);total+=v;count++;
            if(x%160<3||y%160<3){seamError+=v;seams++;}
        }
        input.dispose();full.dispose();
        for(const m of [wavelet,onnx]){
            m.varianceReduction=1-m.variance/before.variance;m.chromaReduction=1-m.chroma/before.chroma;
            m.edgeRetention=m.gradient/ref.gradient;m.barRetention=m.contrast/ref.contrast;
        }
        const result={model,border,ref,before,wavelet,onnx,maximum,mae:total/count,seamMAE:seamError/seams,provider:network.provider,schema:network.schema,webgpuError:network.providerError,gpu:gpu.stats()};
        await network.dispose();
        return result;
    }""",[backend,model])
    result['errors']=errors
    text=json.dumps(result,indent=2,ensure_ascii=False)
    (out/('noise-'+backend+('-d' if model=='airframes-d' else '')+'.json')).write_text(text)
    print(text)
    assert not errors
    assert result['provider']==('webgpu' if backend=='webgpu' else 'wasm'),result['webgpuError']
    if backend=='webgpu':assert result['webgpuError'] is None
    for m in [result['wavelet'],result['onnx']]:
        assert m['varianceReduction']>.30 and m['chromaReduction']>.30
        assert .85<m['edgeRetention']<1.15 and m['barRetention']>.85
    assert result['maximum']<.0001 and result['seamMAE']<.00001
    print('PASS')
