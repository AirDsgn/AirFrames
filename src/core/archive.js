// Store already compressed images by reference. The browser can back large
// immutable Blobs on disk. No archive-sized typed array is created in JS.
const table=Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++)n=n&1?(n>>>1)^0xedb88320:n>>>1;
  return n;
});
export async function crc32(blob,signal,onChunk) {
  let state=0xffffffff;
  const reader=blob.stream().getReader();
  try{
    for(;;){
      signal?.throwIfAborted();
      const {done,value}=await reader.read();
      if(done)break;
      for(let i=0;i<value.length;i++)state=table[(state^value[i])&255]^(state>>>8);
      onChunk?.(value.byteLength);
    }
    return (state^0xffffffff)>>>0;
  }finally{reader.releaseLock();}
}

const word=0xffff,dword=0xffffffff;
const utf8=new TextEncoder();
function record(size){
  const buffer=new ArrayBuffer(size),v=new DataView(buffer);
  let n=0;
  return {
    buffer,
    u16(i){v.setUint16(n,i,true);n+=2;},
    u32(i){v.setUint32(n,i,true);n+=4;},
    u64(i){v.setBigUint64(n,BigInt(i),true);n+=8;},
    bytes(a){new Uint8Array(buffer,n,a.length).set(a);n+=a.length;},
    finish(){if(n!==size)throw new Error('Неверный размер записи ZIP');return buffer;}
  };
}
function header(entry,offset,central) {
  const {name,blob,crc,date}=entry;
  const path=utf8.encode(name),size=blob.size;
  const large=size>=dword,far=central&&offset>=dword;
  const extended=(large?16:0)+(far?8:0);
  const length=extended?4+extended:0;
  const r=record((central?46:30)+path.length+length);
  r.u32(central?0x02014b50:0x04034b50);
  if(central)r.u16(45);
  r.u16(extended?45:20);r.u16(1<<11);r.u16(0);
  r.u16((date.getHours()<<11)|(date.getMinutes()<<5)|(date.getSeconds()>>1));
  r.u16(((Math.max(1980,date.getFullYear())-1980)<<9)|((date.getMonth()+1)<<5)|date.getDate());
  r.u32(crc);r.u32(large?dword:size);r.u32(large?dword:size);
  r.u16(path.length);r.u16(length);
  if(central){
    r.u16(0);r.u16(0);r.u16(0);r.u32(0);r.u32(far?dword:offset);
  }
  r.bytes(path);
  if(extended) {
    r.u16(1);r.u16(extended);
    if(large){r.u64(size);r.u64(size);}
    if(far)r.u64(offset);
  }
  return r.finish();
}
function footer(n,offset,bytes) {
  const extended=n>=word||offset>=dword||bytes>=dword;
  const r=record(22+(extended?76:0));
  if(extended){
    r.u32(0x06064b50);r.u64(44);r.u16(45);r.u16(45);
    r.u32(0);r.u32(0);r.u64(n);r.u64(n);r.u64(bytes);r.u64(offset);
    r.u32(0x07064b50);r.u32(0);r.u64(offset+bytes);r.u32(1);
  }
  r.u32(0x06054b50);r.u16(0);r.u16(0);
  r.u16(Math.min(word,n));r.u16(Math.min(word,n));
  r.u32(Math.min(dword,bytes));r.u32(Math.min(dword,offset));r.u16(0);
  return r.finish();
}
export class StoredArchive {
  constructor(){this.entries=[];}
  add(name,blob,crc,index=this.entries.length){
    if(!Number.isInteger(crc)||!Number.isSafeInteger(blob.size))throw new Error('Ошибка контрольной суммы ZIP');
    this.entries[index]={name,blob,crc,date:new Date()};
  }
  finalize(){
    const files=[],directory=[];
    let offset=0,bytes=0;
    for(const entry of this.entries){
      const local=header(entry,offset,false);
      const central=header(entry,offset,true);
      files.push(local,entry.blob);directory.push(central);
      offset+=local.byteLength+entry.blob.size;
      bytes+=central.byteLength;
    }
    const end=footer(this.entries.length,offset,bytes);
    this.entries=[];
    return new Blob([...files,...directory,end],{type:'application/zip'});
  }
}

// Sequential ZIP64 sink. Keep central directory headers in RAM, never an
// archive-sized byte array. A part is independently readable by any unzip tool.
// The sink owns deletion of its own unfinished file on error or cancellation.
export class VolumeWriter {
  constructor({open,signal,limit=Infinity}){
    this.open=open;this.signal=signal;this.limit=limit;
    this.offset=0;this.directory=[];this.bytes=0;this.count=0;
    this.fragments=[];
  }
  async seal(){
    if(!this.stream)return;
    this.signal.throwIfAborted();
    const end=footer(this.directory.length,this.offset,this.bytes);
    await this.stream.write(new Blob([...this.directory,end]));
    this.signal.throwIfAborted();
    await this.stream.close(this.offset+this.bytes+end.byteLength);
    this.stream=null;this.directory=[];this.bytes=0;this.offset=0;
  }
  async add(name,blob,crc){
    this.signal.throwIfAborted();
    // Avoid enormous single photos or manifests bypassing a requested cap.
    // Split only an entry that would not fit even in an otherwise empty part.
    if(blob.size+2*utf8.encode(name).length+98>this.limit){
      const bound=this.limit-2*utf8.encode(name).length-256;
      if(bound<1)throw Error('Размер ZIP слишком мал для имени файла.');
      const parts=Math.ceil(blob.size/bound);
      const sum=Number.isInteger(crc)?crc:await crc32(blob,this.signal);
      for(let part=0;part<parts;part++){
        const piece=blob.slice(part*bound,(part+1)*bound);
        await this.add(name+'.afpart-'+String(part+1).padStart(5,'0'),piece);
      }
      this.fragments.push({name,parts,bytes:blob.size,crc32:sum});
      return;
    }
    if(!Number.isInteger(crc))crc=await crc32(blob,this.signal);
    this.signal.throwIfAborted();
    const entry={name,blob,crc,date:new Date()};
    const local=header(entry,this.offset,false);
    let central=header(entry,this.offset,true);
    const projected=this.offset+local.byteLength+blob.size;
    const table=this.bytes+central.byteLength;
    if(projected+table+footer(this.directory.length+1,projected,table).byteLength>this.limit){
      await this.seal();
      central=header(entry,0,true);
    }
    this.signal.throwIfAborted();
    this.stream??=await this.open(++this.count);
    await this.stream.write(local);
    await this.stream.write(blob);
    this.directory.push(central);this.bytes+=central.byteLength;
    this.offset+=local.byteLength+blob.size;
  }
  async finish(){
    if(this.fragments.length){
      // Per-entry manifests remain small even if thousands of photos are split.
      for(const item of this.fragments.slice()){
        await this.add(item.name+'.afparts.json',new Blob([JSON.stringify(item)]));
      }
    }
    await this.seal();
  }
  async abort(){
    try{await this.stream?.abort();}finally{this.stream=null;this.directory=[];}
  }
}
