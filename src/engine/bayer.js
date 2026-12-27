import {bayerKernel} from './bayer-kernel.js';

// The two devices share RAM on Meteor Lake, but not JS texture handles.
// Keep just two bounded staging stripes live. Once mapped, their 16-bit
// values are submitted directly to GL before unmap. No full RGB JS copy.
const MiB=1024**2;
const deadline=async (work,ms,reason)=>{
  let timer;
  try{return await Promise.race([work,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error(reason)),ms);
  })]);}finally{clearTimeout(timer);}
};
export function adapterName(adapter){
  const info=adapter?.info;
  return [info?.vendor,info?.architecture,info?.description].filter(Boolean).join(' ')||'WebGPU';
}
export function softwareAdapter(adapter){
  return !!(adapter?.isFallbackAdapter||adapter?.info?.isFallbackAdapter||
    /swiftshader|llvmpipe|software|basic render|\bwarp\b/i.test(adapterName(adapter)));
}

export class BayerCompute {
  constructor(){
    this.checked=new Set();
    this.reason='';
  }
  async open(adapter){
    if(this.reason)throw Error(this.reason);
    if(this.device)return;
    const modern=adapter||await deadline(navigator.gpu?.requestAdapter({powerPreference:'high-performance'}),4000,'Адаптер не ответил');
    if(!modern||(!adapter&&softwareAdapter(modern)))throw Error(modern?'Программный WebGPU':'WebGPU недоступен');
    this.name=adapterName(modern);
    const device=await deadline(modern.requestDevice({label:'AirFrames · DNG'}),5000,'WebGPU не ответил');
    this.device=device;
    device.lost.then(()=>{if(this.device===device)this.reason='Соединение с WebGPU потеряно';});
    device.addEventListener('uncapturederror',()=>{this.reason='Ошибка драйвера WebGPU';});
    const module=device.createShaderModule({code:bayerKernel,label:'AHD · 16 bit'});
    this.pipeline=await deadline(device.createComputePipelineAsync({
      layout:'auto',compute:{module,entryPoint:'main'}
    }),12000,'Время подготовки WebGPU истекло');
    if(this.reason)throw Error(this.reason);
  }
  release(){
    for(const b of this.scratch?.buffers||[])b.destroy();
    this.scratch=null;
  }
  // Workers run one task at a time. Only one full sensor and two strips can
  // be resident per worker, even across a long mixed-resolution batch.
  reserve(key,bytes,cap,d){
    if(this.scratch?.key===key&&this.scratch.bytes===bytes&&this.scratch.cap===cap)
      return this.scratch;
    this.release();
    const {device,pipeline}=this;
    const tab=d._lab_table();
    if(!tab)throw Error('Нет памяти для таблицы цвета');
    const buffers=[];
    const make=(size,usage)=>{
      const b=device.createBuffer({size,usage});
      buffers.push(b);return b;
    };
    const U=GPUBufferUsage;
    try{
      const table=make(3*65536*16,U.STORAGE|U.COPY_DST);
      device.queue.writeBuffer(table,0,d.HEAPU8,tab,table.size);
      const sensor=make(bytes,U.STORAGE|U.COPY_DST);
      const slots=Array.from({length:2},()=>{
        const area=make(32,U.UNIFORM|U.COPY_DST);
        const output=make(cap,U.STORAGE|U.COPY_SRC);
        const transfer=make(cap,U.MAP_READ|U.COPY_DST);
        const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
          entries:[area,sensor,table,output].map((buffer,binding)=>({binding,resource:{buffer}}))});
        return {area,output,transfer,group};
      });
      return this.scratch={key,bytes,cap,buffers,sensor,slots,size:buffers.reduce((n,b)=>n+b.size,0)};
    }catch(error){
      for(const b of buffers)b.destroy();
      throw error;
    }
  }
  stop(reason=''){
    this.release();
    this.reason=reason;
    this.device?.destroy();
    this.device=null;
    this.pipeline=null;
    this.checked.clear();
  }
  async reconstruct(d,pixels,info,consume,adapter){
    if(this.reason)throw Error(this.reason);
    const [w,h]=info, left=info[36],top=info[37],pattern=info[43],width=info[44],height=info[48];
    const bytes=width*height*2;
    if(!pattern||!width||!height||width%2||!w||!h||w+left>width||h+top>height||bytes>96*MiB)
      throw Error('Формат матрицы вне лимита WebGPU');
    const key=pattern+'/'+info.slice(13,22).join('/');
    const probe=!this.checked.has(key);
    await this.open(adapter);
    const {device,pipeline}=this;
    for(const type of ['internal','out-of-memory','validation'])device.pushErrorScope(type);
    let fault;
    try{
      // Prepare all WASM views AFTER calls that can grow the heap.
      const testW=Math.min(144,width),testH=Math.min(112,height);
      const tx=((width-testW)>>2)*2,ty=((height-testH)>>2)*2;
      const ref=probe?d._bayer_check(tx,ty,testW,testH):0;
      if(probe&&!ref)throw Error('Не удалось сверить цвета');
      const maxWidth=Math.max(w,testW);
      // Software devices are accepted only when explicitly supplied by a
      // parity test. Production rejects them before allocating a device.
      const rows=adapter&&softwareAdapter(adapter)?32:Math.max(128,Math.min(384,Math.floor(12*MiB/(8*maxWidth*16))*16));
      const cap=Math.max(maxWidth*rows,testW*testH)*8;
      const {sensor,slots}=this.reserve(key,bytes,cap,d);
      const submit=(slot,W,H,x,y,cols,lines)=>{
        const {area,output,group,transfer}=slot;
        const count=cols*lines*8;
        device.queue.writeBuffer(area,0,new Uint32Array([W,H,pattern,x,y,cols,lines,0]));
        const enc=device.createCommandEncoder();
        const pass=enc.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0,group);
        pass.dispatchWorkgroups(Math.ceil(cols/16),Math.ceil(lines/16));
        pass.end();
        enc.copyBufferToBuffer(output,0,transfer,0,count);
        device.queue.submit([enc.finish()]);
        // Keep the rejection observed even when a previous stripe fails.
        const ready=transfer.mapAsync(GPUMapMode.READ,0,count);
        ready.catch(()=>{});
        return async fn=>{
          await deadline(ready,8000,'Видеодрайвер не ответил');
          try{fn(new Uint16Array(transfer.getMappedRange(0,count)));}
          finally{transfer.unmap();}
        };
      };
      const input=new Uint16Array(d.HEAPU8.buffer,pixels,width*height);
      if(probe){
        const test=new Uint16Array(testW*testH);
        for(let y=0;y<testH;y++){
          const i=(ty+y)*width+tx;
          test.set(input.subarray(i,i+testW),y*testW);
        }
        device.queue.writeBuffer(sensor,0,test);
        const verify=submit(slots[0],testW,testH,0,0,testW,testH);
        await verify(data=>{
          for(let j=0;j<data.length;j++){
            if((j&3)!==3&&data[j]!==d.HEAPU16[ref/2+j])throw Error('Проверка 16-битного цвета не пройдена');
          }
        });
      }
      device.queue.writeBuffer(sensor,0,input);
      const queue=[];
      const send=(y,i)=>{
        const lines=Math.min(rows,h-y);
        queue.push({y,lines,read:submit(slots[i],width,height,left,top+y,w,lines),slot:i});
      };
      send(0,0);
      if(h>rows)send(rows,1);
      let next=2*rows;
      while(queue.length){
        const {y,lines,read,slot}=queue.shift();
        await read(data=>consume(data,y,lines));
        if(this.reason)throw Error(this.reason);
        if(next<h){send(next,slot);next+=rows;}
      }
    }catch(error){fault=error;}
    finally {
      const results=await deadline(Promise.all([device.popErrorScope(),device.popErrorScope(),device.popErrorScope()]),4000,'WebGPU не завершил проверку');
      if(results.some(Boolean))fault=Error('Ошибка обработки WebGPU');
    }
    if(fault||this.reason){this.release();throw fault||Error(this.reason);}
    this.checked.add(key);
    return {adapter:this.name,verified:probe,staging:this.scratch.size};
  }
}

// Only expose a texture after all stripes and error scopes are complete.
export async function uploadBayer(compute,gpu,d,pixels,info,frame,adapter){
  const {gl}=gpu;
  const t=gpu.texture(frame.w,frame.h,'uint');
  try{
    const stats=await compute.reconstruct(d,pixels,info,(rows,y,h)=>{
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D,t.tex);
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,y,t.w,h,gl.RGBA_INTEGER,gl.UNSIGNED_SHORT,rows);
      gpu.check();
    },adapter);
    return Object.assign(t,{encoding:1,matrix:frame.matrix,gain:frame.scale,orientation:frame.orientation,
      meta:frame.meta,gamma:1,bayer:stats});
  } catch(error){
    gpu.destroy(t);
    throw error;
  }
}
