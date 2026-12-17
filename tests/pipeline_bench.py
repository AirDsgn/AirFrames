"""Graph cost with one real GPU read barrier per draw. Not for end-to-end numbers."""
import sys,os,json,hashlib
from browser import browser
from pathlib import Path
out=Path('measurements')
out.mkdir(exist_ok=True)
paths=sorted(Path(sys.argv[1]).glob("*.jpg"))[:4]
if len(sys.argv)>3:paths.extend(map(Path,sys.argv[3:]))
with browser('tests/lab.html') as (page,errors):
    page.locator('input').set_input_files(paths)
    engine=page.evaluate("""async()=>{
       const {decode}=await import('/src/engine/decode.js');
       const {createRenderer}=await import('/src/engine/render.js');
       const {renderExport}=await import('/src/engine/export.js');
       const {defaults}=await import('/src/core/settings.js');
       const engine=await createRenderer(),gpu=engine.gpu;
       const files=Array.from(document.querySelector('input').files),draw=gpu.draw.bind(gpu);
       let record=null;
       gpu.draw=(key,out,...args)=>{
          if(!record||!out)return draw(key,out,...args);
          const at=performance.now(), ret=draw(key,out,...args);
          gpu.read(out,0,0,1,1);
          const costs=record.draw[key]??={ms:0,n:0,mp:0};
          costs.ms+=performance.now()-at;
          costs.n++;costs.mp+=out.w*out.h/1e6;
          return ret;
       };
       const hex=u8=>Array.from(u8,n=>n.toString(16).padStart(2,'0')).join('');
       window.benchmark=async(i,trace=true,style=0)=>{
          const file=files[i];
          const t0=performance.now(),frame=await decode(file),t1=performance.now();
          const src=await gpu.upload(frame);await gpu.fence();
          const t2=performance.now();
          const result={file:file.name,w:src.w,h:src.h,megapixels:src.w*src.h/1e6,
            decode:t1-t0,upload:t2-t1,style,draw:{}};
          record=trace?result:null;
          const state={...defaults(src.meta),Exposure2012:.36,Contrast2012:7,Saturation:-9,Vibrance:8};
          if(style===1)Object.assign(state,{Sharpness:35,Texture:15,Clarity2012:16,GrainAmount:12,GrainFrequency:20});
          if(style===2)Object.assign(state,{crop:{...state.crop,x:.02,y:.02,w:.96,h:.96,angle:4.1}});
          const data=await renderExport(engine,src,state,{mode:'long',format:'jpeg',quality:.88,sharp:true});
          const t3=performance.now();
          record=null;
          gpu.destroy(src);
          result.export=t3-t2;result.bytes=data.size;
          result.hash=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',await data.blob.arrayBuffer())));
          return result;
       };
       return gpu.stats()
    }""")
    data={'gpu':engine,'inputs':[]}
    print('engine',engine,flush=True)
    tests=[(0,False,0)]+[(i,True,0) for i in range(len(paths))]+[(0,True,1),(2,True,2)]
    tests.extend([(i,False,0) for i in range(4)])
    for i,trace,style in tests:
        row=page.evaluate('(a)=>benchmark(...a)',[i,trace,style])
        data['inputs'].append(row)
        print(row['file'],style,round(row['decode']),round(row['upload']),round(row['export']),
              *[k+':'+str(round(el['ms'])) for k,el in row['draw'].items()],row['hash'][:10],flush=True)
    data['errors']=errors
    assert not errors
    (out/(sys.argv[2]+'.json')).write_text(json.dumps(data,indent=2)+'\n')
    print('PASS')

