// One silent, constant-rate AVC track. WebCodecs emits length-prefixed NALs
// (AVCC) and an AVCDecoderConfigurationRecord. All samples occupy one chunk.
// No intermediate RGBA movie, only compressed samples live between frames.
const bytes=(...x)=>Uint8Array.of(...x);
const u16=n=>bytes(n>>>8,n);
const u32=n=>bytes(n>>>24,n>>>16,n>>>8,n);
const text=s=>new TextEncoder().encode(s);
const zeros=n=>new Uint8Array(n);
function box(tag,...parts){
  const payload=new Blob(parts);
  if(payload.size>0xfffffff7)throw Error('Размер дорожки MP4 превышает 4 ГиБ');
  return new Blob([u32(payload.size+8),text(tag),payload]);
}
const full=(tag,flags,...parts)=>box(tag,u32(flags),...parts);
const matrix=()=>new Blob([u32(65536),zeros(12),u32(65536),zeros(12),u32(0x40000000)]);
const integers=a=>{
  const b=new ArrayBuffer(a.length*4),d=new DataView(b);
  a.forEach((v,i)=>d.setUint32(4*i,v));
  return b;
};
const w=1920,h=1080;
function mp4(chunks,config,fps){
  if(!config?.byteLength||!chunks.length||!chunks[0].key)throw Error('Кодировщик не вернул конфигурацию AVC');
  const ftyp=box('ftyp',text('isom'),u32(512),text('isomiso2avc1mp41'));
  const mdat=box('mdat',...chunks.map(c=>c.sample));
  const n=chunks.length,tick=1000,scale=fps*tick,total=tick*n;
  const mvhd=full('mvhd',0,zeros(8),u32(scale),u32(total),u32(65536),u16(256),zeros(10),matrix(),zeros(24),u32(2));
  const tkhd=full('tkhd',7,zeros(8),u32(1),u32(0),u32(total),zeros(16),matrix(),u32(w*65536),u32(h*65536));
  const mdhd=full('mdhd',0,zeros(8),u32(scale),u32(total),u16(0x55c4),u16(0));
  const hdlr=full('hdlr',0,u32(0),text('vide'),zeros(12),text('AirFrames\0'));
  const dinf=box('dinf',full('dref',0,u32(1),full('url ',1)));
  const avc1=box('avc1',zeros(6),u16(1),zeros(16),u16(w),u16(h),u32(0x00480000),u32(0x00480000),
    u32(0),u16(1),zeros(32),u16(24),u16(0xffff),box('avcC',config));
  const keys=chunks.flatMap((c,i)=>c.key?[i+1]:[]);
  const stbl=box('stbl',
    full('stsd',0,u32(1),avc1),
    full('stts',0,u32(1),u32(n),u32(tick)),
    full('stss',0,u32(keys.length),integers(keys)),
    full('stsc',0,u32(1),u32(1),u32(n),u32(1)),
    full('stsz',0,u32(0),u32(n),integers(chunks.map(c=>c.sample.size))),
    full('stco',0,u32(1),u32(ftyp.size+8)));
  const mdia=box('mdia',mdhd,hdlr,box('minf',full('vmhd',1,zeros(8)),dinf,stbl));
  const moov=box('moov',mvhd,box('trak',tkhd,mdia));
  return new Blob([ftyp,mdat,moov],{type:'video/mp4'});
}

async function browserSequence(frames,fps,bitrate,preference,signal,progress){
  // Constrained Baseline, real-time mode. No B-frame reordering or edit list.
  const codec=fps>30?'avc1.42E02A':'avc1.42E028';
  const options={codec,width:w,height:h,bitrate,framerate:fps,latencyMode:'realtime',
    hardwareAcceleration:preference,avc:{format:'avc'}};
  const {supported}=await VideoEncoder.isConfigSupported(options);
  if(!supported)throw Error('В этом браузере нет подходящего кодировщика H.264');
  const chunks=[];
  let avcC,error;
  const encoder=new VideoEncoder({
    output(chunk,meta){
      if(meta?.decoderConfig?.description)avcC=meta.decoderConfig.description;
      const data=new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({sample:new Blob([data]),key:chunk.type==='key',time:chunk.timestamp});
    },
    error(e){error=e;}
  });
  const canvas=new OffscreenCanvas(w,h);
  const ctx=canvas.getContext('2d',{alpha:false});
  const stop=()=>{if(encoder.state!=='closed')encoder.close();};
  signal.addEventListener('abort',stop,{once:true});
  try {
    encoder.configure(options);
    for(let i=0;i<frames.length;i++){
      signal.throwIfAborted();
      if(error)throw error;
      const image=await createImageBitmap(frames[i]);
      try{
        // Already developed sRGB JPEG. Letterbox only at presentation.
        const k=Math.min(w/image.width,h/image.height);
        const W=Math.round(image.width*k),H=Math.round(image.height*k);
        if(W!==w||H!==h){ctx.fillStyle='#000';ctx.fillRect(0,0,w,h);}
        ctx.drawImage(image,(w-W)>>1,(h-H)>>1,W,H);
      }finally{image.close();}
      const timestamp=Math.round(i*1e6/fps);
      const frame=new VideoFrame(canvas,{timestamp,duration:Math.round((i+1)*1e6/fps)-timestamp});
      try{encoder.encode(frame,{keyFrame:i%(fps*2)===0});}
      finally{frame.close();}
      if(encoder.encodeQueueSize>=5)await encoder.flush();
      if(error)throw error;
      progress?.((i+1)/frames.length);
    }
    await encoder.flush();
    if(error)throw error;
    if(chunks.length!==frames.length||chunks.some((c,i)=>c.time!==Math.round(i*1e6/fps)))
      throw Error('Кодировщик изменил порядок или количество кадров');
    return {blob:mp4(chunks,avcC,fps),encoder:'WebCodecs · H.264'};
  }finally{
    signal.removeEventListener('abort',stop);
    stop();canvas.width=canvas.height=1;
  }
}

export async function encodeSequence(frames,fps,signal,progress){
  if(!Number.isInteger(fps)||fps<1||fps>60||!frames.length||frames.length>100000)
    throw Error('Нужно от 1 до 100 000 кадров, от 1 до 60 кадр/с');
  signal.throwIfAborted();
  const rate=8000000;
  let failure;
  if(window.airDesktop){
    const job={kind:'sequence',width:w,height:h,frames:frames.length,duration:frames.length/fps,fps,rate,audio:'none'};
    try{
      return await window.airDesktop.encode(job,new Blob(frames),null,signal,progress);
    }catch(e){signal.throwIfAborted();failure=e;}
  }
  if(window.VideoEncoder&&window.VideoFrame) {
    for(const mode of ['prefer-hardware','no-preference','prefer-software']){
      try{return await browserSequence(frames,fps,rate,mode,signal,progress);}
      catch(e){signal.throwIfAborted();failure=e;}
    }
  }
  throw failure||Error('Для сборки MP4 нужен WebCodecs с H.264 или Windows Desktop');
}
