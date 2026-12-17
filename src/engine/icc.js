// Read only metadata segments. JPEG APP2 may contain up to 255 fragments
// in arbitrary order. VP8X WebP carries one RIFF ICCP chunk.
const signature=(b,start,s)=>{
  for(let i=0;i<s.length;i++)if(b[start+i]!==s.charCodeAt(i))return false;
  return true;
};
export async function embeddedProfile(file,first,jpeg) {
  const cap=Math.min(file.size,32*1024**2);
  let buf=first;
  const fill=async end=>{
    if(end>cap)return false;
    if(buf.length<end)buf=new Uint8Array(await file.slice(0,Math.min(cap,Math.max(end,buf.length*2))).arrayBuffer());
    return end<=buf.length;
  };
  if(!jpeg) {
    if(!signature(buf,12,'VP8X')||!(buf[20]&32))return null;
    let at=12;
    while(await fill(at+8)){
      const n=new DataView(buf.buffer).getUint32(at+4,true);
      if(signature(buf,at,'ICCP'))return n&&await fill(at+8+n)?buf.slice(at+8,at+8+n):null;
      if(signature(buf,at,'VP8 ')||signature(buf,at,'VP8L'))return null;
      at+=8+n+(n&1);
    }
    return null;
  }
  let at=2,count=0,length=0,found=0;
  const parts=[];
  while(await fill(at+4)){
    if(buf[at++]!==255)return null;
    while(buf[at]===255)if(++at>=buf.length&&!(await fill(at+3)))return null;
    const marker=buf[at++];
    if(marker===0xda||marker===0xd9)return null;
    if(marker===1||(marker>=0xd0&&marker<=0xd8))continue;
    if(at+2>buf.length&&!(await fill(at+2)))return null;
    const size=buf[at]*256+buf[at+1];
    if(size<2)return null;
    if(marker===0xe2&&size>16&&await fill(at+size)&&signature(buf,at+2,'ICC_PROFILE\0')){
      const idx=buf[at+14]-1,n=buf[at+15];
      if(idx<0||idx>=n||parts[idx]||(count&&count!==n))return null;
      count=n;
      parts[idx]=buf.subarray(at+16,at+size);
      length+=parts[idx].length;
      if(++found===count){
        const bytes=new Uint8Array(length);
        let offset=0;
        for(const part of parts){bytes.set(part,offset);offset+=part.length;}
        return bytes;
      }
    }
    at+=size;
  }
  return null;
}

export function readResponse(decoder,steps) {
  const p=decoder._color_response()/4;
  const m=decoder._image_info()/4+13;
  return {response:decoder.HEAPF32.slice(p,p+4*steps),matrix:Array.from(decoder.HEAPF32.slice(m,m+9))};
}
export function inspectProfile(decoder,bytes){
  const p=decoder._malloc(bytes.length);
  if(!p)throw new Error('Недостаточно памяти для профиля ICC');
  try{
    decoder.HEAPU8.set(bytes,p);
    const flag=decoder._inspect_icc(p,bytes.length);
    return {profile:decoder.UTF8ToString(decoder._description(5)),transform:flag===2?readResponse(decoder,256):null};
  }finally{decoder._free(p);}
}
