// Data in inert script blocks is parsed as text, never executed. Only a compressed
// copy of each WASM payload stays live. Blobs are shared with the worker pool.
const objects=new Map();
let modules,workerURL,rendererCode,catalog;
let localFactory,loadingFactory;
function take(key,type) {
  const el=document.getElementById('packed-'+key);
  if(!el)throw new Error('В файле нет компонента «'+key+'». Скачайте AirFrames.html заново.');
  const base64=el.textContent;
  let data;
  if(Uint8Array.fromBase64)data=Uint8Array.fromBase64(base64);
  else{
    const raw=atob(base64);
    data=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)data[i]=raw.charCodeAt(i);
  }
  if(data.length!==Number(el.dataset.size))throw new Error('Файл AirFrames.html загружен не полностью.');
  el.remove();
  return new Blob([data],{type});
}
export function art(key) {
  if(!objects.has(key))objects.set(key,URL.createObjectURL(take(key,'image/png')));
  return objects.get(key);
}
export async function prepareBundle(db) {
  if(typeof DecompressionStream!=='function'||!globalThis.Worker||!globalThis.OffscreenCanvas)
    throw new Error('Откройте этот файл в актуальной версии Chrome или Edge. Для проявки нужен WebGL 2 с аппаратным ускорением.');
  catalog=db;
  modules={};
  for(const key of ['libraw','ort','airframes-s','airframes-d','profile'])
    modules[key]=take(key,'application/gzip');
  const source=take('worker','application/gzip');
  const bytes=await new Response(source.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  rendererCode=new Blob([bytes],{type:'text/javascript'});
  workerURL=URL.createObjectURL(rendererCode);
}
// Some WebKit builds expose WebGL2 on an OffscreenCanvas on the document
// thread only. Execute the very same hashed engine over a local message port.
// There is no path through an 8-bit preview if both contexts are unavailable.
export function enableWindowGPU(){
  return loadingFactory??=(async()=>{
    const gl=new OffscreenCanvas(1,1).getContext('webgl2');
    if(!gl||!gl.getExtension('EXT_color_buffer_float'))return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    const node=document.createElement('script');
    node.textContent=await rendererCode.text();
    document.head.append(node);
    localFactory=node.instantiateAirFrames;
    node.remove();
    return typeof localFactory==='function';
  })().catch(()=>false);
}
function windowTransport(){
  const {port1,port2}=new MessageChannel();
  localFactory(port2);
  port1.terminate=()=>{
    port1.close();
    port2.stopEngine?.();
    port2.close();
  };
  return port1;
}
// File-origin Blob workers are opaque in several engines. Keep the sole IndexedDB
// connection in the document and exchange immutable Blobs with a private port.
export function spawnWorker(name) {
  const local=!!localFactory&&!name.startsWith('Миниатюры ');
  const worker=local?windowTransport():new Worker(workerURL,{name});
  const {port1:port,port2}=new MessageChannel();
  port.onmessage=async({data:{id,space,key,blob}})=>{
    try{
      let result;
      if(!['originals','linear','models'].includes(space)||typeof key!=='string')
        throw new TypeError('Недопустимый ключ каталога');
      if(blob!==undefined){
        if(space!=='linear'||!(blob instanceof Blob))throw new TypeError('Недопустимый формат превью');
        await catalog.store(key,blob,space);
      }else result=await catalog.binary(space,key);
      port.postMessage({id,result});
    }catch(error){
      port.postMessage({id,name:error.name,error:error.message||String(error)});
    }
  };
  worker.postMessage({kind:'bundle',payload:{modules,port:port2}},[port2]);
  return {worker,port,local,task:null};
}

export function notices() {
  if(!objects.has('notices'))objects.set('notices',URL.createObjectURL(take('notices','application/zip')));
  return objects.get('notices');
}
