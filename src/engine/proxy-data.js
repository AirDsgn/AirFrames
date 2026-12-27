// Linear cache storage shared by OPFS and the single-file IndexedDB build.
// On a cache miss the renderer will always re-open the original.
export const proxyBound=640;
export const maxProxyBytes=proxyBound*proxyBound*16;

export function proxyBytes(spec){
  if(!spec||spec.version!==1)return 0;
  const {w,h,format}=spec;
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<1||Math.max(w,h)>proxyBound)return 0;
  const channels=format==='rgba32f'?4:format==='rgb32f'?3:format==='r32f'?1:0;
  return w*h*channels*4;
}

export function encodeProxy(texture,pixels){
  return texture.meta?.format==='DNG'?packDNG(pixels):{format:'rgba32f',bytes:pixels};
}
// Never round a scene value or assume that a camera label guarantees
// neutrality. Only omit channels if their *bits* can be recovered exactly.
const opaque=0x3f800000;
export function packDNG(pixels){
  const src=new Uint32Array(pixels.buffer,pixels.byteOffset,pixels.length);
  let mono=true;
  for(let i=0;i<src.length;i+=4){
    if(src[i+3]!==opaque)return {format:'rgba32f',bytes:pixels};
    if(mono&&(src[i]!==src[i+1]||src[i]!==src[i+2]))mono=false;
  }
  const bytes=new Uint32Array(src.length/4*(mono?1:3));
  for(let i=0,j=0;i<src.length;i+=4){
    bytes[j++]=src[i];
    if(!mono){bytes[j++]=src[i+1];bytes[j++]=src[i+2];}
  }
  return {format:mono?'r32f':'rgb32f',bytes};
}
export function unpackLinear(buffer,format,count){
  if(format==='rgba32f')return buffer.byteLength===count*16?new Float32Array(buffer):null;
  const mono=format==='r32f';
  if((!mono&&format!=='rgb32f')||buffer.byteLength!==count*(mono?4:12))return null;
  const src=new Uint32Array(buffer),rgba=new Uint32Array(count*4);
  for(let i=0,j=0;i<rgba.length;i+=4){
    const r=src[j++];
    rgba[i]=r;rgba[i+1]=mono?r:src[j++];rgba[i+2]=mono?r:src[j++];rgba[i+3]=opaque;
  }
  return new Float32Array(rgba.buffer);
}

export async function proxyFrame(file,meta){
  if(!file?.size||file.size!==proxyBytes(meta.proxy))return null;
  const {w,h,format}=meta.proxy;
  const pixels=unpackLinear(await file.arrayBuffer(),format,w*h);
  return pixels?{pixels,w,h,orientation:1,meta}:null;
}
