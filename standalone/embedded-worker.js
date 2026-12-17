// Classic workers load without a module graph, a file-origin exception or an HTTP fetch.
let assets,port,next=0;
const pending=new Map();
export function attachBundle(payload) {
  assets=payload.modules;
  port=payload.port;
  port.onmessage=({data:{id,result,error,name}})=>{
    const task=pending.get(id);
    if(!task)return;
    pending.delete(id);
    if(error)task.reject(new DOMException(error,name));
    else task.resolve(result);
  };
}
export async function unpack(key) {
  const source=assets[key];
  if(!source)throw new Error('Нет данных для «'+key+'». Скачайте AirFrames.html заново.');
  const stream=source.stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}
export function asset(space,key,blob) {
  return new Promise((resolve,reject)=>{
    const id=++next;
    pending.set(id,{resolve,reject});
    try {port.postMessage({id,space,key,blob});}
    catch(error){pending.delete(id);reject(error);}
  });
}
