"""Research-only ONNX exports from the five original, separately licensed releases.
The application does not depend on the research weights, Torch or Spandrel.
See tests/README.md for source URLs and the environment.
"""
import argparse,hashlib,json,time
from pathlib import Path
import numpy as np
import torch as torch
import torch.nn.functional as F
import onnx
import onnxruntime as ort
from spandrel import ModelLoader

weights={
    'DnCNN':('dncnn_color_blind.pth','dfe11a6b703304df82cdf236f431fc6492766c7b9119d97e943edeb392c710a3'),
    'NAFNet':('NAFNet-SIDD-width32.pth','89c70e808d1783b6c07911306e106aaf0d4f7f3da8c61078b99ff7f8929a26f4'),
    'SCUNet':('scunet_color_real_psnr.pth','fa78899ba2caec9d235a900e91d96c689da71c42029230c2028b00f09f809c2e'),
    'Restormer':('real_denoising.pth','4cae18bed8a291b9a5deeeab48756bbe6f61fcf7f31a4cca0969b24608601387'),
    'SwinIR':('005_colorDN_DFWB_s128w8_SwinIR-M_noise25.pth','39e264322ba762682de5acee4705aaeda7077b947204b9ce1899519ebd540724'),
}
def digest(file):
    with open(file,'rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()

def chart(length):
    # This is a scale-1 RGB denoising check, including the scale-1 SwinIR-M.
    # Neither the architecture nor checkpoints of the x2/x3/x4 SR task are reused.
    n=length-64
    rng=np.random.default_rng(204206)
    y,x=np.mgrid[0:n,0:n].astype(np.float32)
    y/=n;x/=n
    value=.16+.28*x+.14*y+.22*((x-.55)**2+(y-.58)**2<.21**2)+.055*np.sin(x*89+y*30)*(y<.3)
    rgb=np.stack([value-.1*x,value+.07*y,value-.08*y+.08*x],axis=2)
    noisy=rgb+rng.standard_normal(rgb.shape)*(25/255)
    def linear(v):return np.where(v<=.04045,v/12.92,((v+.055).clip(0)/1.055)**2.4).astype('f4')
    return linear(rgb),linear(noisy),noisy.astype('f4')

class RealDenoise(torch.nn.Module):
    """Functional inference for the released BiasFree Restormer RGB parameters.

    Channel attention operates on [N, heads, C/heads, H*W]; the normalization
    and gating rules follow Zamir et al., CVPR 2022, arXiv:2111.09881.
    """
    def __init__(self,params):
        super().__init__()
        self.storage=torch.nn.ParameterList(
            [torch.nn.Parameter(v,requires_grad=False) for v in params.values()])
        self.names={key:i for i,key in enumerate(params)}
    def get(self,k):return self.storage[self.names[k]]
    def conv(self,z,name,depthwise=False):
        filt=self.get(name+'.weight')
        return F.conv2d(z,filt,padding=int(filt.shape[-1])//2,groups=int(filt.shape[0]) if depthwise else 1)
    def norm(self,z,name):
        gain=self.get(name+'.body.weight')[None,:,None,None]
        centred=z-z.mean(1,True)
        return z*torch.rsqrt((centred*centred).mean(1,True)+.00001)*gain
    def block(self,z,key):
        v=self.norm(z,key+'norm1')
        att=key+'attn.'
        strength=self.get(att+'temperature')
        heads=int(strength.shape[0])
        packed=self.conv(self.conv(v,att+'qkv'),att+'qkv_dwconv',True)
        q,k,values=[x.flatten(2).reshape(1,heads,-1,z.shape[-1]*z.shape[-2]) for x in packed.chunk(3,1)]
        sim=F.normalize(q,dim=-1)@F.normalize(k,dim=-1).transpose(-1,-2)
        aggregation=((sim*strength).softmax(-1)@values).reshape_as(z)
        z=z+self.conv(aggregation,att+'project_out')
        ff=key+'ffn.'
        hidden=self.conv(self.norm(z,key+'norm2'),ff+'project_in')
        u,v=self.conv(hidden,ff+'dwconv',True).chunk(2,1)
        return z+self.conv(F.gelu(u)*v,ff+'project_out')
    def sequence(self,z,stage):
        k=0
        while f'{stage}.{k}.attn.temperature' in self.names:
            z=self.block(z,f'{stage}.{k}.')
            k+=1
        if k==0:raise KeyError(stage)
        return z
    def forward(self,rgb):
        z=self.conv(rgb,'patch_embed.proj')
        levels=[]
        for i in range(1,4):
            z=self.sequence(z,f'encoder_level{i}')
            levels.append(z)
            z=F.pixel_unshuffle(self.conv(z,f'down{i}_{i+1}.body.0'),2)
        z=self.sequence(z,'latent')
        for i in (3,2,1):
            z=F.pixel_shuffle(self.conv(z,f'up{i+1}_{i}.body.0'),2)
            z=torch.cat((z,levels.pop()),dim=1)
            if i>1:z=self.conv(z,f'reduce_chan_level{i}')
            z=self.sequence(z,f'decoder_level{i}')
        return rgb+self.conv(self.sequence(z,'refinement'),'output')

def load(root,key):
    name,expected=weights[key]
    file=root/name
    if digest(file)!=expected:raise ValueError('Verify release checksum: '+name)
    sd=torch.load(file,map_location='cpu',weights_only=True)
    for field in ('params_ema','params','state_dict'):
        if field in sd:
            sd=sd[field]
            break
    if key=='Restormer':return RealDenoise(sd)
    return ModelLoader().load_from_state_dict(sd).model

def export(directory,key,size):
    started=time.perf_counter()
    network=load(directory,key).eval().requires_grad_(False)
    print(key,type(network).__name__,'parameters',sum(p.numel() for p in network.parameters()),flush=True)
    path=directory/(key+'-'+str(size)+'.onnx')
    clean,linear,noisy=chart(size)
    clean.tofile(directory/f'clean-{size}.f32');linear.tofile(directory/f'noisy-{size}.f32')
    x=torch.from_numpy(np.pad(noisy,[(32,32),(32,32),(0,0)],mode='reflect')).permute(2,0,1)[None].contiguous()
    with torch.no_grad():
        reference=network(x).numpy()
        assert reference.shape==tuple(x.shape),reference.shape
        torch.onnx.export(network,x,path,input_names=['rgb_srgb'],output_names=['restored_srgb'],
                          opset_version=17,dynamo=False,do_constant_folding=True)
    onnx.checker.check_model(path)
    op=ort.SessionOptions();op.intra_op_num_threads=2
    session=ort.InferenceSession(path,sess_options=op,providers=['CPUExecutionProvider'])
    sample=session.run(None,{'rgb_srgb':x.numpy()})[0]
    discrepancy=np.abs(sample-reference)
    result=reference[0,:,32:-32,32:-32].transpose(1,2,0)
    result.tofile(directory/f'{key}-{size}.f32')
    def rmse(z):
        return float(np.sqrt(np.square(z-cleansrgb).mean()))
    cleansrgb=np.where(clean<.0031308,12.92*clean,1.055*clean**(1/2.4)-.055)
    report=dict(name=key,size=size,weights=weights[key][0],sourceSha256=weights[key][1],
                parameters=sum(p.numel() for p in network.parameters()),bytes=path.stat().st_size,
                sha256=digest(path),opset=17,rmseNoisy=rmse(noisy),rmseClean=rmse(result),
                psnrGain=float(20*np.log10(rmse(noisy)/rmse(result))),
                nativeMAE=float(discrepancy.mean()),nativeMax=float(discrepancy.max()),
                exportSeconds=time.perf_counter()-started)
    print(json.dumps(report),flush=True)
    assert report['nativeMAE']<.00005 and report['nativeMax']<.005
    (directory/f'{key}-{size}.json').write_text(json.dumps(report,indent=2))

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('folder',type=Path)
    ap.add_argument('key',choices=list(weights))
    ap.add_argument('--size',type=int,default=128)
    args=ap.parse_args()
    assert args.size>64 and args.size%64==0
    torch.set_num_threads(2)
    export(args.folder,args.key,args.size)
