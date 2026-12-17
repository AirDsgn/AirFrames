"""Check the WebAssembly decoder in Chromium against a separate native build."""
import sys,subprocess
from camera_inputs import samples,file_hash
from session import *
import numpy as np
from native_camera import build

exe=build()
root=Path(sys.argv[1]).resolve()
paths=[root/v['filename'] for v in samples]+[Path(n).resolve() for n in sys.argv[2:]]
for path,v in zip(paths,samples):
    if file_hash(path)!=v['sha256']:raise ValueError(str(path))
checks=[]
with browser('tests/lab.html') as (p,errors):
    p.evaluate("""async()=>{
      window.d=await import('/src/engine/decode.js');
      window.engine=await(await import('/src/engine/render.js')).createRenderer();
      window.defaults=(await import('/src/core/settings.js')).defaults;
    }""")
    for f in paths:
        print('Reading',f.name,flush=True)
        p.locator('input').set_input_files(str(f))
        stats=p.evaluate("""async()=>{
          const file=document.querySelector('input').files[0];
          const start=performance.now();
          const preview=await d.embeddedPreview(file);
          let decoded;
          try {decoded=await d.decode(file);}
          catch(err){return {error:err.message,name:file.name}}
          const ms=performance.now()-start;
          const {pixels,w,h,meta}=decoded;
          const samples=[];
          let levels=new Uint8Array(65536),distinct=0,nonzero=0;
          for(let i=0;i<pixels.length;i+=124){
            const n=pixels[i+1];
            if(n%257)nonzero++;
            if(!levels[n]) {distinct++;levels[n]=1;}
          }
          for(let i=0;i<768;i++){
            const x=16+((i*1691+19)%(w-32)),y=16+((i*2293+63)%(h-32));
            const k=(y*w+x)*4;
            samples.push([x,y,...pixels.slice(k,k+3)]);
          }
          const source=await engine.gpu.upload(decoded);
          const t=engine.makeProxy(source,480);
          const {target}=await engine.develop(t,defaults(meta),{w:t.w,h:t.h});
          const histogram=engine.histogram(target);
          const pixels32=engine.gpu.read(t);
          let lo=1,peak=0,pass=0;
          for(let k=0;k<pixels32.length;k+=4){
            const v=pixels32[k]+pixels32[k+1]+pixels32[k+2];
            if(!Number.isFinite(v))throw new Error('Non-finite camera values');
            peak=Math.max(peak,pixels32[k],pixels32[k+1],pixels32[k+2]);lo=Math.min(lo,pixels32[k],pixels32[k+1],pixels32[k+2]);
            if(v>0)pass++;
          }
          const bins=histogram.slice(768).filter(v=>v>0).length;
          engine.gpu.destroy(source);engine.gpu.release(t);engine.gpu.release(target);engine.gpu.trim();
          return {name:file.name,w,h,meta,distinct,nonzero,ms,bytes:preview?.size||0,bytesPerElement:pixels.BYTES_PER_ELEMENT,samples,peak,lo,pass,bins};
        }""")
        checks.append(stats)
        if 'error' in stats:
            print('Decoder error',stats['error'],flush=True)
            continue
        meta=stats['meta']
        stats['sha256']=file_hash(f)
        comp=np.array(stats.pop('samples'),dtype=np.int64)
        probe=subprocess.check_output([str(exe),str(f)])
        w,h,cw,ch,x,y,white=map(int,np.frombuffer(probe,np.uint32,count=7))
        expected=(cw,ch)
        a=np.frombuffer(probe,np.uint16,offset=28).reshape((768,3)).astype(np.int64)
        diff=np.abs(a-comp[:,2:])
        native={'active':[w,h],'inset':[x,y],'size':expected,'white':white,
            'LSBmean':float(diff.mean()),'LSBmedian':float(np.median(diff)),'LSBp99':float(np.percentile(diff,99)),
            'LSBmax':int(diff.max()),'identicalChannels':int((diff==0).sum()),'tested':int(a.size)}
        stats['native']=native
        print(meta['make'],meta['model'],meta['bits'],'bit',stats['w'],stats['h'],stats['distinct'],'levels, bins',stats['bins'],'inset',meta['activeInset'],'reference',native,flush=True)
    result={'files':checks,'nativeLibRaw':'GCC · 81b02b2d1a20fccdf6cc957fe4a689671be37554',
         'gpu':p.evaluate('engine.gpu.stats()'),'errors':errors}
    write_measurement('cameras',result)
    assert not errors,errors
    assert all('error' not in b for b in checks)
    for s in checks:
        assert s['meta']['linearBits']==16 and s['meta']['raw'] and s['bytesPerElement']==2,s
        assert s['distinct']>256 and s['nonzero']>256 and s['bins']>20 and s['peak']>.02,s
        r=s['native']
        assert (s['w'],s['h'])==r['size'] and s['meta']['activeInset']==r['inset'],s
        assert r['LSBmean']<8 and r['LSBmedian']<3,s
    print('PASS',len(checks),'files',flush=True)

