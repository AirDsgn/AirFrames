// Tensor handling and overlap-add stay in the worker. All image buffers are scene-linear.
import {clamp} from '../core/settings.js';
let runtime;
async function ortModule() {
  if(!runtime) runtime=import('../../wasm/ort/ort.min.mjs').then(ort=>{
    ort.env.wasm.wasmPaths=new URL('../../wasm/ort/',import.meta.url).href;
    ort.env.wasm.numThreads=crossOriginIsolated?Math.max(1,Math.min(4,(navigator.hardwareConcurrency||4)-1)):1;
    ort.env.logLevel='error';
    return ort;
  });
  return runtime;
}
export const bundledModels=[
  {id:'airframes-s',name:'AirFrames S · RGB'},
  {id:'airframes-d',name:'AirFrames D · RAW'}
];
async function weights(id) {
  const builtin=bundledModels.find(m=>m.id===id);
  if(builtin) {
    const res=await fetch(new URL('../../wasm/'+id+'.onnx',import.meta.url));
    if(!res.ok) throw new Error('Не найдены веса '+builtin.name);
    return new Uint8Array(await res.arrayBuffer());
  }
  const root=await navigator.storage.getDirectory();
  const dir=await root.getDirectoryHandle('models');
  const handle=await dir.getFileHandle(id);
  return new Uint8Array(await (await handle.getFile()).arrayBuffer());
}
function tensorLayout(info,layout,like=null) {
  const d=info?.shape||info?.dimensions||info?.dims;
  if(info?.type!=='float32'||!d||d.length!==4||Number(d[0])>1) return null;
  const valid=[1,3,4];
  let order=layout;
  if(!order||order==='auto')
    order=valid.includes(d[1])?'NCHW':valid.includes(d[3])?'NHWC':like?.order;
  if(!order) return null;
  const [,channel,h,w]=order==='NCHW'?d:[d[0],d[3],d[1],d[2]];
  const c=typeof channel==='number'&&channel>0?channel:like&&(like.c===1?1:3);
  if(!valid.includes(c)) return null;
  return {order,c,w:typeof w==='number'&&w>0?w:0,h:typeof h==='number'&&h>0?h:0,name:info.name,shape:d};
}
function noiseShape(info,input,H,W){
  const d=info.shape||info.dimensions||info.dims;
  if(!d||d.length>4||info.type!=='float32')
    throw new Error('Уровень шума должен быть скаляром или одноканальной картой float32');
  const channelsLast=d.length===4?(d[3]===1&&d[1]!==1||d[1]!==1&&input.order==='NHWC'):
    d.length===3&&(d[2]===1&&d[0]!==1||d[0]!==1&&input.order==='NHWC');
  const map=d.length===4?(channelsLast?[1,H,W,1]:[1,1,H,W]):
    d.length===3?(channelsLast?[H,W,1]:[1,H,W]):d.length===2?[H,W]:d.length===1?[1]:[];
  const tensor=Array(d.length).fill(1);
  const fixed=n=>Number.isInteger(n)&&n>0;
  // [N,1] and [N] are per-image noise strengths. Spatial dimensions
  // can be symbolic, including a mix of fixed and dynamic sides.
  const scalar=d.length<=1||d.every(n=>n===1)||(d.length===2&&d[1]===1);
  const shape=d.map((n,i)=>fixed(n)?n:scalar?1:map[i]);
  if(shape.join()!==tensor.join()&&shape.join()!==map.join())
    throw new Error('Размер карты шума должен совпадать с размером тайла');
  return shape;
}
export function inspectSession(session,options={}) {
  const inputs=session.inputMetadata,outputs=session.outputMetadata;
  const images=inputs.map(i=>tensorLayout(i,options.layout)).filter(Boolean);
  const input=images.find(i=>i.c>=3)||images.find(i=>!/sigma|noise_level|std/i.test(i.name))||images[0];
  if(!input) throw new Error('Нужен вход float32 [1,C,H,W] или [1,H,W,C], где C равно 1, 3 или 4');
  const output=outputs.map(i=>tensorLayout(i,'auto',input)).find(i=>i&&i.c===(input.c===1?1:3));
  if(!output) throw new Error('Выход модели должен быть изображением float32 с исходным числом каналов');
  const extra=inputs.filter(i=>i.name!==input.name);
  if(extra.length>1||extra.some(i=>i.type!=='float32'||!/noise|level|sigma|std/i.test(i.name)))
    throw new Error('Дополнительный вход модели должен задавать уровень шума sigma');
  const W=input.w||options.tile||256,H=input.h||options.tile||256;
  if(!Number.isInteger(W)||!Number.isInteger(H)||W<24||H<24||W>2048||H>2048) throw new Error('Ожидаются тайлы от 24 до 2048 пикселей');
  if((output.w&&output.w!==W)||(output.h&&output.h!==H)) throw new Error('Модель изменяет размер изображения');
  const sigmaShape=extra.length?noiseShape(extra[0],input,H,W):undefined;
  return {input,output,extra:extra[0],sigmaShape,W,H};
}
export function tilePlan(length,size,margin,origin=0,guard=0) {
  const pad=clamp(Math.round(margin),4,Math.floor(size*.36)),step=size-2*pad;
  // Preserve the exact same window phase in consecutive export strips.
  const offset=((Math.round(origin)%step)+step)%step;
  const count=Math.ceil((length+offset)/step);
  const trim=Math.max(Math.floor(pad*.45),Math.min(pad-1,guard)),den=2*(pad-trim);
  const weight=new Float32Array(size);
  for(let i=0;i<size;i++) {
    const dist=Math.min(i+.5,size-.5-i);
    weight[i]=.5-.5*Math.cos(Math.PI*clamp((dist-trim)/den,0,1));
  }
  return {starts:Array.from({length:count},(_,i)=>i*step-pad-offset),weight,pad,step};
}
function reflect(i,n) {
  if(n===1) return 0;
  const len=2*n-2;
  i=((i%len)+len)%len;
  return Math.min(i,len-i);
}
function srgb(x) {return x>.0031308?1.055*Math.pow(x,1/2.4)-.055:12.92*x;}
function linear(x){return x>.04045?Math.pow((x+.055)/1.055,2.4):x/12.92;}
function dims(order,c,h,w){return order==='NCHW'?[1,c,h,w]:[1,h,w,c];}
function offsets(layout,w,h){return layout.order==='NCHW'?[1,w*h]:[layout.c,1];}

export async function tiledInference(ort,session,pixels,w,h,options={},progress=null) {
  const {input,output,extra,sigmaShape,W,H}=inspectSession(session,options);
  const guard=options.model==='airframes-d'?11:options.model==='airframes-s'?5:0;
  const planX=tilePlan(w,W,options.overlap||48,options.origin?.[0],guard);
  const planY=tilePlan(h,H,options.overlap||48,options.origin?.[1],guard);
  const encoded=options.domain?.startsWith('srgb'), scale=options.domain?.endsWith('255')?255:1;
  const sigma=clamp(Number(options.sigma??25),0,255)/255*scale;
  const noiseData=extra?new Float32Array(sigmaShape.reduce((a,b)=>a*b,1)).fill(sigma):null;
  const residual=options.output==='noise';
  const target=new Float32Array(w*h*4);
  const [di,dc]=offsets(input,W,H),[oi,oc]=offsets(output,W,H);
  const total=planX.starts.length*planY.starts.length;
  const buf=new Float32Array(W*H*input.c);
  let done=0;
  for(const top of planY.starts) for(const left of planX.starts) {
    for(let y=0;y<H;y++) {
      const row=reflect(top+y,h)*w;
      for(let x=0;x<W;x++) {
        const k=(row+reflect(left+x,w))*4,j=(y*W+x)*di;
        if(input.c===1) {
          const l=pixels[k]*.2126+pixels[k+1]*.7152+pixels[k+2]*.0722;
          buf[j]=(encoded?srgb(l):l)*scale;
        } else {
          for(let c=0;c<3;c++) buf[j+dc*c]=(encoded?srgb(pixels[k+c]):pixels[k+c])*scale;
          if(input.c===4) buf[j+dc*3]=sigma;
        }
      }
    }
    const feeds={[input.name]:new ort.Tensor('float32',buf,dims(input.order,input.c,H,W))};
    let result;
    try {
      if(extra) feeds[extra.name]=new ort.Tensor('float32',noiseData,sigmaShape);
      result=(await session.run(feeds,[output.name]))[output.name];
      const out=result.data;
      if(result.dims.join()!==dims(output.order,output.c,H,W).join()) throw new Error('Модель вернула несовместимый размер тайла');
      for(let y=Math.max(0,-top); y<Math.min(H,h-top);y++) {
        const row=(top+y)*w;
        for(let x=Math.max(0,-left); x<Math.min(W,w-left);x++) {
          const weight=planX.weight[x]*planY.weight[y];
          if(weight===0) continue;
          const k=(row+left+x)*4,j=(y*W+x)*oi,base=(y*W+x)*di;
          const yy=input.c===1?pixels[k]*.2126+pixels[k+1]*.7152+pixels[k+2]*.0722:0;
          for(let c=0;c<3;c++) {
            const channel=output.c===1?0:c;
            let value=out[j+oc*channel];
            if(residual) value=buf[base+dc*channel]-value;
            value/=scale;
            if(encoded) value=linear(value);
            if(input.c===1) value+=pixels[k+c]-yy;
            target[k+c]+=value*weight;
          }
          target[k+3]+=weight;
        }
      }
    } finally {
      result?.dispose();
      for(const feed of Object.values(feeds)) feed.dispose();
    }
    progress?.(++done,total);
  }
  for(let i=0;i<target.length;i+=4) {
    const norm=target[i+3];
    if(!(norm>0&&Number.isFinite(target[i]+target[i+1]+target[i+2]))) throw new Error('Недопустимые значения на выходе модели');
    target[i]/=norm;target[i+1]/=norm;target[i+2]/=norm;target[i+3]=1;
  }
  return target;
}

export class NeuralEngine {
  async open(options,localFile=null) {
    const ort=await ortModule();
    if(!localFile&&this.session&&this.model===options.model&&this.preference===options.provider) {
      this.schema=inspectSession(this.session,options);
      return this.session;
    }
    await this.dispose();
    this.providerError=null;
    const data=localFile?new Uint8Array(await localFile.arrayBuffer()):await weights(options.model);
    let webgpu=false;
    if(options.provider!=='wasm'&&navigator.gpu) {
      try {
        const adapter=await navigator.gpu.requestAdapter();
        const info=adapter?.info;
        const software=info?.isFallbackAdapter||adapter?.isFallbackAdapter||/swiftshader|llvmpipe|software/i.test([info?.architecture,info?.description,info?.device].join(' '));
        webgpu=!!adapter&&(options.provider==='webgpu'||!software);
      } catch {webgpu=false;}
    }
    const create=provider=>ort.InferenceSession.create(data,{
      executionProviders:[provider],graphOptimizationLevel:'all',logSeverityLevel:3,
      enableCpuMemArena:true,enableMemPattern:true
    });
    if(webgpu) {
      try { this.session=await create('webgpu');this.provider='webgpu'; }
      catch(error){this.providerError=error.message;}
    }
    if(!this.session){this.session=await create('wasm');this.provider='wasm';}
    this.ort=ort;
    this.model=options.model;
    this.preference=options.provider;
    try {this.schema=inspectSession(this.session,options);}
    catch(error) {await this.dispose();throw error;}
    return this.session;
  }
  async run(pixels,w,h,options,progress) {
    await this.open(options);
    try {
      return await tiledInference(this.ort,this.session,pixels,w,h,options,progress);
    } catch(error) {
      if(error.name==='AbortError'||this.provider!=='webgpu') throw error;
      await this.open({...options,provider:'wasm'});
      this.providerError=error.message;this.preference=options.provider;
      return await tiledInference(this.ort,this.session,pixels,w,h,options,progress);
    }
  }
  async infer(gpu,t,options,cacheKey='',progress=null) {
    const revision=cacheKey+JSON.stringify(options);
    if(cacheKey&&this.cached?.revision===revision&&this.cached.texture.tex) return this.cached.texture;
    if(cacheKey)this.clearCache();
    const data=await this.run(gpu.read(t),t.w,t.h,options,progress);
    const texture=gpu.texture(t.w,t.h,'float',data);
    if(cacheKey) this.cached={revision,gpu,texture};
    return texture;
  }
  clearCache() {
    this.cached?.gpu.destroy(this.cached.texture);
    this.cached=null;
  }
  async dispose() {
    this.clearCache();
    if(this.session) await this.session.release();
    this.session=null;
    this.schema=null;
    this.provider=null;
    this.model=null;this.preference=null;
  }
}
