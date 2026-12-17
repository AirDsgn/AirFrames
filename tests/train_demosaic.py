"""Generate camera-like AHD pairs, then train the optional AirFrames D network.

Entirely synthetic. No photographs, URLs, or editor catalog records are used.
Usage: python tests/train_demosaic.py pairs build/af-pairs
       python tests/train_demosaic.py train build/af-pairs
"""
from pathlib import Path
import math,os,sys,time,tempfile
os.environ.setdefault('OMP_NUM_THREADS','1')
os.environ.setdefault('OPENBLAS_NUM_THREADS','1')
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

seed=725003
samples=1024
side=320
weights=Path(__file__).resolve().parent.parent/'wasm'/'airframes-d.onnx'
def scene(n):
    # Vary scene frequency spectra, contrast, geometry and reflectance.
    rng=np.random.default_rng(seed+n)
    U=rng.uniform
    H=side
    def color():
        return np.minimum(1,np.array([U(.2,1)]*3)*U(.75,1.2,3)*U(.04,1.1))
    def rgb():return tuple((color()*255).round().astype(int))
    def pos():return int(U(-.3,1.1)*H)
    img=Image.new('RGB',(H,H),color=rgb())
    pen=ImageDraw.Draw(img)
    if n%10:
        for _ in range(int(U(8,60))):
            x,y=pos(),pos()
            a,b=int(U(.08,.85)*H),int(U(.08,.85)*H)
            typ=int(U(0,6))
            if typ==0:pen.rectangle((x,y,x+a,y+b),fill=rgb())
            if typ==1:pen.ellipse((x,y,x+a,y+b),fill=rgb())
            if typ in (2,3):pen.polygon([(pos(),pos()) for _ in range(int(U(3,8)))],fill=rgb())
            if typ==4:
                col=rgb()
                for _ in range(int(U(10,55))):
                    c,d=U(-30,30),U(0,20)
                    pen.line([(x+c,y+d),(x+a+c,y+b+d)],width=int(U(1,4)),fill=col)
            if typ==5:
                for _ in range(int(U(12,180))):
                    xx,yy=x+U(0,a),y+U(0,b)
                    r=U(.6,9)
                    pen.ellipse((xx,yy,xx+r,yy+r),fill=rgb())
    blur=U(0,1)**2*2.4
    if blur>.14:img=img.filter(ImageFilter.GaussianBlur(blur))
    out=np.asarray(img,dtype=np.float32)/255.
    yy,xx=np.indices((H,H),dtype=np.float32)/(H-1.)
    angle=U(0,2*math.pi)
    axis=xx*math.cos(angle)+yy*math.sin(angle)
    if n%7:
        for s in (3,6,12,24,48,96,192):
            a=rng.normal(size=(s,s)).astype(np.float32)
            vals=np.array(Image.fromarray(a).resize((H,H),Image.Resampling.BICUBIC))
            out+=vals[...,None]*(U(.05,.3)/(s**U(.42,1.1)))*U(.5,1.2,3)
    if n%4==0:
        c=math.tau*axis*U(3,117)
        if n%8==0:t=np.tanh(np.sin(c)*U(1.2,19))
        else:t=np.sin(c+U(0,5)*np.sin(yy*U(3,43)))
        out+=t[...,None]*(U(.03,.25)*U(.5,1.,3))
    if n%9==1:
        out[:]=U(.05,.82)+axis[...,None]*U(-.25,.25)
    if n%10==0:
        out[:]=U(.015,.78)
        if n%20:out+=(axis>float(np.median(axis)))[...,None]*U(.01,.37)
    if n%3==0:out=out.mean(2,keepdims=True)*U(.93,1.06,3)
    scale=2.**U(-3.9,.75)
    out=np.clip(out*scale,0,1.85)
    if n%5:
        # A simple camera primary response prior to Rec.709 conversion.
        share=U(.15,.55)
        out=out*(1-share)+out.mean(axis=-1,keepdims=True)*share
    tile=np.array([[0,1],[1,2]])
    bayer=np.take_along_axis(out,np.tile(tile,(H//2,H//2))[...,None],axis=2).squeeze()
    # Poisson shot noise and normal read noise precede interpolation.
    photons=math.exp(U(math.log(100),math.log(11000)))
    sigma=math.exp(U(math.log(.0008),math.log(.031)))
    if n%21==0:photons*=15;sigma*=.15
    noisy=rng.poisson(bayer*photons)/photons+rng.normal(0,sigma,bayer.shape)
    if n%7==3:
        noisy+=rng.normal(0,sigma*.13,(H,1))
    return np.round(np.clip(np.stack([noisy,bayer]),0,2)*32767.5).astype(np.uint16)

def pair(index):
    import rawpy
    from fixtures import dng
    result=[]
    with tempfile.TemporaryDirectory() as tmp:
        file=Path(tmp)/'mosaic.dng'
        for array in scene(index):
            dng(file,array)
            with rawpy.imread(str(file)) as decoder:
                img=decoder.postprocess(demosaic_algorithm=rawpy.DemosaicAlgorithm.AHD,output_color=rawpy.ColorSpace.raw,
                    output_bps=16,use_camera_wb=True,use_auto_wb=False,highlight_mode=1,gamma=(1,1),
                    no_auto_bright=True,adjust_maximum_thr=0,user_flip=0)
                result.append(img)
    return index,np.concatenate(result,axis=-1)

def dataset(path):
    from multiprocessing import get_context
    path.mkdir(exist_ok=True,parents=True)
    data=np.lib.format.open_memmap(path/'pairs.npy',mode='w+',dtype=np.uint16,shape=(samples,side,side,6))
    start=time.monotonic()
    with get_context("spawn").Pool(2) as pool:
        for i,(index,d) in enumerate(pool.imap_unordered(pair,range(samples))):
            data[index]=d
            if i%64==0:print(i,int(time.monotonic()-start),'s',flush=True)
    data.flush()
    print('complete',data.nbytes,time.monotonic()-start,flush=True)


def train(directory,steps=22000):
    import torch as t
    import torch.nn as nn
    import torch.nn.functional as F
    import onnx
    from onnx import TensorProto,helper,numpy_helper
    t.manual_seed(seed)
    t.set_num_threads(2)
    rng=np.random.default_rng(seed)
    data=np.load(directory/'pairs.npy',mmap_mode='r')
    assert data.shape==(samples,side,side,6)
    dilation=[1,1,2,3,2,1,1]
    radius=sum(dilation)
    dims=[3]+[16]*(len(dilation)-1)+[3]
    layers=[nn.Conv2d(a,b,3,padding=d,dilation=d) for a,b,d in zip(dims,dims[1:],dilation)]
    net=nn.Sequential(*(fn for conv in layers[:-1] for fn in (conv,nn.ReLU(inplace=True))),layers[-1]).to(memory_format=t.channels_last)
    def save():
        nodes=[];initial=[]
        name='linear_rgb'
        for i,(conv,space) in enumerate(zip(layers,dilation)):
            w,b='W%d'%i,'b%d'%i
            initial.extend([numpy_helper.from_array(conv.weight.detach().contiguous().numpy(),w),
                            numpy_helper.from_array(conv.bias.detach().numpy(),b)])
            q='c%d'%i
            nodes.append(helper.make_node('Conv',[name,w,b],[q],pads=[space]*4,dilations=[space]*2,kernel_shape=[3,3]))
            name=q
            if i<len(layers)-1:
                name='r%d'%i
                nodes.append(helper.make_node('Relu',[q],[name]))
        nodes.append(helper.make_node('Sub',['linear_rgb',name],['clean_rgb']))
        def io(n):return helper.make_tensor_value_info(n,TensorProto.FLOAT,[1,3,'H','W'])
        graph=helper.make_graph(nodes,'AirFrames D',[io('linear_rgb')],[io('clean_rgb')],initial)
        model=helper.make_model(graph,producer_name='AirFrames',opset_imports=[helper.make_opsetid('',17)])
        model.ir_version=8
        model.doc_string="Denoise scene-linear RGB. Synthetic AHD mosaic pairs. Receptive field 23 x 23."
        onnx.checker.check_model(model)
        onnx.save(model,directory/'candidate.onnx')
    optimizer=t.optim.Adam(net.parameters(),lr=.0013)
    scheduler=t.optim.lr_scheduler.CosineAnnealingLR(optimizer,steps,eta_min=.000035)
    batch=10
    sz=48
    hold=64
    def patch(test=False):
        inds=rng.integers(samples-hold if test else 0,samples if test else samples-hold,size=batch)
        xy=rng.integers(9,side-sz-9,(batch,2))
        raw=np.stack([data[j,y:y+sz,x:x+sz,:] for j,(x,y) in zip(inds,xy)])
        raw=t.from_numpy(raw.astype(np.float32)/32767.5)
        if rng.random()<.5:raw=raw.flip(1)
        if rng.random()<.5:raw=raw.flip(2)
        if rng.random()<.5:raw=raw.transpose(1,2)
        pairs=raw.reshape(batch,-1,3)
        # Row sums stay at 1 so a neutral patch remains neutral.
        v=t.rand(batch,3,3)
        v=v/v.sum(dim=2,keepdim=True)
        scale=t.rand(batch,1,1)**1.6*1.6
        mat=t.eye(3).unsqueeze(0)*(1+scale)-v*scale
        rgb=(pairs@mat.transpose(1,2)).reshape(batch,sz,sz,6).permute(0,3,1,2)
        a,b=rgb[:,:3],rgb[:,3:]
        if not test and rng.random()<.07:
            # Protect clean detail and smooth gradients.
            a=b+(a-b)*.08
        return (a.contiguous(memory_format=t.channels_last),b.contiguous(memory_format=t.channels_last))
    def inside(y):return y[:,:,radius:-radius,radius:-radius]
    bench=[patch(test=True) for i in range(20)]
    best_loss=math.inf
    start=time.monotonic()
    for step in range(steps):
        x,y=patch()
        delta=inside(x-net(x)-y)
        # Robust error, a small quadratic term, two gradient losses and a mean penalty.
        main=(delta.square()+.000001).sqrt().mean()+delta.square().mean()*.45
        edges=delta.diff(dim=3).abs().mean()+delta.diff(dim=2).abs().mean()
        mean=F.avg_pool2d(delta,4,4).abs().mean()
        loss=main+.063*edges+.24*mean
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(net.parameters(),.25)
        optimizer.step();scheduler.step()
        if step%500==0 or step==steps-1:
            with t.no_grad():
                before=t.cat([inside(x-y) for x,y in bench]).square().mean().sqrt().item()
                after=t.cat([inside(x-net(x)-y) for x,y in bench]).square().mean().sqrt().item()
                gain=20*math.log10(before/after)
                if after<best_loss:
                    save();best_loss=after
                print(step,'RMSE',before,after,'gain',gain,'elapsed',round(time.monotonic()-start,1),flush=True)
    print('Best RMSE',best_loss,flush=True)

if __name__=='__main__':
    folder=Path(sys.argv[2]).resolve()
    if sys.argv[1]=='pairs':dataset(folder)
    elif sys.argv[1]=='train':train(folder)
    else:raise SystemExit('Choose pairs or train.')

