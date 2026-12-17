"""Lossless web display samples from the actual GPU output of the verification charts."""
from session import *
from PIL import Image
import numpy as np
import sys,hashlib,base64
folder=Path(sys.argv[1]).resolve()
out=Path('screens')/'proofs'
out.mkdir(exist_ok=True,parents=True)
results={}
with browser('tests/lab.html') as (p,errors):
    p.evaluate("""async()=>{
        const {createRenderer}=await import('/src/engine/render.js');
        const {NeuralEngine}=await import('/src/engine/onnx.js');
        const {decode}=await import('/src/engine/decode.js');
        const {fitSize}=await import('/src/engine/geometry.js');
        const {defaults}=await import('/src/core/settings.js');
        const engine=await createRenderer(),gpu=engine.gpu,network=new NeuralEngine();
        let src,base;
        window.source=async()=>{
            if(src)gpu.destroy(src);
            src=await gpu.upload(await decode(document.querySelector('input').files[0]));
            base=defaults(src.meta);
            return fitSize(src.meta.width,src.meta.height,1440);
        };
        window.proof=async({edits,model,dimensions})=>{
            const s={...base,...edits};
            if(model)s.neural={...s.neural,engine:'onnx',model,provider:'wasm'};
            const {target}=await engine.develop(src,s,{...dimensions,network});
            const display=engine.output(target);
            const pixels=gpu.read(display);
            gpu.release(target);gpu.release(display);
            return new Promise((resolve,reject)=>{
                const f=new FileReader();
                f.onload=()=>resolve(f.result.split(',')[1]);
                f.onerror=()=>reject(f.error);
                f.readAsDataURL(new Blob([pixels]));
            });
        };
        window.finish=async()=>{await network.dispose();gpu.destroy(src);engine.dispose();};
    }""")
    def load(path):
        p.locator('input').set_input_files(str(path.resolve()))
        return p.evaluate('source()')
    def render(key,model=None,**edits):
        raw=base64.b64decode(p.evaluate('arg=>proof(arg)',dict(edits=edits,model=model,dimensions=dims)))
        arr=np.frombuffer(raw,np.uint8).reshape(dims['h'],dims['w'],4)
        assert np.all(arr[:,:,3]==255)
        data=arr[:,:,:3].copy()
        img=out/(key+'.png')
        Image.fromarray(data).save(img)
        assert np.array_equal(data,np.asarray(Image.open(img)))
        sample=[int(data[y,x,0]) for x,y in [(32,120),(96,120),(32,401),(96,401)]]
        results[key]=dict(model=model,adjustments=edits,size=dims,samples=sample,
                          rgbSHA256=hashlib.sha256(data).hexdigest())
        print(key,sample,flush=True)
        return sample
    dims=load(folder/'range.dng')
    assert render('range')==[255,255,8,4]
    assert render('exposure',Exposure2012=-1)==[222,247,4,2]
    assert render('highlights',Highlights2012=-80)==[213,225,8,4]
    assert render('both',Exposure2012=-.7,Highlights2012=-55)==[206,223,5,2]
    assert render('shadows',Exposure2012=4)==[255,255,55,36]
    dims=load(folder/'noisy.dng')
    render('noisy')
    for key,model in [('wavelet',None),('d','airframes-d'),('s','airframes-s')]:
        render(key,model,LuminanceSmoothing=88,DenoiseDetail=48,ColorNoiseReduction=92)
    dims=load(folder/'clean.dng')
    render('clean')
    if len(sys.argv)>2:
        dims=load(Path(sys.argv[2]))
        render('sony')
        render('sony-ev',Exposure2012=-1,Highlights2012=-45)
    p.evaluate('finish()')
    assert not errors,errors
    assert len({x['rgbSHA256'] for x in results.values()})==len(results)
    write_measurement('proofs',dict(frames=results,errors=errors))
    print('PASS lossless display evidence')

