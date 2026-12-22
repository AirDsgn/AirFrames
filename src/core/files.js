import {supported,fileTypes} from '../engine/decode.js';

export const accepts=[...fileTypes,'gpx'].map(e=>'.'+e).join(',');
async function scan(handle,list,task) {
  task?.check(list.length);
  if(handle.kind==='file'){
    if(supported(handle)||/\.(xmp|gpx)$/i.test(handle.name)) list.push(await handle.getFile());
  } else {
    for await(const entry of handle.values()) await scan(entry,list,task);
  }
}
async function legacyScan(entry,list,task) {
  if(!entry)return;
  task?.check(list.length);
  if(entry.isFile) {
    if(supported(entry)||/\.(xmp|gpx)$/i.test(entry.name)) list.push(await new Promise((resolve,reject)=>{entry.file(resolve,reject);}));
    return;
  }
  const reader=entry.createReader();
  while(true){
    const items=await new Promise((resolve,reject)=>{reader.readEntries(resolve,reject);});
    if(!items.length)break;
    for(const item of items)await legacyScan(item,list,task);
  }
}
const collator=new Intl.Collator('ru',{numeric:true});
const ordered=list=>list.sort((a,b)=>collator.compare(a.name,b.name));
export async function pickFolder(task) {
  const dir=await window.showDirectoryPicker({mode:'read',id:'AirFramesImport'});
  const files=[];await scan(dir,files,task);
  return {files:ordered(files),name:dir.name};
}
export async function dropFiles(dt,task) {
  const items=Array.from(dt.items).filter(i=>i.kind==='file');
  // All handles must be obtained before returning control to the event loop.
  const plain=[...dt.files];
  const entries=items.map(item=>item.webkitGetAsEntry?.());
  const requests=items.map(item=>item.getAsFileSystemHandle?.().catch(()=>null));
  const handles=await Promise.all(requests);
  const files=[];
  if(handles.length&&handles.every(Boolean)) for(const h of handles)await scan(h,files,task);
  else if(entries.some(Boolean)) for(const e of entries)await legacyScan(e,files,task);
  else files.push(...plain);
  const first=handles[0]||entries[0];
  return {files:ordered(files),name:first?.kind==='directory'||first?.isDirectory?first.name:null};
}
export const isImage=supported;
