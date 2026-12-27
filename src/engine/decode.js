import {embeddedProfile,readResponse,inspectProfile} from './icc.js';
import {asShotKelvin} from './math.js';
import {fitSize} from './geometry.js';
import makeDecoder from '../../wasm/libraw.mjs';
import {thumbnail} from '../../wasm/exifr.mjs';
import {readMetadata} from '../metadata/read.js';
export {readMetadata};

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

// This JPEG is shown only while the sensor data is being processed.
export async function embeddedPreview(file) {
  try {
    const buf=await thumbnail(file);
    if (buf?.byteLength && buf[0]===255 && buf[1]===216) return new Blob([buf],{type:'image/jpeg'});
  } catch { /* an embedded JPEG is optional */ }
  return null;
}

// Header indexing and a full decode must agree on provenance. The camera's
// own EXIF values take priority over the fallback values from LibRaw.
function cameraFields(d,metadata,a){
  metadata.sources={...metadata.sources};
  if(a[40]===1){
    metadata.monochrome=true;
    metadata.sources.monochrome='libraw';
  }
  const fields={make:text(d,1),model:text(d,2),lens:text(d,3),iso:a[4],exposure:a[5],aperture:a[6],focal:a[7]};
  for(const [field,value] of Object.entries(fields)){
    if(!metadata[field]&&(typeof value==='string'?value.length:Number.isFinite(value)&&value>0)){
      metadata[field]=value;metadata.sources[field]='libraw';
    }
  }
  if(!metadata.sourceOrientation&&a[3]>=1&&a[3]<=8){
    metadata.sourceOrientation=a[3];metadata.sources.sourceOrientation='libraw';
  }
}

// Only called by a dedicated index worker. A card can contain thousands of
// multi-megabyte files. Give LibRaw random read access without ever passing
// the original to an image element or loading the whole sensor plane.
export async function rawCard(file,inputs){
  if(typeof FileReaderSync!=='function'||!file.size||file.size>0x7fffffff)return null;
  const d=await getDecoder(),reader=new FileReaderSync(),pages=new Map();
  let ptr=0,headerBytes=0;
  d.readFramePage=(out,offset,n)=>{
    if(offset<0||n<=0||n>65536||offset+n>file.size)return 0;
    try{
      let bytes=pages.get(offset);
      if(!bytes){
        bytes=new Uint8Array(reader.readAsArrayBuffer(file.slice(offset,offset+n)));
        if(bytes.length!==n)return 0;
        headerBytes+=n;
        pages.set(offset,bytes);
      }
      d.HEAPU8.set(bytes,out);
      return 1;
    }catch{return 0;}
  };
  // Synchronous until the callback has been detached. Never yield while
  // another file could replace the decoder's active stream or metadata.
  try{
    ptr=d._index_preview(file.size);
    if(!ptr)return null;
    const ix=d._image_info()/4,a=d.HEAPF32.slice(ix,ix+45);
    const [w,h,bits,orientation]=a;
    const [tw,th,kind,n]=a.subarray(41);
    const data=d.HEAPU8.subarray(ptr,ptr+n);
    let preview;
    if(kind===1&&data[0]===255&&data[1]===216){
      preview=new Blob([data],{type:'image/jpeg'});
    }else if(kind===3&&n===tw*th*3){
      // This is an embedded 8-bit RGB contact image, never a RAW sample.
      preview=new ImageData(tw,th);
      const rgba=preview.data;
      for(let i=0,o=0;i<n;i+=3,o+=4){
        rgba[o]=data[i];rgba[o+1]=data[i+1];rgba[o+2]=data[i+2];rgba[o+3]=255;
      }
    }else return null;
    const meta={...inputs,width:orientation>=5?h:w,height:orientation>=5?w:h,
      raw:true,format:extension(file.name).toUpperCase(),orientation,bits:bits||null,
      rawChannels:a[40]||null,size:file.size,kelvin:6500,previewOnly:true,headerBytes,
      previewBytes:n,codec:'LibRaw '+text(d,4)+' · встроенная миниатюра'};
    cameraFields(d,meta,a);
    return {meta,preview};
  }finally{
    if(ptr)d._free(ptr);
    delete d.readFramePage;
  }
}

// A dedicated worker can read an immutable OPFS original straight into
// LibRaw's input buffer. This avoids retaining a second whole-file JS
// allocation per in-flight DNG. Never request a writable or exclusive lock.
async function readStored(handle,target) {
  let reader;
  try {
    reader=await handle.createSyncAccessHandle({mode:'read-only'});
    if(reader.mode!=='read-only'||reader.getSize()!==target.byteLength)return false;
    let at=0;
    while(at<target.byteLength){
      const n=reader.read(target.subarray(at),{at});
      if(!(n>0))return false;
      at+=n;
    }
    return at===target.byteLength;
  } catch {
    // A locked file or a browser without read-only handles can read the
    // same snapshot through File. No partial data may reach the decoder.
    return false;
  } finally {reader?.close();}
}

// Workers serialize decodes. An upload callback consumes the borrowed WASM
// view before release_image. Other callers always get their own pixel buffer.
export async function decode(file,name=file.name,{half=false,meta=null,compact=false,board=0,upload=null,compute=null,reduce=null,metrics=null,stored=null}={}) {
  const opened=performance.now();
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
    const frame={bitmap,w:width,h:height,orientation:1,...transform,meta:{...common,width,height,bits:8,
      icc:!!payload,profile,iccMode:transform?'matrix':payload?'browser':null,codec:'Browser · '+(jpeg?'JPEG':'WebP')}};
    return upload?upload(frame):frame;
  }
  const direct=ext==='dng'&&stored?.createSyncAccessHandle&&
    'mode' in (globalThis.FileSystemSyncAccessHandle?.prototype||{});
  const length=file.size;
  if(!Number.isSafeInteger(length)||length<=0||length>=0x80000000)throw new Error('Недопустимый размер файла');
  const [d,bytes]=await Promise.all([getDecoder(),direct?null:file.arrayBuffer()]);
  const ptr=d._malloc(length);
  if(!ptr) throw new Error('Недостаточно памяти для декодирования');
  try {
    if(direct&&await readStored(stored,d.HEAPU8.subarray(ptr,ptr+length))){
      if(metrics)metrics.direct=true;
    }else{
      const buffer=bytes||await file.arrayBuffer();
      if(buffer.byteLength!==length)throw new Error('Файл изменился при чтении');
      d.HEAPU8.set(new Uint8Array(buffer),ptr);
    }
    const index=ext==='dng'&&!half&&board>0&&board<=1024;
    const deferred=compact&&ext==='dng'&&!half&&(index?reduce:compute);
    const flags=Number(half)|(compact&&ext==='dng'?2:0)|(index?4:0)|(deferred?8:0);
    const reading=performance.now();
    if(metrics)metrics.read=reading-opened;
    let pixels=d._decode_image(kind,ptr,length,flags);
    // Unusual camera geometry may not support 2×2 indexing. Always retry
    // with the ordinary LibRaw path, never with the camera JPEG.
    if(!pixels&&(flags&6))pixels=d._decode_image(kind,ptr,length,0);
    if(!pixels) throw new Error((raw?'LibRaw':ext.toUpperCase())+' · '+text(d,0));
    const ix=d._image_info()/4;
    const a=d.HEAPF32.slice(ix,ix+49);
    const [w,h,bits,flip]=a;
    const [white,black,sensorW,sensorH,scale]=a.subarray(8);
    const orientation=kind===3?inputs.orientation||1:flip||1;
    const nativeW=a[46]||w,nativeH=a[47]||h;
    const width=orientation>=5?nativeH:nativeW,height=orientation>=5?nativeW:nativeH;
    const metadata={...common,width,height,bits,orientation,icc:a[23]===1||a[23]===2,profile:text(d,5),
      iccMode:a[23]===3?'chrm':a[23]===2?'matrix':a[23]===1?'clut':a[23]<0?'unreadable':null,
      codec:raw?'LibRaw '+text(d,4):kind===2?'libtiff 4.7.1':'libpng 1.6.55'};
    if (raw) Object.assign(metadata,{
      white,black,sensorW,sensorH,wb:Array.from(a.slice(24,27)),kelvin:asShotKelvin(Array.from(a.slice(27,36)),Array.from(a.slice(24,27))),
      matrix:Array.from(a.slice(13,22)),scale,linearBits:16,rawLoader:text(d,6),rawChannels:a[40],
      activeInset:Array.from(a.slice(36,38)),sensorMargins:Array.from(a.slice(38,40))
    });
    if(raw)cameraFields(d,metadata,a);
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
    const frame={w,h,orientation,scale,gamma:a[22],raw,matrix:metadata.matrix,meta:metadata,
      ...(a[23]>=2?readResponse(d,65536):{})};
    if(metrics){
      metrics.mono=a[45]===1;
      metrics.fastIndex=!!(index&&(a[43]||a[45]===1));
    }
    if(index&&deferred&&(a[44]||a[45]===1)){
      if(metrics)metrics.raw=performance.now()-reading;
      if(Math.max(w,h)>board)try{
        const texture=reduce(d,pixels,a,frame,fitSize(nativeW,nativeH,board));
        if(texture){
          if(metrics)metrics.gpuIndex=true;
          return texture;
        }
      }catch(error){
        if(error.name==='AbortError'||/GLSL/.test(error.message))throw error;
        if(metrics)metrics.reason=error.message;
      }
      if(a[44]){
        pixels=d._complete_mosaic();
        if(!pixels)throw Error('Не удалось собрать превью матрицы DNG');
      }
    }
    if(!index&&deferred&&a[44]&&a[43]){
      if(metrics)metrics.raw=performance.now()-reading;
      try{
        const texture=await compute(d,pixels,a,frame);
        if(metrics)metrics.gpu=texture.bayer;
        return texture;
      } catch(error){
        if(error.name==='AbortError')throw error;
        if(metrics)metrics.reason=error.message;
        pixels=d._complete_mosaic();
        if(!pixels)throw Error('Не удалось завершить обработку матрицы DNG');
      }
    }
    if(index&&Math.max(w,h)>board){
      const size=fitSize(nativeW,nativeH,board);
      const view=d._camera_proxy(size.w,size.h);
      if(view){
        Object.assign(frame,size);
        frame.pixels=d.HEAPF32.subarray(view/4,view/4+size.w*size.h*4);
      }
    }
    if(!frame.pixels){
      frame.monoPlane=a[45]===1;
      frame.pixels=d.HEAPU16.subarray(pixels/2,pixels/2+w*h*(frame.monoPlane?1:4));
    }
    if(metrics){
      metrics.raw=performance.now()-reading;
      metrics.cpu=!!(raw&&a[40]!==1&&!index);
    }
    if(upload)return await upload(frame);
    frame.pixels=frame.pixels.slice();
    return frame;
  } finally {
    d._release_image();
    d._free(ptr);
  }
}
