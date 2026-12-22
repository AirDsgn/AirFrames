// Build fresh TIFF directories from an allow-list, never transplant an IFD.
// Only the small header is buffered. Compressed scans and ICC data stay intact.
import {crc32} from '../core/archive.js';
import {zoneString} from './time.js';

export const defaultPolicy=Object.freeze({exif:true,camera:true,time:'original',gps:false,json:false});
export function policyFor(options={}){
  const x={...defaultPolicy,...options};
  return {exif:x.exif===true,camera:x.camera===true,time:['corrected','original'].includes(x.time)?x.time:'none',
    gps:x.gps===true&&!x.public,json:x.json===true};
}
const u8=(...a)=>Uint8Array.of(...a);
const bytes=s=>new TextEncoder().encode(s);
const isNum=Number.isFinite;
const present=n=>n!=null&&n!=='';
const short=(tag,v)=>[tag,3,v];
const long=(tag,v)=>[tag,4,v];
const rational=(tag,v)=>[tag,5,v];
const signed=(tag,v)=>[tag,10,v];
const ascii=(tag,v)=>[tag,2,v];
const undef=(tag,v)=>[tag,7,v];
const byte=(tag,v)=>[tag,1,v];
const sizes={1:1,2:1,3:2,4:4,5:8,7:1,10:8};
function fraction(value,signed){
  const bound=signed?2147483647:4294967295;
  if(!isNum(value)||Math.abs(value)>bound||(!signed&&value<0))throw Error('Недопустимая дробь EXIF');
  if(!value)return [0,1];
  const rev=1/Math.abs(value);
  if(rev<=bound&&Math.abs(rev-Math.round(rev))<1e-7&&rev>=1)return [Math.sign(value),Math.round(rev)];
  let d=Math.min(1e8,Math.floor(bound/Math.abs(value)));
  let n=Math.round(value*d),a=Math.abs(n),b=d;
  while(b)[a,b]=[b,a%b];
  return [n/a,d/a];
}
function entry([tag,type,val]){
  let data;
  if(type===2){
    // TIFF ASCII fields are NUL terminated. Unicode names live in JSON.
    data=bytes(String(val).normalize('NFKD').replace(/[^\x20-\x7e]/g,'').slice(0,300)+'\0');
  }else if([1,7].includes(type))data=typeof val==='string'?bytes(val):Uint8Array.from([val].flat());
  else{
    const array=Array.isArray(val)?val:[val],size=sizes[type];
    data=new Uint8Array(size*array.length);
    const view=new DataView(data.buffer);
    array.forEach((v,i)=>{
      if(!isNum(v))throw Error('Пустое числовое поле EXIF');
      if(type===3)view.setUint16(i*size,v,true);
      if(type===4)view.setUint32(i*size,v,true);
      if(type===5||type===10){
        const [n,d]=fraction(v,type===10);
        if(type===10)view.setInt32(i*size,n,true);else view.setUint32(i*size,n,true);
        view.setUint32(i*size+4,d,true);
      }
    });
  }
  return {tag,type,n:data.byteLength/sizes[type],data};
}
function dms(v){
  const ticks=Math.round(Math.abs(v)*3600*1e6);
  return [Math.floor(ticks/36e8),Math.floor(ticks/6e7)%60,(ticks%6e7)/1e6];
}
function gpsTags(meta,location,format){
  const g=location||{},items=[];
  if(isNum(g.latitude)&&isNum(g.longitude)&&Math.abs(g.latitude)<=90&&Math.abs(g.longitude)<=180){
    items.push(ascii(1,g.latitude<0?'S':'N'),rational(2,dms(g.latitude)),
      ascii(3,g.longitude<0?'W':'E'),rational(4,dms(g.longitude)));
    if(g.datum)items.push(ascii(18,g.datum));
  }
  if(isNum(g.altitudeM))items.push(byte(5,Number(g.altitudeM<0)),rational(6,Math.abs(g.altitudeM)));
  if(g.gpsTime){
    const t=new Date(g.gpsTime);
    if(isNum(t.valueOf()))items.push(rational(7,[t.getUTCHours(),t.getUTCMinutes(),t.getUTCSeconds()+t.getUTCMilliseconds()/1000]),
      ascii(29,t.toISOString().slice(0,10).replaceAll('-',':')));
  }
  if(isNum(g.dop))items.push(rational(11,g.dop));
  if(isNum(g.speedMps))items.push(ascii(12,'K'),rational(13,g.speedMps*3.6));
  if(isNum(g.courseDeg)&&g.courseRef)items.push(ascii(14,g.courseRef),rational(15,g.courseDeg));
  if(isNum(meta.azimuth)&&meta.azimuthRef)items.push(ascii(16,meta.azimuthRef),rational(17,meta.azimuth));
  if(isNum(g.accuracyM))items.push(rational(31,g.accuracyM));
  // MANUAL denotes a user-authorized external tag, never a simulated receiver fix.
  const method=g.processingMethod??(g.source?.startsWith('gpx')||format==='tiff'?'MANUAL':null);
  if(items.length&&method)items.push(undef(27,'ASCII\0\0\0'+method));
  return items.length?[byte(0,[2,3,0,0]),...items]:items;
}
function photographicIFDs(meta,w,h,options){
  const policy=policyFor(options.metadata);
  if(!policy.exif)return {root:[],exif:[],gps:[]};
  const root=[short(274,1)];
  const exif=[undef(36864,'0232'),undef(40960,'0100'),short(40961,1)];
  const time=policy.time==='corrected'?options.capture?.corrected??meta.clock:policy.time==='original'?meta.clock:null;
  if(policy.camera){
    root.push(ascii(271,meta.make),ascii(272,meta.model));
    exif.push(ascii(42035,meta.lensMake),ascii(42036,meta.lens),rational(42034,meta.lensInfo),
      rational(33434,meta.exposure),rational(33437,meta.aperture),signed(37380,meta.exposureBias),
      rational(37386,meta.focal),short(41989,meta.equivalent),rational(41988,meta.digitalZoom),
      short(34850,meta.program),short(41986,meta.mode),short(41987,meta.whiteBalance),
      short(37383,meta.metering),short(37385,meta.flash),signed(37893,meta.pitch));
    if(isNum(meta.iso)&&meta.iso>0){
      exif.push(short(34855,Math.min(65535,Math.round(meta.iso))));
      if(meta.iso>=65535)exif.push(short(34864,3),long(34867,meta.iso));
    }
  }
  if(time){
    const tag=time.wall.slice(0,10).replaceAll('-',':')+' '+time.wall.slice(11);
    exif.push(ascii(36867,tag),ascii(36881,zoneString(time.offset)),ascii(37521,time.fraction));
  }
  const position=options.capture?.gps??meta.gps;
  const gps=policy.gps?gpsTags(meta,policy.time==='none'?{...position,gpsTime:null}:position,options.format):[];
  if(gps.length&&position?.source?.startsWith('gpx')){
    const interpolation=position.source==='gpx-interpolated';
    exif.push(undef(37510,'ASCII\0\0\0AirFrames: estimated location from GPX '+(interpolation?'interpolation':'sample')));
  }
  return {root,exif,gps};
}
// The byte offsets here are from the TIFF header (even in APP1). Calculate
// every IFD position before writing the pointer tags or the first strip.
export function tiffBytes(meta,w,h,options={},pixels=null){
  const {root,exif,gps}=photographicIFDs(meta,w,h,options);
  if(pixels){
    const {icc,stripHeight}=pixels;
    const n=Math.ceil(h/stripHeight);
    root.splice(0,root.length,...root.filter(t=>t[0]!==256&&t[0]!==257&&t[0]!==274),
      long(256,w),long(257,h),short(258,[16,16,16]),short(259,1),short(262,2),
      long(273,Array(n).fill(0)),short(274,1),short(277,3),long(278,stripHeight),
      long(279,Array.from({length:n},(_,i)=>6*w*Math.min(stripHeight,h-i*stripHeight))),
      rational(282,300),rational(283,300),short(284,1),short(296,2),
      [34675,7,Array.from(new Uint8Array(icc))]);
  }else{
    root.push(rational(282,72),rational(283,72),short(296,2),short(531,1));
    exif.push(undef(37121,[1,2,3,0]),long(40962,w),long(40963,h));
  }
  if(exif.length)root.push(long(34665,0));
  if(gps.length)root.push(long(34853,0));
  let offset=8;
  const tables=[root,exif,gps].map(items=>{
    const entries=items.filter(t=>present(t[2])).sort((a,b)=>a[0]-b[0]).map(entry);
    const start=offset;
    if(entries.length)offset+=6+entries.length*12;
    return {start,entries};
  });
  for(const table of tables)for(const e of table.entries){
    if(e.data.length>4){
      e.offset=offset;offset+=e.data.length+(e.data.length&1);
    }
  }
  if(pixels&&offset+w*h*6>=2**32)throw Error('Кадр превышает максимальный размер TIFF 4 ГиБ');
  const result=new Uint8Array(offset),v=new DataView(result.buffer);
  v.setUint16(0,0x4949,true);v.setUint16(2,42,true);v.setUint32(4,8,true);
  for(const {start,entries} of tables){
    if(!entries.length)continue;
    v.setUint16(start,entries.length,true);
    entries.forEach(({tag,type,n,data,offset:at},i)=>{
      const pos=start+2+i*12;
      v.setUint16(pos,tag,true);v.setUint16(pos+2,type,true);v.setUint32(pos+4,n,true);
      if(at)v.setUint32(pos+8,at,true);
      const dst=at??pos+8;
      if(tag===34665||tag===34853)v.setUint32(dst,tables[tag===34665?1:2].start,true);
      else if(tag===273){
        for(let j=0;j<n;j++)v.setUint32(dst+j*4,offset+6*w*pixels.stripHeight*j,true);
      }else result.set(data,dst);
    });
  }
  return result;
}
function word(value,le=false){
  const data=new Uint8Array(4);
  new DataView(data.buffer).setUint32(0,value,le);
  return data;
}
async function jpeg(blob,exif){
  if(exif.length+8>65535)throw Error('Блок EXIF больше 64 КиБ');
  const data=new Uint8Array(await blob.slice(0,12).arrayBuffer());
  if(data[0]!==255||data[1]!==216)throw Error('Неверный заголовок JPEG');
  const at=data[2]===255&&data[3]===224?4+256*data[4]+data[5]:2;
  const n=exif.length+8;
  return new Blob([blob.slice(0,at),u8(255,225,n>>8,n&255),bytes('Exif\0\0'),exif,blob.slice(at)],{type:blob.type});
}
async function png(blob,exif){
  const chunk=new Blob([bytes('eXIf'),exif]);
  return new Blob([blob.slice(0,33),word(exif.length),chunk,word(await crc32(chunk)),blob.slice(33)],{type:blob.type});
}
async function webp(blob,exif,w,h){
  const head=new Uint8Array(await blob.slice(0,30).arrayBuffer());
  const four=i=>String.fromCharCode(...head.slice(i,i+4));
  if(four(0)!=='RIFF'||four(8)!=='WEBP')throw Error('Неверный заголовок WebP');
  const exists=four(12)==='VP8X';
  const flags=exists?head[20]:four(12)==='VP8L'&&(head[24]&16)?16:0;
  const size=n=>word(n-1,true).subarray(0,3);
  const extended=[bytes('VP8X'),word(10,true),u8(flags|8,0,0,0),size(w),size(h)];
  const data=new Blob([bytes('WEBP'),...extended,blob.slice(exists?30:12),bytes('EXIF'),word(exif.length,true),exif,
    new Uint8Array(exif.length&1)]);
  if(data.size>=2**32)throw Error('WebP не помещается в RIFF');
  return new Blob([bytes('RIFF'),word(data.size,true),data],{type:blob.type});
}
export async function tagOutput(blob,meta,w,h,options){
  if(!policyFor(options.metadata).exif)return blob;
  const data=tiffBytes(meta,w,h,options);
  if(blob.type==='image/jpeg')return jpeg(blob,data);
  if(blob.type==='image/png')return png(blob,data);
  if(blob.type==='image/webp')return webp(blob,data,w,h);
  throw Error('Нельзя записать EXIF в '+blob.type);
}
