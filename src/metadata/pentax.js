// The electronic level and a few lens codes are useful when the standard
// EXIF fields are absent. Read just two IFD entries from the Pentax/Ricoh
// layouts. Never retain the MakerNote, lens serial or opaque private data.
// Tag meanings and angle conventions: https://exiftool.org/TagNames/Pentax.html
const signature=(bytes,offset,n)=>String.fromCharCode(...bytes.subarray(offset,offset+n));
const view=bytes=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
const recognised=/^(?:RICOH|PENTAX)\b/i;

// Offsets in a JPEG are relative to the TIFF header inside this APP1 segment.
function tiffRange(head,size){
  if(head[0]!==255||head[1]!==216)return [0,size];
  const data=view(head);
  for(let at=2;at+4<=head.length&&head[at]===255;){
    if(head[at+1]===255){at++;continue;}
    const marker=head[at+1],n=data.getUint16(at+2);
    if([217,218].includes(marker)||n<2||at+2+n>size)break;
    if(marker===225&&n>=16&&signature(head,at+4,6)==='Exif\0\0')return [at+10,at+2+n];
    at+=2+n;
  }
  return null;
}

function lens(meta,bytes){
  if(meta.lens||!(meta.focal>0))return;
  const [series,code]=bytes;
  let make,name;
  // A manual K/M mount code or a focal length alone cannot identify a lens.
  if((series===4||series===9)&&code===24&&Math.abs(meta.focal-77)<.1&&/\bPENTAX\b/i.test(meta.make+' '+meta.model)){
    make='PENTAX';
    name=(series===4?'smc':'HD')+' PENTAX-FA 77mm F1.8 Limited';
  }else if(series===31&&/^(?:RICOH\s+)?GR (?:IIIx?|IV)(?: Monochrome)?$/i.test(meta.model)){
    make='RICOH';
    if([1,8].includes(code)&&Math.abs(meta.focal-18.3)<.1)name='18.3mm F2.8';
    if(code===4&&Math.abs(meta.focal-26.1)<.1)name='26.1mm F2.8';
  }
  if(!name||meta.lensMake&&!meta.lensMake.toUpperCase().includes(make))return;
  meta.lens=name;meta.sources.lens='lens-id';
  if(!meta.lensMake){meta.lensMake=make;meta.sources.lensMake='lens-id';}
}

function level(meta,bytes,little){
  const data=view(bytes);
  let roll,pitch;
  if(/\bK-3 Mark III\b/i.test(meta.model)){
    if(bytes.length!==25||bytes[1]>5)return;
    roll=data.getInt16(3,little);pitch=data.getInt16(5,little);
  }else{
    // Older compact levels can report "n/a" together with two zero bytes.
    // Do not turn that pair into a perfectly horizontal camera.
    if(![8,19].includes(bytes.length)||![1,2,3,4,9,10,11,12].includes(bytes[0]&15))return;
    roll=data.getInt8(1);pitch=data.getInt8(2);
    if(roll===-128||pitch===-128)return;
  }
  if(Math.abs(roll)>360||Math.abs(pitch)>180)return;
  // Signed half-degrees relative to the recorded camera orientation.
  for(const [key,value] of [['roll',roll],['pitch',pitch]]){
    if(meta[key]!=null)continue;
    meta[key]=value===0?0:-value/2;meta.sources[key]='electronic-level';
  }
}

export async function readCameraNote(file,head,meta){
  if(!recognised.test(meta.make)&&!recognised.test(meta.model))return;
  const range=tiffRange(head,file.size);
  if(!range)return;
  const [base,end]=range;
  const read=async(at,n,limit=end)=>{
    if(at<base||n<1||n>24576||at+n>limit)return null;
    if(at+n<=head.length)return head.subarray(at,at+n);
    const bytes=new Uint8Array(await file.slice(at,at+n).arrayBuffer());
    return bytes.length===n?bytes:null;
  };
  // The directory length, offsets and byte order are all untrusted. Never
  // allocate the private block or follow arbitrary chains of directories.
  const directory=async(at,little,limit,keys)=>{
    const header=await read(at,2,limit);
    if(!header)return;
    const count=view(header).getUint16(0,little);
    if(!count||count>2048)return;
    const table=await read(at+2,count*12,limit);
    if(!table)return;
    const data=view(table),entries=new Map();
    for(let i=0;i<table.length;i+=12){
      const id=data.getUint16(i,little);
      if(!keys.includes(id))continue;
      if(entries.has(id))return;
      entries.set(id,{type:data.getUint16(i+2,little),count:data.getUint32(i+4,little),
        offset:data.getUint32(i+8,little),inline:table.subarray(i+8,i+12)});
    }
    return {entries,after:at+2+table.length};
  };
  const tiff=await read(base,8);
  if(!tiff)return;
  const order=signature(tiff,0,2),little=order==='II';
  if(!little&&order!=='MM'||view(tiff).getUint16(2,little)!==42)return;
  const start=view(tiff).getUint32(4,little);
  if(start<8)return;
  const root=await directory(base+start,little,end,[0xc634,0x8769]);
  let note=root?.entries.get(0xc634);
  const pointer=root?.entries.get(0x8769);
  if(!note&&pointer?.type===4&&pointer.count===1&&pointer.offset>=8){
    const exif=await directory(base+pointer.offset,little,end,[0x927c]);
    note=exif?.entries.get(0x927c);
  }
  if(!note||![1,7].includes(note.type)||note.count<12||note.offset<8)return;
  const at=base+note.offset,limit=at+note.count;
  if(limit>end)return;
  const header=await read(at,12,limit);
  if(!header)return;
  const prefix=['PENTAX \0','RICOH\0','AOC\0'].find(s=>signature(header,0,s.length)===s);
  if(!prefix)return;
  const endian=signature(header,prefix.length,2);
  if(!['II','MM'].includes(endian))return;
  const le=endian==='II',position=at+prefix.length+2;
  const tags=await directory(position,le,limit,[0x003f,0x022b]);
  if(!tags)return;
  const id=tags.entries.get(0x003f);
  if(id&&[1,7].includes(id.type)&&[2,4].includes(id.count))lens(meta,id.inline);
  const angles=tags.entries.get(0x022b);
  if(angles?.type!==7||![8,19,25].includes(angles.count))return;
  // Legacy AOC is TIFF-relative. Newer notes are self-relative.
  const offset=(prefix==='AOC\0'?base:at)+angles.offset;
  if(offset<tags.after)return;
  const block=await read(offset,angles.count,limit);
  if(block)level(meta,block,le);
}
