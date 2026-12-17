"""Compare a single GPU pass graph and the complete strip-based TIFF writer."""
from session import *
import os

def global_pool():
    # Analytic nonlocal filter. A single missing row alters the entire window.
    from onnx import TensorProto as T,helper as h
    im=lambda name:h.make_tensor_value_info(name,T.FLOAT,[1,3,256,256])
    const=lambda name,value:h.make_tensor(name,T.FLOAT,[1],[value])
    op=h.make_node
    graph=h.make_graph([
        op("GlobalAveragePool",["pixels"],["average"]),
        op("Mul",["pixels","a"],["base"]),
        op("Mul",["average","b"],["global"]),
        op("Add",["base","global"],["clean"])
    ],'Mean-preserving patch filter',[im('pixels')],[im('clean')],[const('a',.60),const('b',.40)])
    return h.make_model(graph,opset_imports=[h.make_opsetid('',17)],ir_version=8).SerializeToString()

cases=[
    (1979,391,'plain'),
    (1979,391,'detail'),
    (391,1979,'rotated'),
    (3961,713,'resize'),
    (1979,391,'network'),
    (1979,391,'demosaic'),
    (2011,421,'channel-mean'),
    (417,2037,'vertical-mean')
]
with browser('tests/lab.html') as (p,errors):
    rows=[]
    for width,height,mode in cases:
        if os.environ.get('AF_CASE') and os.environ['AF_CASE']!=mode:continue
        if mode.endswith('-mean'):
            p.locator('input').set_input_files(dict(name='mean.onnx',mimeType='application/octet-stream',buffer=global_pool()))
        row=p.evaluate("""async ([width,height,mode])=>{
            const {createRenderer}=await import('/src/engine/render.js');
            const {renderExport}=await import('/src/engine/export.js');
            const {sizeOf,webGeometry}=await import('/src/engine/geometry.js');
            const {defaults}=await import('/src/core/settings.js');
            const {NeuralEngine}=await import('/src/engine/onnx.js');
            window.engine??=await createRenderer();
            const gpu=engine.gpu,net=new NeuralEngine();
            const resized=mode==='resize',neural=['network','demosaic'].includes(mode)||mode.endsWith('-mean');
            const meta={width,height,kelvin:6500};
            const s=defaults(meta);
            if(mode!=='plain')Object.assign(s,{
                Exposure2012:.38,Temperature:5820,Tint:9,Contrast2012:24,Blacks2012:-5,Highlights2012:-14,
                Texture:43,Clarity2012:22,Dehaze:11,Saturation:7,Vibrance:9,HueAdjustmentAqua:21,
                ToneCurvePV2012:[[0,5],[83,78],[140,156],[192,201],[255,250]],
                Sharpness:79,SharpenDetail:55,SharpenEdgeMasking:46,SharpenRadius:2.3,
                VignetteAmount:21,PostCropVignetteAmount:-22,PostCropVignetteFeather:25,
                LuminanceSmoothing:76,ColorNoiseReduction:70,
                GrainAmount:66,GrainSize:17,GrainFrequency:81
            });
            if(mode==='rotated'||resized)Object.assign(s.crop,{angle:7.45,flipX:true,x:.012,y:.013,w:.98,h:.98});
            if(neural)Object.assign(s.neural,{engine:'onnx',model:mode==='network'?'airframes-s':'airframes-d',provider:'wasm',tile:256,overlap:48});
            if(mode.endsWith('-mean')){
                s.neural.model='patch-mean';
                await net.open(s.neural,document.querySelector('input').files[0]);
            }
            const pixels=new Uint16Array(width*height*4);
            let seed=77355;
            function random(){seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;}
            for(let y=0;y<height;y++)for(let x=0;x<width;x++){
                const value=.29+.08*Math.sin(y*.035)+.09*Math.cos(x*.07)+
                    .09*(Math.round(x/13)%2)+.12*(Math.round(y/23)%2);
                const off=(y*width+x)*4;
                for(let c=0;c<3;c++)pixels[off+c]=(value+.03*c+.06*random())*65535;
                pixels[off+3]=65535;
            }
            const source=await gpu.upload({w:width,h:height,meta,pixels});
            const opts={format:'tiff',mode:resized?'long':'full',sharp:resized};
            const result=await renderExport(engine,source,s,opts,net);
            const {w,h}=result;
            const bytes=await result.blob.arrayBuffer();
            const actual=new Uint16Array(bytes,bytes.byteLength-w*h*6);
            const srcSize=sizeOf(meta,s.crop),sx=srcSize.w/w,sy=srcSize.h/h;
            const {target}=await engine.develop(source,s,{...srcSize,network:net});
            const res=engine.resize(target,w,h,sx,sy,0,0,resized);
            const encoded=engine.output(res,{format:'float'});
            const expected=gpu.read(encoded);
            gpu.release(res);gpu.release(encoded);gpu.destroy(source);
            await net.dispose();gpu.trim();
            const dim=neural?1024:1792,tw=Math.floor(dim/Math.max(sx,1)),th=Math.floor(dim/Math.max(sy,1));
            let sum=0,max=0,seam=0,smax=0,ns=0,nonzero=0;
            const histogram=new Uint32Array(65536);
            for(let y=0;y<h;y++)for(let x=0;x<w;x++){
                const border=(x>tw-7&&(x%tw<6||x%tw>tw-7))||(y>th-7&&(y%th<6||y%th>th-7));
                const k=y*w+x;
                for(let c=0;c<3;c++){
                    const delta=Math.abs(Math.round(expected[k*4+c]*65535)-actual[k*3+c]);
                    max=Math.max(max,delta);sum+=delta;histogram[delta]++;nonzero+=Number(delta!==0);
                    if(border){smax=Math.max(smax,delta);seam+=delta;ns++;}
                }
            }
            const count=3*w*h;
            let p99=0,acc=0;
            for(let i=0;i<histogram.length;i++){acc+=histogram[i];if(acc>=count*.99){p99=i;break;}}
            return {mode,w,h,tw,th,count,mae:sum/count,max,p99,nonzero,seamCount:ns,seamMAE:seam/ns,seamMax:smax,stats:gpu.stats()};
        }""",[width,height,mode])
        print(row,flush=True);rows.append(row)
    assert not errors
    write_measurement(os.getenv('AF_LABEL','seams'),dict(rows=rows,errors=errors))
    for r in rows:
        assert r['seamCount']>0
        assert r['stats']['active']==16384,r['stats']
        assert r['seamMAE']<.04 and r['mae']<.04 and r['seamMax']<5,r
    print('PASS export seams')
