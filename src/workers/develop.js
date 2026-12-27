import {contact,orientedPreview} from '../engine/contact.js';
import {referencedFile} from '../core/references.js';
import {developViewport} from '../engine/viewport.js';
import {createRenderer} from '../engine/render.js';
import {indexDNG} from '../engine/index-dng.js';
import {BayerCompute,uploadBayer} from '../engine/bayer.js';
import {decode,readMetadata,embeddedPreview,rawCard,rawTypes,extension} from '../engine/decode.js';
import {defaults} from '../core/settings.js';
import {fullRect,sizeOf,fitSize} from '../engine/geometry.js';
import {neutralFromSample} from '../engine/math.js';
import {applyXMP} from '../xmp/presets.js';
import {NeuralEngine} from '../engine/onnx.js';
import {renderExport} from '../engine/export.js';
import {crc32} from '../core/archive.js';
import {writeProxy,readProxy,readProxyPixels,proxyBound} from '../engine/proxies.js';
import {measureLight,meterKey} from '../engine/light.js';
import {compareDetail} from '../metadata/visual.js';
import {contactTile} from '../engine/contact-sheet.js';

let renderer, originalDirectory;
const network=new NeuralEngine();
const bayer=new BayerCompute();
async function computeBayer(d,pixels,info,frame) {
  try {return await uploadBayer(bayer,renderer.gpu,d,pixels,info,frame);}
  catch(error) {
    const reason=error.message?.length<=96?error.message:'Ошибка WebGPU';
    bayer.stop(reason);
    throw Error(reason);
  }
}
const lru=new Map();
const budget=192*1024**2;
let retained=0;
// One pair of linear endpoints for the split view. Moving the handle needs
// only the final display shader, even with a large ONNX network.
let comparison,comparisonHits=0,frameHistogram;
function clearComparison(){
  if(!comparison)return;
  renderer.gpu.release(comparison.target);
  renderer.gpu.release(comparison.compare);
  comparison=null;
}
function evict(id) {
  const entry=lru.get(id);
  if(!entry) return;
  if(comparison?.id===id)clearComparison();
  lru.delete(id);
  for(const key of ['source','proxy','mini','board']) if(entry[key]) {
    retained-=entry[key].size+(entry[key].response?.size||0);
    if(renderer.stages.source===entry[key])renderer.stages.clear();
    renderer.gpu.destroy(entry[key]);
  }
}
function trim(keep=new Set()) {
  clearComparison();
  if(frameHistogram&&!keep.has(frameHistogram.id))frameHistogram=null;
  for(const id of [...lru.keys()]) if(!keep.has(id)) evict(id);
  renderer?.gpu.trim();
  if(!keep.size) network.clearCache();
}
async function originalHandle(id) {
  originalDirectory??=await (await navigator.storage.getDirectory()).getDirectoryHandle('originals');
  return originalDirectory.getFileHandle(id);
}
async function original(data) {
  if(data.file) return data.file;
  if(data.folderId)return referencedFile(data.sourceHandle,data.sourcePath,data.meta?.size,data.sourceModified);
  return (await originalHandle(data.id)).getFile();
}
async function prepare(data,level,signal) {
  const entry=lru.get(data.id)||{};
  const small=level==='board'||level==='mini';
  if(small&&!entry.board) {
    entry.board=await readProxy(data,renderer.gpu);
    if(entry.board)retained+=entry.board.size;
  }
  if(!entry.source&&(!small||!entry.board)) {
    const stored=!data.file&&!data.folderId&&extension(data.name)==='dng'?await originalHandle(data.id):null;
    const file=stored?await stored.getFile():await original(data);
    signal({phase:'decoding'});
    const source=await decode(file,data.name,{meta:data.meta,compact:true,board:small?proxyBound:0,
      metrics:data.timing,stored,
      reduce:small&&data.gpuIndex&&!renderer.gpu.software?(...args)=>indexDNG(renderer.gpu,...args):null,
      compute:!small&&data.compute&&!renderer.gpu.software?computeBayer:null,
      upload:frame=>renderer.gpu.upload(frame)});
    if(data.meta?.previewOnly)delete source.meta.previewOnly;
    // A reduced indexing decode can serve the board only, never a loupe,
    // colour sampler or export sharing this worker.
    if(small&&extension(data.name)==='dng'){
      try{entry.board=renderer.makeProxy(source,proxyBound);}
      finally{renderer.gpu.destroy(source);}
      retained+=entry.board.size;
    }else{
      entry.source=source;
      retained+=source.size+(source.response?.size||0);
    }
  }
  lru.delete(data.id);
  lru.set(data.id,entry);
  const src=small&&entry.board?entry.board:entry.source;
  if(data.meta?.previewOnly&&src?.meta&&!src.meta.previewOnly){
    // Clock and capture metadata came from EXIF at link time. Camera WB,
    // native active area and the raw matrix are only final after LibRaw.
    if(data.state.Temperature===data.meta.kelvin)data.state.Temperature=src.meta.kelvin;
    signal({phase:'camera',meta:src.meta});
  }
  if(level==='proxy' && Math.max(src.w,src.h)<=1350) level='source';
  if(!entry[level]){
    const base=level==='mini'&&entry.proxy?entry.proxy:src;
    entry[level]=renderer.makeProxy(base,level==='mini'?220:level==='board'?proxyBound:1320);
    retained+=entry[level].size;
  }
  while(retained>budget&&lru.size>1) evict(lru.keys().next().value);
  return entry[level];
}
async function thumbnail(source,state,limit=proxyBound,originalBoard=false) {
  const {w,h}=sizeOf(source.meta,state.crop);
  const dims=fitSize(w,h,limit);
  // indexedProxy already applied sensor orientation and default framing.
  // The shared scene is retained until both OPFS and the card are done.
  const scene=originalBoard&&source.w===dims.w&&source.h===dims.h?source:null;
  const {target}=await renderer.develop(source,state,{...dims,network,scene});
  try {
    const canvas=renderer.display(target);
    // Opaque DNG cards only. A fast high-quality JPEG encodes and reopens
    // faster than WebP. Metering and the edit graph use the float scene.
    const dng=limit===proxyBound&&source.meta.format==='DNG';
    return await canvas.convertToBlob(dng?{type:'image/jpeg',quality:.96}:{type:'image/webp',quality:.91});
  } finally {renderer.gpu.release(target);}
}
async function cardPreview(data,source){
  const thumb=await thumbnail(source,data.state);
  let calibration;
  if(data.meta?.rebuildMono&&source.meta.rawChannels){
    const {rawChannels,scale}=source.meta;
    calibration={rawChannels,scale,proxy:null};
    // Both cover and thumbnail ask prepare() for the unedited board plane.
    if(!data.folderId)calibration.proxy=await writeProxy(data.id,renderer.gpu,source);
  }
  return {thumb,tile:await contactTile(thumb),calibration};
}
async function indexFile(data,signal,check) {
  const start=performance.now(),timing={};
  const out=await indexSource(data,signal,check,timing);
  const end=performance.now();
  timing.linked=!!out.meta.previewOnly;
  timing.renderer=renderer?.gpu.renderer;
  timing.develop=Math.max(0,end-start-(timing.raw||0)-(timing.read||0));
  return {...out,timing};
}
async function indexSource(data,signal,check,timing) {
  const {file,name}=data;
  const meta=await readMetadata(file);
  check();
  const format=extension(name);
  if((data.linked||data.catalogOnly)&&rawTypes.includes(format)){
    let card=await rawCard(file,meta);
    check();
    // A standalone browser without a synchronous worker reader can still
    // display an embedded EXIF preview. Never take a 160×120 thumbnail's
    // dimensions as the sensor geometry of a multi-megabyte image.
    if(!card&&typeof FileReaderSync!=='function'&&meta.exifWidth>0&&meta.exifHeight>0&&
       (Math.max(meta.exifWidth,meta.exifHeight)>512||file.size<256*1024)){
      const preview=await embeddedPreview(file);
      const turn=meta.sourceOrientation>=5;
      if(preview)card={preview,meta:{...meta,width:turn?meta.exifHeight:meta.exifWidth,
        height:turn?meta.exifWidth:meta.exifHeight,raw:true,format:format.toUpperCase(),size:file.size,
        kelvin:6500,previewOnly:true,codec:'EXIF · встроенная миниатюра',previewBytes:preview.size}};
    }
    if(card){
      const thumb=await orientedPreview(card.preview,card.meta.orientation||card.meta.sourceOrientation).catch(()=>null);
      const tile=await contactTile(thumb);
      if(tile)return {meta:card.meta,state:defaults(card.meta),thumb,tile,
        ...(!data.linked?{thumbRevision:-1}:{})};
    }
    // Missing or corrupt preview. Use the regular linear RAW path below.
  }
  if(data.catalogOnly){
    // No float framebuffer. Validate the original with the usual decoder
    // and keep its real dimensions and camera data. A contact sheet may
    // display a camera JPEG, but it cannot supply pixels to the renderer.
    const frame=await decode(file,name,{meta});
    try{
      check();
      const source=frame.bitmap||(format==='png'?file:await embeddedPreview(file));
      const thumb=source?await orientedPreview(source,frame.bitmap||format==='png'?1:frame.orientation).catch(()=>null):null;
      const tile=await contactTile(thumb);
      return {meta:frame.meta,state:defaults(frame.meta),thumb,tile,thumbRevision:-1};
    }finally{frame.bitmap?.close();}
  }
  if(data.embeddedSize)meta.previewBytes=data.embeddedSize;
  else if(rawTypes.includes(extension(name))||/\.jpe?g$/i.test(name)) {
    const cover=await embeddedPreview(file);
    if(cover) {meta.previewBytes=cover.size;signal({phase:'preview',cover,meta});}
  }
  check();
  renderer??=await createRenderer({lazy:true});
  const src=await decode(file,name,{meta,compact:true,board:proxyBound,metrics:timing,
    reduce:data.gpuIndex&&!renderer.gpu.software?(...args)=>indexDNG(renderer.gpu,...args):null,
    upload:frame=>{
    check();
    signal({phase:'rendering',meta:frame.meta});
    return renderer.gpu.upload(frame);
  }});
  let proxy;
  try {
    const state=defaults(src.meta);
    // Report only completed stripes. A fence confirms their GPU work,
    // the final readback in writeProxy confirms the remaining rows.
    let mark=0;
    proxy=await renderer.indexedProxy(src,proxyBound,(rows,height)=>{
      const step=Math.floor(rows*5/height);
      if(step<=mark)return;
      mark=step;signal({phase:'rows',rows,height});
    });
    check();
    const pixels=renderer.gpu.read(proxy);
    const lightMeter=measureLight({pixels,w:proxy.w,h:proxy.h},state,src.meta);
    signal({phase:'rows',rows:proxy.h,height:proxy.h});
    // The OPFS writer and the display encoder use independent buffers.
    // Wait for both before cancellation / cleanup can remove a proxy.
    const [saved,card]=await Promise.allSettled([
      data.linked||data.noCache?null:writeProxy(data.id,renderer.gpu,proxy,pixels),
      thumbnail(proxy,state,proxyBound,true).then(async thumb=>({thumb,tile:await contactTile(thumb)}))
    ]);
    check();
    if(saved.status==='rejected')throw saved.reason;
    if(card.status==='rejected')throw card.reason;
    src.meta.proxy=saved.value;
    return {meta:src.meta,state,lightMeter,...card.value};
  } finally {renderer.gpu.destroy(src);renderer.gpu.destroy(proxy);renderer.gpu.trim(16*1024**2);}
}
async function work(kind,data,signal,check) {
  if(kind==='visual')return {match:await compareDetail(data)};
  if(kind==='metadata')return {meta:await readMetadata(await original(data)),tile:await contactTile(data.thumb)};
  if(kind==='contact') return (await contact(data.file))||{};
  if(kind==='model') {
    try {
      await network.open({model:data.id,provider:'wasm'},data.file);
      return network.schema;
    } finally {await network.dispose();}
  }
  if(kind==='release') {
    bayer.release();
    trim(new Set(data.ids||[]));
    if(!data.ids?.length) await network.dispose();
    return {retained};
  }
  if(kind==='index')return await indexFile(data,signal,check);
  if(kind==='sample'){
    // The diagnostic must exercise real indexing without writing anything
    // to the project, original store, linear cache or export directory.
    const file=await original(data);
    const {meta,state}=await indexFile({file,name:data.name,noCache:true,gpuIndex:data.gpuIndex},signal,check);
    return {file,meta,state};
  }
  if(kind==='meter'){
    // Old catalogs can reuse the ungraded 1.2 preview without a GPU or a
    // full decode. Linked folders have no such file: meter the original.
    const saved=await readProxyPixels(data);
    check();
    if(saved)return measureLight(saved,data.state,data.meta);
    // A linked file can still have a provisional camera white. prepare()
    // resolves it in its worker copy. Both keys describe the same edit,
    // before and after the inspector receives the camera calibration.
    const catalogKey=data.meta.previewOnly?meterKey(data.state,data.meta):null;
    renderer??=await createRenderer({lazy:true});
    try{
      if(data.gpuIndex)data.timing={};
      const proxy=await prepare(data,'board',signal);
      check();
      const reading=measureLight({pixels:renderer.gpu.read(proxy),w:proxy.w,h:proxy.h},data.state,proxy.meta);
      if(data.timing)signal({phase:'meter',gpuIndex:!!data.timing.gpuIndex,failed:!!data.timing.reason});
      if(catalogKey&&catalogKey!==reading.key)reading.catalogKey=catalogKey;
      return reading;
    }finally{evict(data.id);renderer.gpu.trim(16*1024**2);}
  }
  renderer??=await createRenderer({lazy:true});
  const gpu=renderer.gpu;
  if(kind==='graphics')return {renderer:gpu.renderer};
  if(kind==='stats') return {...gpu.stats(),...renderer.stages.stats(),retained,items:lru.size,comparisonHits,pair:!!comparison};
  const {id,state:s}=data;
  if(kind==='export'||kind==='thumbnail') {
    if(!data.compute)bayer.release();
    const start=performance.now();
    if(kind==='export')data.timing={renderer:gpu.renderer};
    const source=await prepare(data,kind==='export'?'source':'board',signal);
    try {
      if(kind==='thumbnail')return await cardPreview(data,source);
      const ready=performance.now();
      const result=await renderExport(renderer,source,s,data.options,network,fraction=>signal({phase:'tiles',fraction}));
      const crc=data.options.archive?await crc32(result.blob):undefined;
      const timing=data.timing;
      timing.web=!!result.renderPath?.startsWith('dng-light');
      timing.develop=Math.max(0,performance.now()-start-(timing.raw||0)-(timing.read||0)-(result.encodeMs||0));
      timing.encode=result.encodeMs||0;
      timing.prepare=ready-start;
      timing.peak=gpu.stats().peak+(timing.gpu?.staging||0);
      return {...result,crc,timing,stats:gpu.stats(),provider:network.provider,decoded:data.meta?.previewOnly?source.meta:null};
    } finally {evict(id);network.clearCache();gpu.trim(24*1024**2);}
  }
  if(kind==='cover') {
    const source=await prepare(data,'board',signal);
    return cardPreview(data,source);
  }
  if(kind==='presets') {
    const source=await prepare(data,'mini',signal);
    const thumbs=[];
    for(const preset of data.presets) {
      check();
      const settings=applyXMP(s,preset,source.meta);
      thumbs.push({id:preset.id,blob:await thumbnail(source,settings,164)});
    }
    return thumbs;
  }
  if(kind==='pick') {
    const source=await prepare(data,'source',signal);
    return neutralFromSample(renderer.sample(source,s.crop,data.x,data.y),source.meta);
  }
  if(kind==='render') {
    const {w,h,rect=fullRect(),split=0,warnings=0,noiseBefore=false}=data;
    const extent=Math.max(w/(s.crop.w*rect.w),h/(s.crop.h*rect.h));
    const level=data.native?'source':extent<=proxyBound?'board':extent<=1550?'proxy':'source';
    const source=await prepare(data,level,signal);
    const opts={w,h,rect,network,before:split>0&&!noiseBefore,noiseBefore,
      cacheKey:JSON.stringify([id,source.w,source.h,w,h,s.crop,rect]),
      progress:(index,total)=>{check();signal({phase:'inference',index,total});}};
    check();
    if(s.neural.engine!=='onnx'||(!s.LuminanceSmoothing&&!s.ColorNoiseReduction))network.clearCache();
    const pairKey=JSON.stringify([opts.cacheKey,level,data.native,noiseBefore,s]);
    const hit=comparison?.key===pairKey;
    if(!hit)clearComparison();
    const {target,compare}=hit?comparison:data.native?await developViewport(renderer,source,s,opts):await renderer.develop(source,s,opts);
    if(hit)comparisonHits++;
    try {
      const partial=rect.w<.999999||rect.h<.999999;
      const whole=partial&&data.histogram==='frame';
      let hist=null;
      if(data.histogram!==false){
        const key=JSON.stringify([id,s]);
        if(whole&&frameHistogram?.key===key)hist=frameHistogram.bins.slice();
        else if(whole){
          const proxy=await prepare(data,'board',signal);
          const size=sizeOf(source.meta,s.crop);
          const small=await renderer.develop(proxy,s,{...fitSize(size.w,size.h,300,215),network});
          try{hist=renderer.histogram(small.target);}
          finally{gpu.release(small.target);}
        }else hist=comparison?.hist?.slice()||renderer.histogram(target);
        if(!partial||whole)frameHistogram={id,key,bins:hist.slice()};
      }
      const bitmap=await renderer.bitmap(target,{compare,split,warnings});
      if(split&&compare&&!hit&&target.size+compare.size<=128*1024**2)
        comparison={key:pairKey,id,target,compare,hist:whole?null:hist?.slice()};
      return {bitmap,hist,provider:network.provider,stats:{...gpu.stats(),...renderer.stages.stats(),retained,items:lru.size,comparisonHits,pair:!!comparison,
        input:source.format,level,originalFormat:lru.get(id)?.source?.format||null}};
    } catch(error){clearComparison();throw error;}
    finally {
      if(!split)clearComparison();
      if(!comparison){gpu.release(target);gpu.release(compare);}
      gpu.trim(72*1024**2);
    }
  }
  throw new Error('Неизвестная операция '+kind);
}

let restores=0;
async function discardLostContext() {
  if(!renderer?.gpu.gl.isContextLost())return false;
  trim();
  renderer.dispose();
  bayer.stop();
  renderer=null;
  frameHistogram=null;
  retained=0;
  await network.dispose().catch(()=>{});
  restores++;
  return true;
}
async function perform(kind,payload,signal,check) {
  // A suspended browser can evict WebGL between two edits. Reopen the
  // original via OPFS on the next request. A mid-frame loss also permits
  // one replay of read-only work. Never replay a byte stream or file write.
  await discardLostContext();
  for(let attempt=0;;attempt++) {
    check();
    try {
      const value=await work(kind,payload,signal,check);
      if(renderer?.gpu.gl.isContextLost()) {
        value.bitmap?.close();
        throw new Error('Потерян контекст WebGL при обработке кадра');
      }
      if(value.stats)value.stats.restores=restores;
      return value;
    } catch(error) {
      if(!await discardLostContext() || attempt || error.name==='AbortError' ||
        !(['render','cover','presets','pick','thumbnail','meter','stats'].includes(kind)||
          kind==='export'&&!payload.options.sink)) throw error;
    }
  }
}
let chain=Promise.resolve();
self.onmessage=({data:{seq,kind,payload,stop}})=>{
  const check=()=>{
    if(stop&&Atomics.load(stop,0))throw new DOMException('Заменено новым запросом','AbortError');
  };
  chain=chain.then(async()=>{
    try {
      const value=await perform(kind,payload,info=>self.postMessage({seq,info}),check);
      const transfer=[];
      if(value.bitmap) transfer.push(value.bitmap);
      if(value.hist) transfer.push(value.hist.buffer);
      self.postMessage({seq,value},transfer);
    } catch(error) {
      self.postMessage({seq,error:error?.message||String(error),name:error?.name||'Error'});
    }
  });
};
