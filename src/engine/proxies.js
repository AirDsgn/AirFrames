// Persistent, ungraded scene-linear previews. A WebP card is only a display surface.
// The descriptor is committed with its photo after the OPFS write is complete.
export const proxyBound=640;
let folder;
async function directory(){
  folder??=await (await navigator.storage.getDirectory()).getDirectoryHandle('linear',{create:true});
  return folder;
}
export async function writeProxy(id,gpu,texture,pixels=gpu.read(texture)){
  if(!id)return null;
  const {w,h}=texture;
  let dir,writer;
  try{
    dir=await directory();
    const file=await dir.getFileHandle(id,{create:true});
    writer=await file.createWritable();
    await writer.write(pixels);
    await writer.close();
    return {w,h,format:'rgba32f',version:1};
  }catch(error){
    if(writer)await writer.abort().catch(()=>{});
    if(dir)await dir.removeEntry(id).catch(()=>{});
    // A cache miss reopens the original in the same high-depth decoder.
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
  try{
    file=await (await (await directory()).getFileHandle(data.id)).getFile();
  }catch(e){if(e.name==='NotFoundError')return null;throw e;}
  if(file.size!==w*h*16)return null;
  const pixels=new Float32Array(await file.arrayBuffer());
  return {pixels,w,h,orientation:1,meta:data.meta};
}
export async function readProxy(data,gpu){
  const frame=await readProxyPixels(data);
  return frame?gpu.upload(frame):null;
}

