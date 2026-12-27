import {asset} from '../workers/embedded-worker.js';
// The catalog stores ungraded, scene-linear float previews. A missing preview
// always falls through to the high-precision original in develop.prepare().
import {encodeProxy,proxyBytes,proxyFrame} from './proxy-data.js';
export {proxyBound} from './proxy-data.js';
export async function writeProxy(id,gpu,texture,pixels=gpu.read(texture)){
  if(!id)return null;
  const {w,h}=texture;
  const {format,bytes}=encodeProxy(texture,pixels);
  try {
    await asset('linear',id,new Blob([bytes]));
    return {w,h,format,version:1};
  } catch(error) {
    if(error.name==='QuotaExceededError'||error.name==='NoModificationAllowedError')return null;
    throw error;
  }
}
export async function readProxyPixels(data){
  if(!proxyBytes(data.meta?.proxy))return null;
  let file;
  try{file=await asset('linear',data.id);}
  catch(e){if(e.name==='NotFoundError')return null;throw e;}
  return proxyFrame(file,data.meta);
}
export async function readProxy(data,gpu){
  const frame=await readProxyPixels(data);
  return frame?gpu.upload(frame):null;
}
