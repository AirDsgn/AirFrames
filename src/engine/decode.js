import {embeddedProfile,readResponse,inspectProfile} from './icc.js';
import {asShotKelvin} from './math.js';
import makeDecoder from '../../wasm/libraw.mjs';
import {parse as readExif, thumbnail} from '../../wasm/exifr.mjs';

export const rawTypes=['cr2','cr3','nef','arw','dng','raf','orf','rw2','pef','srw','nrw','srf','sr2','rwl','3fr','iiq','erf','mos','mrw'];
export const fileTypes=[...rawTypes,'jpg','jpeg','png','tiff','tif','webp'];
export const extension=name=>name.split('.').pop().toLowerCase();
export const supported=file=>fileTypes.includes(extension(file.name));
let instance;
function getDecoder(){
  instance??=makeDecoder().catch(error=>{instance=null;throw error;});
  return instance;
}
const text=(d,i)=>d.UTF8ToString(d._description(i)).trim();
const exifOpts={tiff:true,ifd0:true,exif:true,gps:false,translateValues:false,
  pick:['Make','Model','LensModel','ISO','ExposureTime','FNumber','FocalLength','DateTimeOriginal','Orientation','ExifImageWidth','ExifImageHeight']};

export async function readMetadata(file){
  try {
    const e=await readExif(file,exifOpts);
    if(!e) return {};
    const num=v=>Number.isFinite(+v)&&+v>0?+v:undefined;
    return {make:e.Make,model:e.Model,lens:e.LensModel,iso:num(e.ISO),exposure:num(e.ExposureTime),
      aperture:num(e.FNumber),focal:num(e.FocalLength),orientation:num(e.Orientation)||1,
      date:e.DateTimeOriginal instanceof Date&&Number.isFinite(e.DateTimeOriginal.getTime())?e.DateTimeOriginal:undefined,
      width:num(e.ExifImageWidth),height:num(e.ExifImageHeight)};
  } catch {return {};}
}

// This JPEG is shown only while the sensor data is being processed.
export async function embeddedPreview(file) {
  try {
    const buf=await thumbnail(file);
    if (buf?.byteLength && buf[0]===255 && buf[1]===216) return new Blob([buf],{type:'image/jpeg'});
  } catch { /* an embedded JPEG is optional */ }
  return null;
}

export async function decode(file,name=file.name,{half=false,meta=null}={}) {
  const ext=extension(name), raw=rawTypes.includes(ext);
  const kind=raw?1:['tiff','tif'].includes(ext)?2:ext==='png'?3:0;
  if (!fileTypes.includes(ext)) throw new Error('Формат не поддерживается · '+ext);
  const inputs=meta || await readMetadata(file);
  const common={...inputs,raw,format:ext.toUpperCase(),size:file.size,kelvin:6500};
  if(!kind) {
    // Browser codec used exclusively for standard 8-bit JPEG / WebP bitstreams.
    const signature=new Uint8Array(await file.slice(0,32768).arrayBuffer());
    const jpeg=signature[0]===255&&signature[1]===216;
    const webp=String.fromCharCode(...signature.subarray(0,4))==='RIFF'&&String.fromCharCode(...signature.subarray(8,12))==='WEBP';
    if(!jpeg&&!webp) throw new Error('Содержимое файла не соответствует JPEG или WebP');
    const payload=await embeddedProfile(file,signature,jpeg);
    const {profile,transform}=payload?inspectProfile(await getDecoder(),payload):{};
    const bitmap=await createImageBitmap(file,{imageOrientation:'from-image',premultiplyAlpha:'none',
      colorSpaceConversion:transform?'none':'default'});
    const {width,height}=bitmap;
    return {bitmap,w:width,h:height,orientation:1,...transform,meta:{...common,width,height,bits:8,
      icc:!!payload,profile,iccMode:transform?'matrix':payload?'browser':null,codec:'Browser · '+(jpeg?'JPEG':'WebP')}};
  }
  const [d,bytes]=await Promise.all([getDecoder(),file.arrayBuffer()]);
  const ptr=d._malloc(bytes.byteLength);
  if(!ptr) throw new Error('Недостаточно памяти для декодирования');
  try {
    d.HEAPU8.set(new Uint8Array(bytes),ptr);
    const pixels=d._decode_image(kind,ptr,bytes.byteLength,Number(half));
    if(!pixels) throw new Error((raw?'LibRaw':ext.toUpperCase())+' · '+text(d,0));
    const ix=d._image_info()/4;
    const a=d.HEAPF32.subarray(ix,ix+40);
    const [w,h,bits,flip,iso,exposure,aperture,focal,white,black,sensorW,sensorH,scale]=a;
    const orientation=kind===3?inputs.orientation||1:flip||1;
    const width=orientation>=5?h:w,height=orientation>=5?w:h;
    const metadata={...common,width,height,bits,orientation,icc:a[23]===1||a[23]===2,profile:text(d,5),
      iccMode:a[23]===3?'chrm':a[23]===2?'matrix':a[23]===1?'clut':a[23]<0?'unreadable':null,
      codec:raw?'LibRaw '+text(d,4):kind===2?'libtiff 4.7.1':'libpng 1.6.55'};
    if (raw) Object.assign(metadata,{
      make:text(d,1)||inputs.make,model:text(d,2)||inputs.model,lens:text(d,3)||inputs.lens,
      iso:iso||inputs.iso,exposure:exposure||inputs.exposure,aperture:aperture||inputs.aperture,
      focal:focal||inputs.focal,white,black,sensorW,sensorH,wb:Array.from(a.slice(24,27)),kelvin:asShotKelvin(Array.from(a.slice(27,36)),Array.from(a.slice(24,27))),
      matrix:Array.from(a.slice(13,22)),scale,linearBits:16,rawLoader:text(d,6),
      activeInset:Array.from(a.slice(36,38)),sensorMargins:Array.from(a.slice(38,40))
    });
    // The catalog's original white reference and camera profile belong
    // together with its scene-linear proxy and all saved WB adjustments.
    // ILCE-7M5 has a dedicated profile starting with LibRaw 0.23. New
    // imports use it. Keep the look of already developed 0.22 photographs.
    if(raw&&meta?.raw&&/^LibRaw 0\.22\./.test(meta.codec)&&meta.model==='ILCE-7M5'&&
      metadata.model===meta.model&&meta.width===width&&meta.height===height&&
      meta.black===black&&meta.white===white&&meta.kelvin>0&&
      meta.matrix?.length===9&&meta.matrix.every(Number.isFinite)){
      metadata.matrix=meta.matrix.slice();
      metadata.kelvin=meta.kelvin;
      metadata.calibration=meta.codec;
    }
    return {w,h,orientation,scale,gamma:a[22],raw,matrix:metadata.matrix,meta:metadata,
      ...(a[23]>=2?readResponse(d,65536):{}),
      pixels:d.HEAPU16.slice(pixels/2,pixels/2+w*h*4)};
  } finally {
    d._release_image();
    d._free(ptr);
  }
}
