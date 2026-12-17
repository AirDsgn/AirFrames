"""Enumerate every possible unsigned 16-bit code in a real CFA, TIFF and PNG."""
from pathlib import Path
import sys,os
import numpy as np,tifffile,imagecodecs
from session import browser,write_measurement
from fixtures import dng
folder=Path(sys.argv[1]).resolve()/'depth'
folder.mkdir(parents=True,exist_ok=True)
ramp=np.arange(65536,dtype=np.uint16).reshape(256,256)
# 8x8, adjacent levels differ by exactly one photosite code left to right.
raw=np.repeat(np.repeat(ramp,8,0),8,1)
dng(folder/'levels.dng',raw)
rgb=np.stack([ramp,65535-ramp,np.bitwise_xor(ramp,np.uint16(0x569a))],2)
tifffile.imwrite(folder/'levels.tif',rgb,photometric='rgb',metadata=None,predictor=True,compression='deflate')
(folder/'levels.png').write_bytes(imagecodecs.png_encode(rgb))
with browser('tests/lab.html') as (p,errors):
    p.locator('input').set_input_files([str(folder/('levels.'+ext)) for ext in ['dng','tif','png']])
    data=p.evaluate("""async()=>{
        const {createRenderer}=await import('/src/engine/render.js');
        const {decode}=await import('/src/engine/decode.js');
        const {defaults}=await import('/src/core/settings.js');
        const {fullRect}=await import('/src/engine/geometry.js');
        const engine=await createRenderer(),gpu=engine.gpu,files=[];
        for(const file of document.querySelector('input').files) {
            const frame=await decode(file),t=await gpu.upload(frame);
            const {w,h}=t,s=defaults(t.meta),raw=t.meta.raw;
            const pixel=k=>raw?((8*(k>>8)+4)*w+8*(k&255)+5)*4+1:k*4;
            const codes=Array.from({length:65536},(_,i)=>i);
            const analysis=read=>{
                const values=new Set();
                let inversions=0,prev=-1,minDiff=Infinity,above=0,aboveUnique=new Set();
                for(let k=0;k<65536;k++) {
                    const v=read(k);
                    if(!Number.isFinite(v))throw Error('bad code at '+k);
                    values.add(v);
                    if(k&&v<prev)inversions++;
                    if(k)minDiff=Math.min(minDiff,v-prev);
                    if(v>1){above++;aboveUnique.add(v);}
                    prev=v;
                }
                return {unique:values.size,above,aboveUnique:aboveUnique.size,inversions,minDiff,
                  sample:Object.fromEntries([0,1,2,255,256,32767,32768,50000,50001,65534,65535].map(k=>[k,read(k)]))};
            };
            const item={file:file.name,codec:t.meta.codec,format:t.format,bits:t.meta.bits};
            item.decoded=analysis(k=>frame.pixels[pixel(k)]);
            const linear=engine.ingest(t,s.crop,fullRect(),w,h);
            let pixels=gpu.read(linear);
            item.linear=analysis(k=>pixels[pixel(k)]);
            if(raw) {
                const t1=engine.tone(linear,{...s,Exposure2012:-1.5},t.meta,fullRect());
                pixels=gpu.read(t1);
                item.atMinus1_5=analysis(k=>pixels[pixel(k)]);
                gpu.release(t1);
                gpu.trim();
                const byte=engine.output(linear);
                const display=gpu.read(byte);
                gpu.release(byte);
                item.display=analysis(k=>display[pixel(k)]);
            }else{
                const encoded=engine.output(linear,{format:'float'});
                pixels=gpu.read(encoded);
                gpu.release(encoded);
                let off=0,max=0;
                for(let k=0;k<65536;k++) for(let c=0;c<3;c++) {
                    const v=Math.round(pixels[4*k+c]*65535);
                    const err=Math.abs(v-frame.pixels[4*k+c]);
                    off+=Number(err!==0);max=Math.max(max,err);
                }
                item.roundtrip={channels:65536*3,different:off,max};
            }
            gpu.release(linear);gpu.destroy(t);gpu.trim();
            files.push(item);
        }
        return {files,stats:gpu.stats(),isolated:crossOriginIsolated,sab:typeof SharedArrayBuffer};
    }""")
    data['errors']=errors
    write_measurement(os.environ.get('AF_LABEL','bitdepth'),data)
    print(data['stats'])
    for v in data['files']:
        print(v['file'],v['decoded']['unique'],v['linear']['unique'],v['linear']['above'],v['linear']['minDiff'],
            v.get('atMinus1_5',{}).get('unique'),v.get('roundtrip'),flush=True)
    assert not errors and data['stats']['active']==16384
    for v in data['files']:
        assert v['bits']==16 and v['format']=='uint'
        assert v['linear']['unique']==65536 and v['linear']['inversions']==0 and v['decoded']['unique']==65536
        if 'roundtrip' in v:assert v['roundtrip']['max']==0
        else:
            assert v['linear']['aboveUnique']>32000 and v['atMinus1_5']['unique']==65536
            assert v['display']['sample']['50000']==v['display']['sample']['50001']==255
    print('PASS exhaustive 16 bit')

