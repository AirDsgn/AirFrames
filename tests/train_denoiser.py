"""Train the bundled, deliberately compact linear RGB denoiser on synthetic patches.

Requires torch CPU 2.8, numpy 2.3 and onnx 1.18. No input photographs or downloads.
"""
import math
from pathlib import Path
import numpy as np
import torch as t
import torch.nn.functional as F
from torch import nn
import onnx
from onnx import TensorProto, helper, numpy_helper

t.manual_seed(9257)
t.set_num_threads(2)
channels = [3, 16, 16, 16, 16, 3]
layers = [nn.Conv2d(a,b,3,padding=1) for a,b in zip(channels,channels[1:])]
net = nn.Sequential(*(layer for conv in layers[:-1] for layer in (conv, nn.ReLU())), layers[-1])
opt = t.optim.Adam(net.parameters(), lr=.0015)
total = 15000
scheduler = t.optim.lr_scheduler.CosineAnnealingLR(opt, total, eta_min=.00006)
w = 36
batch = 12
y,x = t.meshgrid(*[t.linspace(-1,1,w)]*2, indexing='ij')

def patches():
    def r(c=1):
        return t.rand(batch,c,1,1)
    # Spectral falloff, smooth colour gradients, shadows and disjoint reflectances.
    a = (r(3)*.75+r()*.25)**2
    for n,amp in ((2,.42),(4,.22),(8,.12),(16,.055),(32,.027)):
        u=t.randn(batch,1,n,n)*.8+t.randn(batch,3,n,n)*.2
        a=a+F.interpolate(u,(w,w),mode='bicubic',align_corners=False)*amp*r()
    for k in range(4):
        phi=r()*math.tau
        u=x*t.cos(phi)+y*t.sin(phi)+r()*1.5-.75
        v=y*t.cos(phi)-x*t.sin(phi)+r()*1.5-.75
        d=t.where(r()<.45, t.sqrt(u*u+v*v)-r()*.8, u)
        alpha=t.sigmoid(d*(20+300*r()))
        a=a+(r(3)-.5)*r()*alpha
    # Resolved fine detail and periodic test structures.
    phase=r()*math.tau
    a=a+t.cos((x*t.cos(phase)+y*t.sin(phase))*(2+51*r()))*(r()**4)*.22
    a=t.where(r()<.1,r(3),a).clamp(0,1.6)
    read=.001+r()**2*.048
    shot=r()**2*.009
    sigma=(read**2+shot*a).sqrt()*(.65+.7*r(3))
    z=t.randn_like(a)
    # Mix in low-pass correlated components resembling demosaiced sensor noise.
    k=r()*.6
    noise=((1-k)*z+k*F.avg_pool2d(z,3,1,1)*2.4)*sigma
    b=a+noise
    return b,a

def save():
    nodes=[]
    initial=[]
    name='linear_rgb'
    for i,conv in enumerate(layers):
        weights,bias='W%d'%i,'b%d'%i
        initial += [numpy_helper.from_array(conv.weight.detach().numpy(),weights),
                    numpy_helper.from_array(conv.bias.detach().numpy(),bias)]
        output='c%d'%i
        nodes.append(helper.make_node('Conv',[name,weights,bias],[output],pads=[1]*4,kernel_shape=[3,3]))
        name=output
        if i<len(layers)-1:
            name='r%d'%i
            nodes.append(helper.make_node('Relu',[output],[name]))
    nodes.append(helper.make_node('Sub',['linear_rgb',name],['clean_rgb']))
    def io(name):
        return helper.make_tensor_value_info(name,TensorProto.FLOAT,[1,3,'H','W'])
    graph=helper.make_graph(nodes,'AirFrames S',[io('linear_rgb')],[io('clean_rgb')],initial)
    model=helper.make_model(graph,producer_name='AirFrames',opset_imports=[helper.make_opsetid('',17)])
    model.ir_version=8
    model.doc_string="Denoising, scene linear RGB, synthetic training. Use reflection apron >= 5."
    onnx.checker.check_model(model)
    onnx.save(model,Path(__file__).resolve().parents[1]/'wasm'/'airframes-s.onnx')

def inside(a):
    return a[...,5:-5,5:-5]

test=[patches() for i in range(12)]
for step in range(total):
    b,a=patches()
    pred=b-net(b)
    delta=inside(pred-a)
    # Charbonnier error with a gradient penalty.
    loss=(delta.square()+1e-6).sqrt().mean()+.07*delta.diff(dim=3).abs().mean()+.07*delta.diff(dim=2).abs().mean()
    opt.zero_grad(set_to_none=True)
    loss.backward()
    opt.step()
    scheduler.step()
    if step%500==0 or step==total-1:
        with t.no_grad():
            mse=lambda v: inside(v).square().mean().item()
            before=np.mean([mse(b-a) for b,a in test])
            after=np.mean([mse(b-net(b)-a) for b,a in test])
            print(step,'RMSE',np.sqrt(before),np.sqrt(after),'dB gain',10*math.log10(before/after),flush=True)
            save()
