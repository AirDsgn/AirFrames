"""Response to low-contrast gratings and an oblique edge in a real CFA + AHD pipeline.
The MTF calculation is an engineering comparison, not an ISO 12233 certification.
"""
import sys,os,math
from pathlib import Path
import numpy as np
from fixtures import dng
from session import browser,write_measurement

folder=Path(sys.argv[1]).resolve()
folder.mkdir(exist_ok=True,parents=True)
freq=np.array([3,6,8,12,16,20,24,32],float)/96.
amp=[.13,.065,.032,.015]
angle=float(os.environ.get('AF_ANGLE',0))
rad=math.radians(angle)
x=np.arange(1024);y=np.arange(768)[:,None]
luma=np.broadcast_to(np.array([.035,.18,.42,.70])[x//256],(768,1024)).copy()
slope=5/64
distance=(x-512-(y-304)*slope)/np.sqrt(1+slope**2)
luma[192:416]=.25+.19*np.tanh(distance[192:416]/.94)
for i,a in enumerate(amp):
    q=(x%128-16)*math.cos(rad)+(y[:88]-20)*math.sin(rad)
    luma[416+i*88:504+i*88]=.18+a*np.cos(2*np.pi*freq[x//128]*q+.17)
def save(name,a):
    path=folder/f'mtf-{int(angle)}-{name}.dng'
    dng(path,np.rint(np.clip(a*.5,0,1)*65535))
    return str(path)
names=[save('clean',luma)]
readout=[.003,.006,.012]
electrons=[2480,620,155]
for n,s in zip(electrons,readout):
    rng=np.random.default_rng(1138+n)
    names.append(save(n,rng.poisson(luma*n)/n+rng.normal(0,s,luma.shape)))
def edge(esf):
    values=np.asarray(esf)
    derivative=(values[2:]-values[:-2])*.5
    transformed=np.abs(np.fft.rfft(derivative*np.hamming(len(derivative)),n=8192))
    freq=np.fft.rfftfreq(8192,d=.125)
    response=transformed/abs(transformed[0])
    indices=np.where(response<=.5)[0]
    idx=int(indices[0])
    f=float(np.interp(.5,[response[idx],response[idx-1]],[freq[idx],freq[idx-1]]))
    return f,float(values[-12:].mean()-values[:12].mean())

outputs=[]
with browser('tests/lab.html') as (page,errors):
    page.locator('input').set_input_files(names)
    for index,label in enumerate(['clean',*electrons]):
        series=page.evaluate("""async ({index,freq,rad})=>{
            const {createRenderer}=await import('/src/engine/render.js');
            const {decode}=await import('/src/engine/decode.js');
            const {NeuralEngine}=await import('/src/engine/onnx.js');
            const {defaults}=await import('/src/core/settings.js');
            window.graph??=await createRenderer();
            const gpu=graph.gpu,net=new NeuralEngine();
            const source=await gpu.upload(await decode(document.querySelector('input').files[index]));
            const {w,h}=source;
            let data=[];
            const controls=[['base',0,45,0],['gpu',35,70,42],['gpu',60,45,40],['gpu',88,48,92],['gpu',88,88,92],
                ['airframes-d',60,45,40],['airframes-d',88,48,92],['airframes-s',60,45,40],['airframes-s',88,48,92]];
            for(const [mode,n,d,c] of (index?controls:controls.slice(0,1))){
                const s=defaults(source.meta);
                Object.assign(s,{LuminanceSmoothing:n,DenoiseDetail:d,ColorNoiseReduction:c});
                if(mode.startsWith('air'))Object.assign(s.neural,{engine:'onnx',model:mode,provider:'wasm'});
                const {target}=await graph.develop(source,s,{w,h,network:net,cacheKey:'chart-'+index});
                const rgba=gpu.read(target);
                gpu.release(target);
                const yAt=(x,y)=>{const j=(y*w+x)*4;return .2126*rgba[j]+.7152*rgba[j+1]+.0722*rgba[j+2];};
                const flat=[];
                for(let b=0;b<4;b++){
                    let count=0,sum=0,sq=0,chroma=0;
                    for(let y=24;y<168;y++)for(let x=256*b+20;x<256*b+236;x++){
                        const v=yAt(x,y),j=(y*w+x)*4;
                        count++;sum+=v;sq+=v*v;
                        chroma+=(rgba[j]-rgba[j+1])**2+(rgba[j+2]-rgba[j+1])**2;
                    }
                    flat.push({mean:sum/count,variance:Math.max(0,sq/count-(sum/count)**2),chroma:chroma/count});
                }
                const responses=[];
                for(let i=0;i<4;i++){
                    const band=[];
                    for(let b=0;b<freq.length;b++){
                        let real=0,imag=0,rs=0,is=0,acc=0;
                        for(let y=436+i*88;y<484+i*88;y++)for(let n=0;n<96;n++){
                            const v=yAt(b*128+16+n,y),phase=(n*Math.cos(rad)+(y-436-i*88)*Math.sin(rad))*2*Math.PI*freq[b];
                            const co=Math.cos(phase),si=Math.sin(phase);
                            real+=v*co;imag+=v*si;rs+=co;is+=si;acc+=v;
                        }
                        band.push(2*Math.hypot(real-rs*acc/(48*96),imag-is*acc/(48*96))/(48*96));
                    }
                    responses.push(band);
                }
                const esf=Array(256).fill(0),counts=Array(256).fill(0);
                for(let y=208;y<400;y++)for(let x=480;x<545;x++){
                    const dist=(x-512-(y-304)*5/64)/Math.sqrt(1+25/4096);
                    const b=Math.floor(8*dist+128);
                    if(b<0||b>=256)continue;
                    counts[b]++;esf[b]+=yAt(x,y);
                }
                if(counts.some(x=>x<1))throw Error('incomplete slanted-edge sampling');
                data.push({mode,n,d,c,flat,responses,esf:esf.map((v,i)=>v/counts[i])});
            }
            await net.dispose();gpu.destroy(source);gpu.trim();
            return data;
        }""",dict(index=index,freq=freq.tolist(),rad=rad))
        for row in series:
            row['mtf50'],row['contrast']=edge(row.pop('esf'))
            if not index:ref=row
            row['contrastRatio']=row['contrast']/ref['contrast']
            row['mtfRatio']=row['mtf50']/ref['mtf50']
            row['relative']=(np.array(row['responses'])/np.array(ref['responses'])).tolist()
            if index:
                row['flatReduction']=[1-a['variance']/b['variance'] for a,b in zip(row['flat'],series[0]['flat'])]
                assert np.isfinite(row['relative']).all()
                if row['mode']=='gpu' and row['n']==60:
                    assert min(row['flatReduction'])>.2 and .8<row['mtfRatio']<1.25
                    assert .9<row['contrastRatio']<1.1
            print(label,row['mode'],row['n'],row['d'],round(row.get('flatReduction',[0,0])[1]*100,2),'mtf50',round(row['mtf50'],4),
                  'amp32 x8 x4',round(row['relative'][2][3],4),round(row['relative'][2][6],4),flush=True)
        outputs.append(dict(level=label,readNoise=readout[index-1] if index else 0,series=series))
    assert not errors
write_measurement(os.environ.get('AF_LABEL','mtf'),dict(freq=freq.tolist(),amp=amp,angle=angle,results=outputs,errors=errors))
print('PASS MTF',flush=True)
