"""Verify real ONNX variants against a native, untiled, fully padded reference."""
from pathlib import Path
import json,tempfile
import numpy as np
import onnx,onnxruntime as ort
from onnx import numpy_helper as nh,helper as oh,TensorProto as tp
from browser import browser
net=Path(__file__).resolve().parents[1]/'wasm'/'airframes-s.onnx'
source=onnx.load(net)
W,H=137,91
pad=16
level=136
rng=np.random.default_rng(384010)
y,x=np.mgrid[:H,:W]
pixels=np.stack([x/W*.6+.05,y/H*.65+.05,.05+.53*(x>64)+.15*(y>48)],axis=-1).astype(np.float32)
pixels+=rng.normal(0,.021,pixels.shape).astype(np.float32)
pixels[7:18,32:51]+=1.06
pixels[67:70,69:73,1]=-.03
op=ort.SessionOptions()
op.intra_op_num_threads=1
native=ort.InferenceSession(net,sess_options=op,providers=['CPUExecutionProvider'])

def reference(c,domain,uses_sigma):
    luma=np.sum(pixels*np.array([.2126,.7152,.0722],np.float32),axis=2,keepdims=True)
    rgb=pixels if c>1 else np.repeat(luma,3,axis=2)
    encoded=domain.startswith('srgb')
    if encoded:
        rgb=np.where(rgb>.0031308,1.055*np.maximum(rgb,0)**(1/2.4)-.055,12.92*rgb)
    sample=np.pad(rgb,[(pad,pad),(pad,pad),(0,0)],mode='reflect')
    clean=native.run(None,{'linear_rgb':sample.transpose(2,0,1)[None].copy()})[0][0].transpose(1,2,0)[pad:-pad,pad:-pad]
    if uses_sigma:
        clean=rgb-(rgb-clean)*(level/255.)
    if c==1:clean=clean[:,:,:1]
    if encoded:
        clean=np.where(clean>.04045,(np.maximum(clean+.055,0)/1.055)**2.4,clean/12.92)
    return clean if c>1 else clean+(pixels-luma)

def build(path,name,order,c,domain,residual,sigma,output_order=None,fixed=False,invalid=False):
    nodes=[];initial=list(source.graph.initializer)
    out_order=output_order or order
    def const(k,arr):
        initial.append(nh.from_array(np.asarray(arr),k))
        return k
    def node(op,ins,out,**kw):
        nodes.append(oh.make_node(op,ins,[out],**kw))
        return out
    def info(s,shape):return oh.make_tensor_value_info(s,tp.FLOAT,shape)
    a,b=(64,96) if fixed else ('H','W')
    def shape(order,channels):return [1,channels,a,b] if order=='NCHW' else [1,a,b,channels]
    image='patch'
    inputs=[info(image,shape(order,c))]
    if order=='NHWC':image=node('Transpose',[image],'nchw',perm=[0,3,1,2])
    power=None
    if c==1:
        image=node('Concat',[image]*3,'rgb',axis=1)
    if c==4:
        power=node('Gather',[image,const('s_index',np.int64([3]))],'embedded_sigma',axis=1)
        image=node('Gather',[image,const('rgb_index',np.int64([0,1,2]))],'rgb',axis=1)
    if sigma is not None:
        inputs.insert(0,info('noise_level',sigma))
        power='noise_level'
        if len(sigma)==4 and sigma[-1]==1 and sigma[1]!=1:
            power=node('Transpose',[power],'map',perm=[0,3,1,2])
    scale=const('scale',np.float32(255 if domain.endswith('255') else 1))
    node('Div',[image,scale],'linear_rgb')
    nodes.extend(source.graph.node)
    v='clean_rgb'
    if power:
        norm=node('Div',[power,scale],'strength')
        delta=node('Sub',['linear_rgb',v],'difference')
        amount=node('Mul',[delta,norm],'attenuation')
        v=node('Sub',['linear_rgb',amount],'weighted')
    if residual:v=node('Sub',['linear_rgb',v],'residual')
    if c==1:v=node('Gather',[v,const('luma_index',np.int64([0]))],'gray',axis=1)
    if out_order=='NHWC':v=node('Transpose',[v],'channelLast',perm=[0,2,3,1])
    ds=shape(out_order,1 if c==1 else 3)
    if invalid:
        v=node('AveragePool',[v],'smaller',kernel_shape=[2,2],strides=[2,2])
        ds=[1,3,32,48]
    out=node('Mul',[v,scale],'prediction')
    g=oh.make_graph(nodes,name,inputs,[info(out,ds)],initial)
    m=oh.make_model(g,opset_imports=[oh.make_opsetid('',17)],producer_name='AirFrames tests')
    m.ir_version=8
    onnx.checker.check_model(m)
    onnx.save(m,path)
    return dict(model=name,layout='auto',domain=domain,output='noise' if residual else 'image',
                overlap=pad,tile=64,provider='wasm',sigma=level,invalid=invalid)

def run():
    specs=[
        ('dynamic','NCHW',3,'linear',False,None),
        ('residual','NHWC',3,'linear',True,None),
        ('fixed','NCHW',3,'srgb255',False,None,'NHWC',True),
        ('reverse','NHWC',3,'linear255',False,None,'NCHW'),
        ('luma','NCHW',1,'srgb',True,None),
        ('sigma-in-channel','NHWC',4,'linear',False,None),
        ('sigma-map-last','NHWC',3,'linear',False,[1,'H','W',1]),
        ('sigma-map-first','NCHW',3,'linear255',True,[1,1,'H','W']),
        ('sigma-map-rank3','NCHW',3,'linear',True,[1,'H','W']),
        ('sigma-matrix','NCHW',3,'linear',False,['H','W']),
        ('sigma-scalar','NHWC',3,'srgb',False,[]),
        ('sigma-batch','NCHW',3,'linear',False,[1]),
        ('bad-size','NCHW',3,'linear',False,None,None,True,True),
        ('reopen','NHWC',3,'linear',False,None)]
    with tempfile.TemporaryDirectory() as tmp,browser('tests/lab.html') as (p,errors):
        root=Path(tmp);paths=[];configs=[]
        def add(name):
            file=root/name
            paths.append(str(file))
            return file
        pixels.tofile(add('noisy.f32'))
        for spec in specs:
            configs.append(build(add(spec[0]+'.onnx'),*spec))
            reference(spec[2],spec[3],spec[2]==4 or spec[5] is not None).tofile(add(spec[0]+'.f32'))
        p.locator('input').set_input_files(paths)
        rows=p.evaluate("""async ({configs,W,H})=>{
            const {NeuralEngine}=await import('/src/engine/onnx.js');
            const network=new NeuralEngine(),files=Array.from(document.querySelector('input').files),rows=[];
            const floats=async f=>new Float32Array(await f.arrayBuffer());
            const src=await floats(files.shift());
            const rgba=new Float32Array(W*H*4);
            for(let i=0;i<W*H;i++)rgba.set([src[i*3],src[i*3+1],src[i*3+2],1],i*4);
            for(const config of configs){
                const model=files.shift(),expected=await floats(files.shift());
                try {
                    await network.open(config,model);
                    const schema=network.schema;
                    const data=await network.run(rgba,W,H,config);
                    let mae=0,max=0,change=0;
                    for(let i=0;i<W*H;i++)for(let c=0;c<3;c++){
                        let delta=Math.abs(data[4*i+c]-expected[3*i+c]);
                        mae+=delta;max=Math.max(delta,max);change+=Math.abs(data[4*i+c]-src[3*i+c]);
                    }
                    rows.push({name:config.model,input:schema.input,output:schema.output,sigmaShape:schema.sigmaShape,
                               W:schema.W,H:schema.H,mae:mae/src.length,max,change:change/src.length});
                }catch(e){
                    if(!config.invalid)throw e;
                    rows.push({name:config.model,rejected:e.message,released:!network.session});
                }
            }
            await network.dispose();
            return rows;
        }""",dict(configs=configs,W=W,H=H))
        for row,spec in zip(rows,specs):
            print(row['name'],row.get('max',row.get('rejected')),flush=True)
            if row['name']=='bad-size':
                assert row.get('rejected') and row['released']
            else:
                assert row['input']['order']==spec[1] and row['input']['c']==spec[2]
                assert row['output']['order']==(spec[6] if len(spec)>6 else spec[1])
                assert row['mae']<1e-6 and row['max']<2e-5 and row['change']>.0005
        assert not errors,errors
        Path('measurements').mkdir(exist_ok=True)
        Path('measurements/tensors.json').write_text(json.dumps({'cases':rows,'errors':errors},indent=2,ensure_ascii=False))
        print('PASS tensors',len(rows))
if __name__=='__main__':run()
