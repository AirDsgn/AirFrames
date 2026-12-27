import {asset} from '../workers/embedded-worker.js';
// The catalog stores ungraded, scene-linear RGBA32F previews. A missing preview
// always falls through to the high-precision original in develop.prepare().
export const proxyBound=640;
export async function writeProxy(id,gpu,texture,pixels=gpu.read(texture)){
  if(!id)return null;
  const {w,h}=texture;
  try {
    await asset('linear',id,new Blob([pixels]));
    return {w,h,format:'rgba32f',version:1};
  } catch(error) {
    if(error.name==='QuotaExceededError'||error.name==='NoModificationAllowedError')return null;
    throw error;
  }
}
export async function readProxyPixels(data){
  const spec=data.meta?.proxy;
  if(!spec||spec.version!==1||spec.format!=='rgba32f')return null;
  const {w,h}=spec;
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<1||Math.max(w,h)>proxyBound)return null;
  let file;
  try{file=await asset('linear',data.id);}
  catch(e){if(e.name==='NotFoundError')return null;throw e;}
  if(file.size!==w*h*16)return null;
  const pixels=new Float32Array(await file.arrayBuffer());
  return {pixels,w,h,orientation:1,meta:data.meta};
}
export async function readProxy(data,gpu){
  const frame=await readProxyPixels(data);
  return frame?gpu.upload(frame):null;
}
