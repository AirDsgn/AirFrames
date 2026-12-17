"""Additional synthetic full-image test pairs outside all training and checkpoint seeds."""
from train_demosaic import pair,samples
from session import write_measurement
import numpy as np
import os,hashlib
from pathlib import Path
import onnxruntime as ort
import onnx
op=ort.SessionOptions()
op.intra_op_num_threads=2
root=Path(__file__).resolve().parent.parent/'wasm'
nets={};details={};luma=np.array([.2126,.7152,.0722],np.float32)
for name in ('s','d'):
    model=root/f'airframes-{name}.onnx'
    graph=onnx.load(model)
    onnx.checker.check_model(graph)
    details[name]=dict(sha256=hashlib.sha256(model.read_bytes()).hexdigest(),
                       parameters=sum(onnx.numpy_helper.to_array(p).size for p in graph.graph.initializer),
                       opset=graph.opset_import[0].version,bytes=model.stat().st_size)
    nets[name]=ort.InferenceSession(model,sess_options=op,providers=['CPUExecutionProvider'])
count=64
def metrics(ref,output):
    # Ignore exactly 12 pixels on all sides, beyond either network's receptive radius.
    ref=ref[12:-12,12:-12];output=output[12:-12,12:-12]
    delta=ref-output
    yl=ref@luma;yo=output@luma
    c=delta-(delta@luma)[...,None]
    gradients=np.diff(yl,axis=1)
    edges=np.abs(gradients)>.05
    return dict(mse=float((delta**2).mean()),yMSE=float(((yo-yl)**2).mean()),
          chromaMSE=float(np.mean(c**2)),bias=float((yo-yl).mean()),
          edgeCount=int(edges.sum()),edgeProjection=float((np.diff(yo,axis=1)[edges]*gradients[edges]).sum()),
          edgeEnergy=float(np.square(gradients[edges]).sum()))
rows=[]
for k in range(count):
    seed=samples+4096+k
    index,fixture=pair(seed)
    assert index==seed>=samples
    a=fixture.astype(np.float32)/32767.5
    # Fixed camera-to-RGB mix with negative off-diagonals and unit neutral response.
    m=np.array([[1.44,-.34,-.10],[-.13,1.41,-.28],[-.03,-.23,1.26]],np.float32)
    noisy=a[:,:,:3]@m.T;clean=a[:,:,3:]@m.T
    row={'seed':seed,'noisy':metrics(clean,noisy)}
    for key,net in nets.items():
        model=net.run(None,{'linear_rgb':noisy.transpose(2,0,1)[None].copy()})[0][0].transpose(1,2,0)
        row[key]=metrics(clean,model)
    rows.append(row)
stats={}
for key in ['noisy','s','d']:
    def total(k):return sum(r[key][k] for r in rows)
    rmse=(total('mse')/count)**.5
    stats[key]=dict(rmse=rmse,lumaRMSE=(total('yMSE')/count)**.5,chromaRMSE=(total('chromaMSE')/count)**.5,
       bias=total('bias')/count,edges=total('edgeCount'),edgeProjection=total('edgeProjection')/total('edgeEnergy'),
       wins=sum(r[key]['mse']<r['noisy']['mse'] for r in rows),
       psnrGain=float(10*np.log10(sum(r['noisy']['mse'] for r in rows)/total('mse'))))
print(stats,flush=True)
write_measurement('quality',dict(count=count,models=details,stats=stats,scenes=rows))
assert min(stats[k]['psnrGain'] for k in nets)>0
assert stats['d']['psnrGain']>3 and stats['d']['edgeProjection']>.85
print('PASS independent synthetic scenes')
