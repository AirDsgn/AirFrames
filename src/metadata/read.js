// Keep only photographic fields. Do not bring a MakerNote, serial numbers,
// an embedded thumbnail or an opaque XMP packet into the catalog.
import {parse} from '../../wasm/exifr.mjs';
import {readClock,stamp,zoneString} from './time.js';
import {readCameraNote} from './pentax.js';

export const metadataVersion=2;
export function needsMonoPreview(m){
  if(!m?.raw||m.previewOnly||m.rawChannels)return false;
  // The original wrapper copied a single plane into RGB with an identity
  // matrix. Ordinary CFA shots have three gains or a non-identity matrix.
  return !!(m.rebuildMono||m.monochrome||m.matrix?.length===9&&
    m.matrix.every((n,i)=>n===(i%4===0?1:0))&&(!m.wb?.[0]||!m.wb?.[2]));
}
const pick=('Make Model LensMake LensModel Lens ISO ISOSpeed StandardOutputSensitivity ExposureTime FNumber ApertureValue '+
  'ShutterSpeedValue FocalLength FocalLengthIn35mmFormat ExposureCompensation DateTimeOriginal SubSecTimeOriginal '+
  'OffsetTimeOriginal TimeZoneOffset Orientation ExifImageWidth ExifImageHeight ImageWidth ImageHeight DigitalZoomRatio '+
  'FocalPlaneXResolution FocalPlaneYResolution FocalPlaneResolutionUnit CameraElevationAngle '+
  'GPSLatitude GPSLatitudeRef GPSLongitude GPSLongitudeRef GPSAltitude GPSAltitudeRef GPSDateStamp GPSTimeStamp GPSStatus '+
  'GPSProcessingMethod GPSMapDatum GPSDOP GPSHPositioningError GPSSpeed GPSSpeedRef GPSTrack GPSTrackRef GPSImgDirection GPSImgDirectionRef '+
  'ExposureProgram ExposureMode MeteringMode Flash LightSource WhiteBalance MaxApertureValue LensInfo DNGLensInfo '+
  'PhotometricInterpretation SamplesPerPixel UserComment').split(' ');
const options={tiff:true,ifd0:true,ifd1:false,exif:true,gps:true,interop:false,translateValues:false,
  reviveValues:false,mergeOutput:true,pick};
const text=v=>typeof v==='string'?v.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,300)||null:null;
const finite=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
const positive=v=>finite(v)>0?v:null;
const range=(v,min,max)=>finite(v)!=null&&v>=min&&v<=max?v:null;
const byte=v=>typeof v==='number'?v:v?.[0];
const ascii=(array,from,n)=>String.fromCharCode(...array.subarray(from,from+n));
async function bytes(blob,at,n){return new Uint8Array(await blob.slice(at,at+n).arrayBuffer());}
async function parseTIFF(payload){
  if(ascii(payload,0,4)==='Exif')payload=payload.subarray(6);
  return await parse(payload,options)||{};
}

// exifr's TIFF and JPEG readers handle DNG, PEF, ARW and most camera files.
// WebP, TIFF variants, RAF's preview container and CR3 box offsets need a wrapper.
async function readContainer(file,head){
  const signature=ascii(head,0,12);
  if(signature.startsWith('RIFF')&&signature.endsWith('WEBP')){
    for(let at=12,count=0;at+8<=file.size&&count++<2048;){
      const h=await bytes(file,at,8),n=new DataView(h.buffer).getUint32(4,true);
      if(at+8+n>file.size)break;
      if(ascii(h,0,4)==='EXIF'&&n<=8388608)return parseTIFF(await bytes(file,at+8,n));
      at+=8+n+(n&1);
    }
    return {};
  }
  if(signature.startsWith('FUJIFILMCCD-')&&head.length>=92){
    const dv=new DataView(head.buffer),start=dv.getUint32(84),n=dv.getUint32(88);
    if(start&&n&&start+n<=file.size)return await parse(file.slice(start,start+n),options)||{};
  }
  if(['IIRO','IIRS','MMOR','IIU\0'].includes(signature.slice(0,4))){
    const cut=await bytes(file,0,Math.min(file.size,4*1024*1024)),little=head[0]===73;
    cut[2]=little?42:0;cut[3]=little?0:42;
    return parseTIFF(cut);
  }
  if(signature.slice(4,8)==='ftyp'&&/crx/i.test(signature)){
    // Skip the variable-size media payload and read only Canon metadata boxes.
    const tags={};
    for(let at=0,count=0;at+8<=file.size&&count++<256;){
      const chunk=await bytes(file,at,16),dv=new DataView(chunk.buffer);
      let size=dv.getUint32(0);
      if(size===1&&chunk.length===16)size=Number(dv.getBigUint64(8));
      if(size<8||at+size>file.size)break;
      if(ascii(chunk,4,4)==='moov'){
        const movie=await bytes(file,at,Math.min(size,16*1024*1024));
        const view=new DataView(movie.buffer);
        for(let i=4;i+12<movie.length;i++){
          if(movie[i]!==67||ascii(movie,i,3)!=='CMT'||![49,50,52].includes(movie[i+3]))continue;
          const len=view.getUint32(i-4);
          if(len<16||i-4+len>movie.length)continue;
          const payload=movie.slice(i+4,i-4+len);
          const block=movie[i+3];
          try{
            if(block===49)Object.assign(tags,await parseTIFF(payload));
            else {
              // CMT2 and CMT4 contain an EXIF or a GPS directory at the root.
              const d=new DataView(payload.buffer),le=payload[0]===73,ifd=d.getUint32(4,le);
              const p=(payload.length+1)&~1,wrapped=new Uint8Array(p+18);
              wrapped.set(payload);
              const w=new DataView(wrapped.buffer);
              w.setUint32(4,p,le);w.setUint16(p,1,le);w.setUint16(p+2,block===50?34665:34853,le);
              w.setUint16(p+4,4,le);w.setUint32(p+6,1,le);w.setUint32(p+10,ifd,le);
              Object.assign(tags,await parseTIFF(wrapped));
            }
          }catch{ /* A missing lens directory must not discard other blocks. */ }
          i+=len-5;
        }
        break;
      }
      at+=size;
    }
    return tags;
  }
  return await parse(file,options)||{};
}
function dms(values,ref,lat){
  const limit=lat?90:180,refs=lat?['N','S']:['E','W'];
  if(!values||values.length!==3||!refs.includes(ref))return null;
  const [d,m,s]=values;
  if(range(d,0,limit)==null||range(m,0,60)==null||range(s,0,60)==null||m>=60||s>=60)return null;
  const v=d+m/60+s/3600;
  return v>limit?null:v*(ref===refs[0]?1:-1);
}
function gpsClock(tags){
  const t=tags.GPSTimeStamp,day=text(tags.GPSDateStamp);
  if(!day||!t||t.length!==3||t.some(v=>finite(v)==null||v<0)||t[2]>=60)return null;
  const time=[t[0],t[1],Math.floor(t[2])].map(x=>String(x).padStart(2,'0')).join(':');
  const sub=(t[2]%1).toFixed(6).slice(2).replace(/0+$/,'');
  const clock=readClock(day+' '+time,sub,'Z');
  return clock?stamp(clock).replace('+00:00','Z'):null;
}
const north=v=>v==='M'||v==='T'?v:null;
function gps(tags){
  if(tags.GPSStatus==='V')return null;
  const latitude=dms(tags.GPSLatitude,tags.GPSLatitudeRef,true);
  const longitude=dms(tags.GPSLongitude,tags.GPSLongitudeRef,false);
  const altitude=range(tags.GPSAltitude,0,1e6),ref=byte(tags.GPSAltitudeRef);
  const altitudeM=altitude!=null&&[0,1].includes(ref)?altitude*(ref===1?-1:1):null;
  const gpsTime=gpsClock(tags);
  const speedScale={K:1/3.6,M:.44704,N:1.852/3.6}[tags.GPSSpeedRef];
  const speedMps=Number.isFinite(speedScale)&&range(tags.GPSSpeed,0,1e6)!=null?tags.GPSSpeed*speedScale:null;
  const courseDeg=range(tags.GPSTrack,0,359.999999);
  const location=latitude!=null&&longitude!=null;
  if(!location&&!gpsTime&&altitudeM==null&&speedMps==null&&courseDeg==null)return null;
  // Only a fixed marker written by this editor may carry an estimate across
  // exports. Never store free-form UserComment fields, even in local JSON.
  const method=e=>typeof e==='string'?e:e instanceof Uint8Array&&e.length<=128?
    new TextDecoder().decode(e).replace(/^ASCII\0\0\0/,'').replace(/\0+$/,''):null;
  const value=method(tags.GPSProcessingMethod),comment=method(tags.UserComment??tags.userComment);
  const estimate=location&&value==='MANUAL'&&/^AirFrames: estimated location from GPX (interpolation|sample)$/.exec(comment);
  return {latitude:location?latitude:null,longitude:location?longitude:null,altitudeM,gpsTime,
    processingMethod:['GPS','CELLID','WLAN','MANUAL'].includes(value)?value:null,
    accuracyM:range(tags.GPSHPositioningError,0,1e7),dop:positive(tags.GPSDOP),speedMps,courseDeg,
    courseRef:north(tags.GPSTrackRef),datum:text(tags.GPSMapDatum),source:'exif',
    ...(estimate?{estimated:true,source:estimate[1]==='sample'?'gpx-sample':'gpx-interpolated',via:'exif'}:{})};
}
function poseXMP(head){
  // Only explicit camera / gimbal angles. Aircraft yaw and GPSTrack are travel information.
  const s=new TextDecoder().decode(head);
  const packet=s.match(/<x:xmpmeta\b[^]*?<\/x:xmpmeta>/i)?.[0];
  if(!packet)return {};
  const read=(names,min,max)=>{
    const re=new RegExp('(?:drone-dji|Camera|GPano):(?:'+names+')\\s*(?:=\\s*["\\x27]|>)([-+]?\\d+(?:\\.\\d+)?)','i');
    return range(Number(re.exec(packet)?.[1]),min,max);
  };
  const yaw=read('GimbalYawDegree|PoseHeadingDegrees',-360,360);
  return {pitch:read('GimbalPitchDegree|PosePitchDegrees',-90,90),
    roll:read('GimbalRollDegree|PoseRollDegrees',-180,180),azimuth:yaw==null?null:(yaw+360)%360};
}

export function photographicTags(e,pose={}){
  const legacyZone=finite(e.TimeZoneOffset)??finite(e.TimeZoneOffset?.[0]);
  const zone=e.OffsetTimeOriginal??(legacyZone==null?null:zoneString(legacyZone*60));
  const clock=readClock(e.DateTimeOriginal,e.SubSecTimeOriginal,zone);
  const lensInfo=e.LensInfo||e.DNGLensInfo;
  const azimuth=range(e.GPSImgDirection,0,359.999999);
  const elevation=range(e.CameraElevationAngle,-90,90);
  const shutter=finite(e.ShutterSpeedValue),av=finite(e.ApertureValue);
  const iso=positive(e.ISO)===65535?positive(e.ISOSpeed)??positive(e.StandardOutputSensitivity):
    positive(e.ISO)??positive(e.ISOSpeed)??positive(e.StandardOutputSensitivity);
  const fields={
    make:text(e.Make),model:text(e.Model),lensMake:text(e.LensMake),lens:text(e.LensModel)||text(e.Lens),
    focal:positive(e.FocalLength),equivalent:positive(e.FocalLengthIn35mmFormat),iso,
    lensInfo:lensInfo?.length===4&&Array.from(lensInfo).every(v=>positive(v))?Array.from(lensInfo):null,
    exposure:positive(e.ExposureTime)??(shutter==null?null:positive(2**-shutter)),
    aperture:positive(e.FNumber)??(av==null?null:positive(2**(av/2))),
    exposureBias:finite(e.ExposureCompensation),digitalZoom:positive(e.DigitalZoomRatio),
    program:range(e.ExposureProgram,0,8),metering:range(e.MeteringMode,0,255),
    mode:range(e.ExposureMode,0,2),whiteBalance:range(e.WhiteBalance,0,1),flash:range(e.Flash,0,65535),
    sourceOrientation:range(e.Orientation,1,8),exifWidth:positive(e.ExifImageWidth)||positive(e.ImageWidth),
    exifHeight:positive(e.ExifImageHeight)||positive(e.ImageHeight),
    clock,gps:gps(e),pitch:elevation??pose.pitch,roll:pose.roll,azimuth:azimuth??pose.azimuth,
    azimuthRef:azimuth==null?null:north(e.GPSImgDirectionRef)
  };
  // A single-channel LinearRaw DNG is already monochrome. A single-sample
  // CFA DNG (32803) still needs demosaicing and may be a colour photograph.
  if(e.SamplesPerPixel===1&&[0,1,34892].includes(e.PhotometricInterpretation))fields.monochrome=true;
  const meta={metadataVersion,sources:{}};
  for(const [key,value] of Object.entries(fields)){
    if(value==null)continue;
    meta[key]=value;meta.sources[key]='exif';
  }
  if(meta.exposure&&!positive(e.ExposureTime))meta.sources.exposure='apex';
  if(meta.aperture&&!positive(e.FNumber))meta.sources.aperture='apex';
  if(meta.pitch!=null&&elevation==null)meta.sources.pitch='xmp';
  if(meta.roll!=null)meta.sources.roll='xmp';
  if(meta.azimuth!=null&&azimuth==null)meta.sources.azimuth='xmp';
  if(clock){
    meta.date=stamp(clock);meta.captureTimeOriginal=meta.date;
    meta.subSeconds=clock.fraction||null;meta.utcOffset=zoneString(clock.offset);
  }
  if(meta.sourceOrientation)meta.orientation=meta.sourceOrientation;
  if(meta.exifWidth)meta.width=meta.exifWidth;
  if(meta.exifHeight)meta.height=meta.exifHeight;
  const mm=({2:25.4,3:10,4:1,5:.001})[e.FocalPlaneResolutionUnit];
  if(mm&&meta.exifWidth&&meta.exifHeight&&positive(e.FocalPlaneXResolution)&&positive(e.FocalPlaneYResolution)){
    const width=mm*meta.exifWidth/e.FocalPlaneXResolution,height=mm*meta.exifHeight/e.FocalPlaneYResolution;
    if(range(width,1,200)&&range(height,1,200))meta.planeSize={width,height};
  }
  return meta;
}

// Some RW2 cameras split exposure metadata between a small RAW directory
// and the EXIF of JpgFromRaw (IFD0 0x002e). Consult that directory only for
// missing capture fields. Preview orientation, pixel sizes, sensor calibration
// and pixels must never describe the developed image.
async function supplementRW2(file,head,meta){
  if(head.length<8)return;
  const v=new DataView(head.buffer,head.byteOffset,head.byteLength),base=v.getUint32(4,true);
  if(base<8||base+2>head.length)return;
  const count=v.getUint16(base,true);
  if(count>4096||base+2+12*count>head.length)return;
  let preview;
  for(let i=0;i<count;i++){
    const p=base+2+i*12,id=v.getUint16(p,true),type=v.getUint16(p+2,true),size=v.getUint32(p+4,true);
    if(id===0x17&&type===3&&size===1&&!meta.iso){
      const iso=v.getUint16(p+8,true);
      if(iso&&iso<65535){meta.iso=iso;meta.sources.iso='rw2';}
    }
    if(id===0x2e&&type===7&&size>=12){
      const at=v.getUint32(p+8,true);
      if(at>=base+2+12*count&&at+size<=file.size)preview=file.slice(at,at+size);
    }
  }
  if(!preview)return;
  const magic=await bytes(preview,0,2);
  if(magic[0]!==255||magic[1]!==216)return;
  const extra=photographicTags(await parse(preview,options)||{});
  if(meta.model&&extra.model&&meta.model!==extra.model)return;
  if(meta.clock&&extra.clock&&meta.clock.wall!==extra.clock.wall)return;
  for(const key of ['make','model','lensMake','lens','lensInfo','focal','equivalent','iso','exposure',
    'aperture','exposureBias','digitalZoom','program','metering','mode','whiteBalance','flash','pitch',
    'azimuth','gps']){
    if(meta[key]!=null||extra[key]==null)continue;
    meta[key]=extra[key];meta.sources[key]=extra.sources[key]==='apex'?'apex':'embedded-exif';
    if(key==='azimuth')meta.azimuthRef=extra.azimuthRef;
    if(key==='gps')meta.gps.via='embedded-exif';
  }
  if(extra.clock&&!meta.clock){
    for(const key of ['clock','date','captureTimeOriginal','subSeconds','utcOffset'])meta[key]=extra[key];
    meta.sources.clock='embedded-exif';
  }
}

export async function readMetadata(file){
  let head,tags={},pose={};
  try{
    head=await bytes(file,0,Math.min(file.size,192*1024));
    pose=poseXMP(head);
    tags=await readContainer(file,head);
  }catch{
    // exifr also accepts a plain byte buffer when the source is not seekable.
    if(head?.length)try{tags=await parse(head,options)||{};}catch{}
  }
  const meta=photographicTags(tags,pose);
  if(head){
    try{await readCameraNote(file,head,meta);}
    catch{ /* A private extension is optional, standard fields stay usable. */ }
  }
  if(head&&ascii(head,0,4)==='IIU\0'){
    try{await supplementRW2(file,head,meta);}
    catch{ /* A damaged optional preview must not discard the primary EXIF. */ }
  }
  return meta;
}

// Merge only metadata. A new EXIF parser must never undo a saved color transform.
export function refreshMetadata(before,next){
  const result={...before,...next,metadataVersion,sources:{...before.sources,...next.sources}};
  for(const key of ['width','height','orientation','format','size','kelvin','bits','codec','proxy'])
    if(before[key]!=null)result[key]=before[key];
  return result;
}
