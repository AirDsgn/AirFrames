import {VolumeWriter} from './archive.js';
import {newFolder,openNew,writeNew} from './output.js';
import {nameKey,titleStem,uniqueNames} from './names.js';
import {cameraLabel,cameraId} from '../metadata/time.js';
import {manifest,metadataChunks,jsonChunks,jsonBlob,atExport} from '../metadata/records.js';
import {metadataVersion,refreshMetadata} from '../metadata/read.js';
import {trackBlob} from '../metadata/gpx.js';
import {defaults,defaultCrop} from './settings.js';
import {webGeometry} from '../engine/geometry.js';
import {photoInput,WorkerPool} from './pool.js';

// Old projects are upgraded in the background, which can take minutes
// or be cancelled. Complete only this export's snapshot of an unread row.
// Do this before matching GPX or constructing camera directories.
export const needsExportRead=item=>item.meta?.metadataVersion!==metadataVersion;
export async function completeExportInput(item,pool,signal){
  if(!needsExportRead(item))return;
  signal.throwIfAborted();
  const {meta}=await pool.run('metadata',item);
  signal.throwIfAborted();
  item.meta=refreshMetadata(item.meta,meta);
}

export function planNames(items,settings){
  const dirs=new Map(),used=new Set(),buckets=new Map(),results=[];
  for(const [i,p] of items.entries()){
    const id=settings.separate?cameraId(p.meta):'';
    if(!dirs.has(id)){
      const stem=titleStem(cameraLabel(p.meta)),base=id?stem:'';
      let name=base;
      for(let suffix=2;used.has(nameKey(name));suffix++)name=base+' ('+suffix+')';
      used.add(nameKey(name));dirs.set(id,name);buckets.set(id,[]);
    }
    buckets.get(id).push({i,name:settings.original?p.name:p.displayName});
  }
  for(const [id,photos] of buckets){
    const folder='photos/'+(dirs.get(id)?dirs.get(id)+'/':'');
    const reserved=new Set();
    const names=uniqueNames(photos,'jpeg',reserved);
    for(const [j,p] of photos.entries()){
      const name=names[j];
      results[p.i]={name,path:folder+name,folder,reserved};
    }
  }
  return results;
}

class Destination {
  constructor(title,settings,signal,handle){
    this.title=titleStem(title);
    this.signal=signal;this.settings=settings;this.handle=handle;
    this.reserved=new Set();this.dirs=new Map();this.files=[];this.downloads=[];
  }
  async init(){
    if(this.settings.destination==='folder'){
      if(!this.handle)throw Error('Папка недоступна. Выберите ZIP.');
      this.root=await newFolder(this.handle,this.title,this.signal);
      this.title=this.root.name;
      return;
    }
    if(this.handle){
      for await(const name of this.handle.keys()){this.signal.throwIfAborted();this.reserved.add(nameKey(name));}
    }
    const limit=this.settings.splitMiB?Math.floor(this.settings.splitMiB*1048576):Infinity;
    if(!(limit>=1048576&&limit<=4095*1048576)&&limit!==Infinity)throw Error('Лимит ZIP должен быть от 1 до 4095 МиБ.');
    this.zips=new VolumeWriter({limit,signal:this.signal,open:i=>this.open(i)});
  }
  async open(i){
    const suffix=this.settings.splitMiB?'-'+String(i).padStart(3,'0'):'';
    const filename=this.title+suffix+'.zip';
    if(this.handle){
      const {name,out,discard}=await openNew(this.handle,filename,this.reserved,this.signal);
      return {write:data=>out.write(data),close:async size=>{await out.close();this.files.push({name,size});},abort:discard};
    }
    const parts=[];
    // Blob references are retained by the browser, not converted into JS
    // arrays. For a large survey prefer writing to a selected directory.
    return {write:data=>{parts.push(data);},close:size=>{
      const blob=new Blob(parts,{type:'application/zip'});
      this.files.push({name:filename,size});this.downloads.push({name:filename,blob});parts.length=0;
    },abort:()=>{parts.length=0;}};
  }
  async put(path,blob,crc,reserved=this.reserved){
    this.signal.throwIfAborted();
    if(this.zips){
      await this.zips.add(this.title+'/'+path,blob,crc);
      return path;
    }
    const slash=path.lastIndexOf('/')+1;
    const prefix=path.slice(0,slash);
    if(!this.dirs.has(prefix)){
      let folder=this.root;
      for(const name of prefix.split('/').filter(Boolean))folder=await folder.getDirectoryHandle(name,{create:true});
      this.dirs.set(prefix,folder);
    }
    const {name}=await writeNew(this.dirs.get(prefix),path.slice(slash),reserved,this.signal,
      out=>blob.stream().pipeTo(out,{signal:this.signal}));
    return prefix+name;
  }
  async json(name,source){
    if(this.zips)return this.put(name,await jsonBlob(source));
    await writeNew(this.root,name,this.reserved,this.signal,async out=>{
      for await(const chunk of source){this.signal.throwIfAborted();await out.write(chunk);}
      this.signal.throwIfAborted();await out.close();
    });
  }
}

// The package traverses the same render graph as normal export. The metadata
// path below deliberately never allocates a renderer or opens an original.
export async function writePackage(owner,photos,context,settings,handle,progress){
  const signal=owner.controller.signal;
  const items=photos.map(p=>({...photoInput(p),sessionId:p.sessionId,association:p.association}));
  const destination=new Destination(settings.title,settings,signal,handle);
  const weight=settings.jsonOnly ? .16 : .94;
  try{
    const unread=settings.jsonOnly?[]:items.filter(needsExportRead);
    const initial=unread.length ? .04 : 0;
    if(!settings.jsonOnly)owner.pool=new WorkerPool(1,'Подготовка для 3D');
    for(let i=0;i<unread.length;i++){
      progress(initial*i/unread.length,'Чтение EXIF · '+(i+1)+' / '+unread.length);
      await completeExportInput(unread[i],owner.pool,signal);
    }
    const ctx=manifest(items,context,settings);
    const plan=planNames(items,settings),results=[];
    const options={mode:settings.mode,format:'jpeg',quality:settings.quality,longEdge:settings.longEdge,sharp:false,metadata:ctx.policy};
    const stage=count=>initial+(weight-initial)*count/items.length;
    await destination.init();
    for(let i=0;i<items.length;i++){
      signal.throwIfAborted();
      const p=items[i],job=plan[i];
      let out;
      if(settings.jsonOnly){
        const crop=settings.neutral?defaultCrop():p.state.crop;
        out=webGeometry(p.meta,crop,options.mode,undefined,options.longEdge);
      }else{
        const state=settings.neutral?defaults(p.meta):p.state;
        const payload={...p,state,options:{...options,capture:atExport(p,context,ctx.policy),archive:!!destination.zips}};
        out=await owner.pool.run('export',payload,{oninfo:e=>{
          if(e.phase==='tiles')progress(stage(i+.95*e.fraction),'Проявка · '+job.name);
        }});
        if(out.decoded)p.meta=out.decoded;
        signal.throwIfAborted();
        job.path=await destination.put(job.path,out.blob,out.crc,job.reserved);
        job.name=job.path.slice(job.folder.length);
      }
      results.push({name:job.name,path:job.path,width:out.w,height:out.h,crop:out.crop,size:out.size??null});
      owner.completed++;
      if(!settings.jsonOnly||i%256===0){
        progress(stage(i+1),settings.jsonOnly?'Расчёт геометрии':job.name);
        if(settings.jsonOnly)await new Promise(resolve=>setTimeout(resolve,0));
      }
    }
    progress(weight,'Запись JSON');
    const sidecar=(key,rows)=>jsonChunks(ctx.header,key,rows,null,signal);
    await destination.json('cameras.json',sidecar('cameras',ctx.cameras));
    await destination.json('groups.json',sidecar('groups',ctx.groups));
    if(ctx.metadata.trackIncluded)await destination.put('track.gpx',trackBlob(context.tracks));
    // Write the index last. A cancelled folder is never advertised as complete.
    await destination.json('metadata.json',metadataChunks(ctx,items,results,signal,
      f=>progress(weight+(.99-weight)*f,'Запись metadata.json')));
    signal.throwIfAborted();
    await destination.zips?.finish();
    progress(1,'Готово');
    return {results,files:destination.files,folder:destination.root?.name,downloads:destination.downloads,
      fragments:destination.zips?.fragments.length||0};
  }catch(err){
    await destination.zips?.abort().catch(()=>{});
    throw err;
  }finally{
    owner.pool?.close();owner.pool=null;
  }
}
