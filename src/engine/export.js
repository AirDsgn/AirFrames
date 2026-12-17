import {filterRadius} from './viewport.js';
import {sizeOf,webGeometry} from './geometry.js';

let icc;
async function tiffHeader(width,height,stripHeight) {
  icc??=await fetch(new URL('../../assets/sRGB.icc',import.meta.url)).then(r=>{
    if(!r.ok)throw new Error('Не удалось прочитать профиль sRGB');
    return r.arrayBuffer();
  });
  // Classic TIFF, little-endian, unsigned chunky RGB. Strip tables precede
  // the ICC profile so the complete file can be written sequentially.
  const strips=Math.ceil(height/stripHeight);
  const entries=15,extras=8+2+entries*12+4;
  const bits=extras,res=bits+6,starts=res+8,sizes=starts+strips*4;
  const iccAt=strips===1?starts:sizes+strips*4,offset=iccAt+icc.byteLength;
  if(width*height*6+offset>=2**32)throw new Error('Кадр превышает максимальный размер TIFF 4 ГиБ');
  const header=new ArrayBuffer(offset),d=new DataView(header);
  const u16=(i,n)=>d.setUint16(i,n,true),u32=(i,n)=>d.setUint32(i,n,true);
  u16(0,0x4949);u16(2,42);u32(4,8);u16(8,entries);
  let index=10;
  function tag(id,type,count,value) {
    u16(index,id);u16(index+2,type);u32(index+4,count);u32(index+8,value);index+=12;
  }
  tag(256,4,1,width);tag(257,4,1,height);tag(258,3,3,bits);
  tag(259,3,1,1);tag(262,3,1,2);tag(273,4,strips,strips===1?offset:starts);tag(274,3,1,1);
  tag(277,3,1,3);tag(278,4,1,stripHeight);tag(279,4,strips,strips===1?width*height*6:sizes);
  tag(282,5,1,res);tag(283,5,1,res);tag(284,3,1,1);tag(296,3,1,2);
  tag(34675,7,icc.byteLength,iccAt);
  u32(index,0);
  u16(bits,16);u16(bits+2,16);u16(bits+4,16);u32(res,300);u32(res+4,1);
  if(strips>1)for(let i=0;i<strips;i++){
    u32(starts+i*4,offset+i*width*stripHeight*6);
    u32(sizes+i*4,width*Math.min(stripHeight,height-i*stripHeight)*6);
  }
  new Uint8Array(header,iccAt).set(new Uint8Array(icc));
  return new Uint8Array(header);
}
function writeTile(data,x,y,w,h,width,output,high) {
  if(!high) {
    for(let j=0;j<h;++j)
      output.set(data.subarray(j*w*4,(j+1)*w*4),((y+j)*width+x)*4);
    return;
  }
  for(let j=0;j<h;++j) {
    let p=((y+j)*width+x)*3;
    for(let k=j*w*4,end=k+4*w;k<end;k+=4) {
      output[p++]=Math.round(data[k]*65535);
      output[p++]=Math.round(data[k+1]*65535);
      output[p++]=Math.round(data[k+2]*65535);
    }
  }
}

export async function renderExport(engine,source,s,options,network,progress) {
  const gpu=engine.gpu;
  const {mode,format}=options;
  const focus=mode==='exact'?engine.focus(source,s.crop):[.5,.5];
  const {crop,w,h}=webGeometry(source.meta,s.crop,mode,focus);
  const size=sizeOf(source.meta,crop);
  const high=format==='tiff';
  const pixels=high?null:new Uint8ClampedArray(w*h*4);
  const sx=size.w/w,sy=size.h/h;
  const neural=s.neural.engine==='onnx'&&(s.LuminanceSmoothing||s.ColorNoiseReduction);
  const long=neural?1024:1792;
  const tw=Math.max(1,Math.floor(long/Math.max(1,sx)));
  const stripeLimit=high?Math.floor(24*1024**2/(6*w)):h;
  const th=Math.max(1,Math.min(h,stripeLimit,Math.floor(long/Math.max(1,sy))));
  const total=Math.ceil(w/tw)*Math.ceil(h/th);
  const resampling=mode!=='full'&&(Math.abs(sx-1)>.00001||Math.abs(sy-1)>.00001);
  // Native-space filter support plus a resampling apron. Anchor decimations
  // at the global origin so adjacent tiles have the same sampling phase.
  let align=1;
  while(Math.min(sx,sy)/align>2) align*=2;
  const halo=await filterRadius(s,network)+(resampling?Math.ceil(4*Math.max(sx,sy)):0);
  const apron=options.sharp&&mode!=='full'?2:0;
  let done=0,byteCount=0;
  const parts=[];
  const writer=options.sink?.getWriter();
  async function append(bytes){
    byteCount+=bytes.byteLength;
    if(writer)await writer.write(bytes);
    else parts.push(new Blob([bytes]));
  }
  try {
    if(high)await append(await tiffHeader(w,h,th));
    for(let y=0;y<h;y+=th) {
      const strip=high?new Uint16Array(3*w*Math.min(h-y,th)):null;
      for(let x=0;x<w;x+=tw) {
        const cols=Math.min(w-x,tw),rows=Math.min(h-y,th);
        const a=Math.max(0,x-apron),b=Math.max(0,y-apron);
        const aw=Math.min(w,x+cols+apron)-a,ah=Math.min(h,y+rows+apron)-b;
        const left=Math.max(0,Math.floor((a*sx-halo)/align)*align);
        const top=Math.max(0,Math.floor((b*sy-halo)/align)*align);
        const right=Math.min(size.w,Math.ceil(((a+aw)*sx+halo)/align)*align);
        const bottom=Math.min(size.h,Math.ceil(((b+ah)*sy+halo)/align)*align);
        const W=right-left,H=bottom-top;
        const rect={x:left/size.w,y:top/size.h,w:W/size.w,h:H/size.h};
        const {target}=await engine.develop(source,{...s,crop},{w:W,h:H,rect,network,
          progress:(i,n)=>progress?.((done+.9*i/n)/total)});
        const resized=engine.resize(target,aw,ah,sx,sy,a*sx-left,b*sy-top,!!apron,a,b);
        let encoded;
        try {
          encoded=engine.output(resized,{format:high?'float':'byte'});
          const data=gpu.read(encoded,x-a,y-b,cols,rows);
          writeTile(data,x,high?0:y,cols,rows,w,strip||pixels,high);
        } finally {gpu.release(encoded);gpu.release(resized);}
        done++;
        progress?.(done/total);
      }
      if(high)await append(new Uint8Array(strip.buffer));
    }
    if(writer)await writer.close();
  } catch(error) {
    if(writer)await writer.abort(error).catch(()=>{});
    throw error;
  } finally {
    writer?.releaseLock();gpu.trim(48*1024**2);
  }
  if(high) return {blob:writer?null:new Blob(parts,{type:'image/tiff'}),size:byteCount,
    strips:Math.ceil(h/th),maxStripBytes:th*w*6,w,h,focus,crop};
  // No source decoding or development occurs here. Serialize final sRGB bytes.
  const canvas=new OffscreenCanvas(w,h);
  const ctx=canvas.getContext('2d',{alpha:false});
  ctx.putImageData(new ImageData(pixels,w,h),0,0);
  const mime='image/'+format;
  const blob=await canvas.convertToBlob({type:mime,quality:options.quality??.88});
  canvas.width=1;canvas.height=1;
  if(blob.type!==mime) throw new Error('Браузер не кодирует '+format);
  return {blob,size:blob.size,w,h,focus,crop};
}
