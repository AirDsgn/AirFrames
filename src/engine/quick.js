import {lightOnly} from '../core/settings.js';
import {fullRect,transformUV} from './geometry.js';
import {coverageMap,samplingGrid} from './render.js';
import {transpose} from './math.js';

export async function quickDNG(engine,source,s,options,{w,h,crop,focus,size},progress){
  const {gpu}=engine;
  if(source.meta.format!=='DNG'||!source.meta.raw||source.encoding!==1||source.layerSize||
     !['uint','mono'].includes(source.format)||!['long','exact','limit'].includes(options.mode)||
     !['jpeg','webp'].includes(options.format)||options.sink||!gpu.canvas.convertToBlob||
     Math.max(w,h)>Math.min(gpu.maxSize,4096)||!lightOnly(s,source.meta))return null;
  const map=transformUV(source.meta,crop,fullRect(),source.orientation);
  const lattice=coverageMap(map,source,crop,size.w,size.h);
  const {grid,aligned}=samplingGrid(map,source,crop,size.w,size.h);
  // An off-centre 16:9 smart crop can start between sensor pixels. Retain
  // the renderer's bilinear interpolation before tone mapping in this case.
  if(lattice?(lattice.extent[0]!==size.w||lattice.extent[1]!==size.h):
      (crop.angle!==0||grid[0]!==1||grid[1]!==1))return null;
  const sx=size.w/w,sy=size.h/h;
  const factor=Math.min(sx,sy)>2?2:1;
  const W=Math.ceil(size.w/factor),H=Math.ceil(size.h/factor);
  const mono=source.format==='mono';
  // Cap the high-water mark on laptops. A neutral single-channel source
  // can keep one float per texel throughout the reduction pyramid.
  const scalar=mono&&Math.min(sx,sy)>1.01;
  if(Math.max(W,H)>gpu.maxSize||W*H>(scalar?25_000_000:10_000_000)||
     w*H>9_000_000||w*h>6_000_000)return null;
  const params={...engine.toneParams(size,{...s,crop},source.meta,fullRect()),
    extent:[size.w,size.h],...lattice,uvMap:map,aligned,oneChannel:mono,
    gain:source.gain,camera:transpose(source.matrix),sensor:source,reduce2:factor===2};
  let table,final;
  try{
    if(mono&&lattice)table=gpu.pass('lightTable',source,params,256,256);
    const program=lattice?(mono?'lightMono':'light'):'lightFractional';
    // A different sensor (e.g. colour after mono) can leave a large
    // pooled channel that the incoming float graph cannot reuse.
    if(!scalar)gpu.trim(0);
    const linear=gpu.pass(program,table||source,params,W,H,scalar?'red':'float');
    final=engine.resize(linear,w,h,sx/factor,sy/factor,0,0,false,0,0,!!options.sharp);
    const type='image/'+options.format;
    const canvas=engine.display(final,{screenSharp:!!options.sharp});
    if(gpu.gl.drawingBufferWidth!==w||gpu.gl.drawingBufferHeight!==h)return null;
    const encoding=performance.now();
    const blob=await canvas.convertToBlob({type,quality:options.quality??.88});
    if(blob.type!==type||!blob.size||gpu.gl.isContextLost())return null;
    progress?.(1);
    return {blob,w,h,focus,crop,encodeMs:performance.now()-encoding,renderPath:mono?'dng-light-mono':'dng-light-rgb'};
  }catch(error){
    // Memory pressure or missing WebGL canvas serialization: use the
    // bounded tiled path. Never replace RAW samples with an 8-bit preview.
    if(gpu.gl.isContextLost()||error.name==='AbortError'||/GLSL|параметра/.test(error.message))throw error;
    return null;
  }finally{
    gpu.release(table);gpu.release(final);gpu.trim(24*1024**2);
  }
}
