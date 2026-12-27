// Persistent, ungraded scene-linear previews. A JPEG or WebP card is only a display surface.
// The descriptor is committed with its photo after the OPFS write is complete.
import {encodeProxy,proxyBytes,proxyFrame} from './proxy-data.js';
export {proxyBound} from './proxy-data.js';
let folder;
async function directory(){
  folder??=await (await navigator.storage.getDirectory()).getDirectoryHandle('linear',{create:true});
  return folder;
}
export async function writeProxy(id,gpu,texture,pixels=gpu.read(texture)){
  if(!id)return null;
  const {w,h}=texture;
  const {format,bytes}=encodeProxy(texture,pixels);
  let dir,writer;
  try{
    dir=await directory();
    const file=await dir.getFileHandle(id,{create:true});
    writer=await file.createWritable();
    await writer.write(bytes);
    await writer.close();
    return {w,h,format,version:1};
  }catch(error){
    if(writer)await writer.abort().catch(()=>{});
    if(dir)await dir.removeEntry(id).catch(()=>{});
    // A cache miss reopens the original in the same high-depth decoder.
    if(error.name==='QuotaExceededError'||error.name==='NoModificationAllowedError')return null;
    throw error;
  }
}
export async function readProxyPixels(data){
  if(!proxyBytes(data.meta?.proxy))return null;
  let file;
  try{
    file=await (await (await directory()).getFileHandle(data.id)).getFile();
  }catch(e){if(e.name==='NotFoundError')return null;throw e;}
  return proxyFrame(file,data.meta);
}
export async function readProxy(data,gpu){
  const frame=await readProxyPixels(data);
  return frame?gpu.upload(frame):null;
}

