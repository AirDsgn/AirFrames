"""Compare exact sRGB expansion costs on one and the same WebGL2 adapter."""
import sys
from pathlib import Path
from session import browser,write_measurement

with browser('tests/lab.html') as (page,errors):
    file=Path(sys.argv[1])
    page.locator('input').set_input_files(str(file))
    result=page.evaluate("""async()=>{
      const {createRenderer}=await import('/src/engine/render.js');
      const {decode}=await import('/src/engine/decode.js');
      const {defaultCrop}=await import('/src/core/settings.js');
      const {fullRect}=await import('/src/engine/geometry.js');
      const renderer=await createRenderer(),gpu=renderer.gpu;
      const t0=performance.now();
      const frame=await decode(document.querySelector('input').files[0]);
      const t1=performance.now();
      const src=await gpu.upload(frame);await gpu.fence();
      const t2=performance.now();
      const ti=performance.now();
      const sample=await renderer.indexedProxy(src,640);const r=gpu.read(sample);
      const baseline=performance.now()-ti;
      const {w,h}=sample;
      const lut=Float32Array.from({length:256},(_,k)=>{
        const v=k/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
      });
      const texture=gpu.texture(256,1,'float',Float32Array.from({length:1024},(_,i)=>lut[i>>2]));
      const report={w:src.w,h:src.h,dest:[w,h],renderer:gpu.renderer,decode:t1-t0,upload:t2-t1,indexedMs:baseline,cases:[]};
      const operators={
        uniform4:'float get1(int i){return transfer[i>>2][i&3];}',
        uniform1:'float get1(int i){return single[i];}',
        texture:'float get1(int i){return texelFetch(response,ivec2(i,0),0).x;}',
        power:'float get1(int i){return float(i);}'
      };
      for(const [name,get1] of Object.entries(operators)){
        const expression=name==='power'?'return fromSRGB(c);':'ivec3 k=ivec3(c*255.+.5);return vec3(get1(k.x),get1(k.y),get1(k.z));';
        const source='uniform vec4 transfer[64];uniform float single[256];uniform sampler2D response;uniform ivec2 outputSize;'+get1+
          'vec3 toRGB(ivec2 q){vec3 c=texelFetch(src,q,0).rgb;'+expression+'}';
        const area='void main(){ivec2 px=ivec2(gl_FragCoord.xy);ivec2 size=textureSize(src,0);'+
          'ivec2 lo=px*size,hi=lo+size;ivec2 a=lo/outputSize,b=(hi+outputSize-1)/outputSize;'+
          'vec3 sum=vec3(0.);for(int j=a.y;j<b.y;++j){float dy=float(min((j+1)*outputSize.y,hi.y)-max(j*outputSize.y,lo.y));'+
          'vec3 row=vec3(0.);for(int i=a.x;i<b.x;++i){float dx=float(min((i+1)*outputSize.x,hi.x)-max(i*outputSize.x,lo.x));'+
          'row+=toRGB(ivec2(i,j))*dx;}sum+=dy*row;}frag=vec4(sum/(float(size.x)*float(size.y)),1.);}';
        const direct='void main(){frag=vec4(toRGB(ivec2(gl_FragCoord.xy)),1.);}';
        for(const mapping of ['direct','area']){
          const W=mapping==='direct'?Math.min(1800,src.w):w,H=mapping==='direct'?Math.min(1200,src.h):h;
          gpu.files[name+mapping]=source+(mapping==='direct'?direct:area);
          gpu.preparePrograms([name+mapping]);
          const shader=gpu.programs[name+mapping];
          const slot=shader.setters.find(s=>s.key==='single');
          if(slot){
            const gl=gpu.gl;
            slot.fn=v=>gl.uniform1fv(gl.getUniformLocation(shader.program,'single[0]'),v);
          }
          let times=[],max=0,mean=0;
          for(let i=0;i<3;i++){
            const start=performance.now();
            const a=gpu.pass(name+mapping,src,{response:texture,transfer:lut,single:lut,outputSize:[W,H]},W,H);
            await gpu.fence();times.push(performance.now()-start);
            if(i===0){
              const data=gpu.read(a);
              if(mapping==='area'){
                for(let j=0;j<data.length;j++){
                  const d=Math.abs(data[j]-r[j]);max=Math.max(max,d);mean+=d;
                }
              }else{
                const raw=gpu.read(src,0,0,W,H);
                for(let j=0;j<data.length;j++){
                  const d=Math.abs(data[j]-lut[raw[j]]);max=Math.max(max,d);mean+=d;
                }
              }
              mean/=3*W*H;
            }
            gpu.release(a);
          }
          report.cases.push({name,mapping,times,max,mean});
          console.log(name,mapping,times);
        }
      }
      gpu.destroy(src);gpu.destroy(sample);gpu.destroy(texture);gpu.trim();
      return report;
    }""")
    print('decode/upload/previous index',result['decode'],result['upload'],result['indexedMs'])
    for case in result['cases']:
        print(case['name'],case['mapping'],[round(n) for n in case['times']],case['max'],case['mean'])
    result['errors']=errors
    write_measurement('transfer-bench',result)
    assert not errors
    assert all(r['max']<1e-6 for r in result['cases'] if r['mapping']=='direct')
