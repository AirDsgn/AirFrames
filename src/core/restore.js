// Read only AirFrames' own extracted fragment format. Do not extract ZIPs,
// follow paths found in JSON, overwrite an existing file or delete parts.
import {crc32} from './archive.js';
import {safeLeaf} from './names.js';
import {openNew} from './output.js';

const suffix='.afparts.json';
const mime=name=>name.endsWith('.jpg')?'image/jpeg':
  ['metadata.json','cameras.json','groups.json'].includes(name)?'application/json':
    name==='track.gpx'?'application/gpx+xml':null;
const pause=()=>new Promise(resolve=>setTimeout(resolve,0));

export async function partSets(source,signal,progress){
  const sets=[];
  let visited=0;
  const add=(name,prefix,get,folder)=>{
    const file=name.slice(0,-suffix.length);
    if(!safeLeaf(file)||!mime(file))throw Error('Неподдерживаемое имя файла в наборе фрагментов.');
    sets.push({name:file,path:prefix+file,get,folder});
  };
  const step=()=>{signal.throwIfAborted();if(++visited%256===0)progress?.(visited);};
  if(source.kind==='directory'){
    const walk=async(folder,prefix)=>{
      const get=async name=>(await folder.getFileHandle(name)).getFile();
      for await(const entry of folder.values()){
        step();
        if(entry.kind==='directory')await walk(entry,prefix+entry.name+'/');
        else if(entry.name.endsWith(suffix))add(entry.name,prefix,get,folder);
      }
    };
    await walk(source,'');
  }else{
    // webkitdirectory is a read-only fallback in browsers without a disk
    // picker. Index only the small set of descriptors and fragment handles.
    const files=new Map();
    for(const f of source){
      step();
      if(visited%2048===0)await pause();
      if(!f.name.endsWith(suffix)&&!/\.afpart-\d{5,6}$/.test(f.name))continue;
      const path=f.webkitRelativePath||f.name;
      if(files.has(path))throw Error('Дубликаты фрагментов. Выберите папку одной серии.');
      files.set(path,f);
      if(f.name.endsWith(suffix)){
        const prefix=path.slice(0,-f.name.length);
        add(f.name,prefix,name=>files.get(prefix+name),null);
      }
    }
  }
  signal.throwIfAborted();
  progress?.(visited);
  return sets;
}

async function read(set,name){
  try{
    const file=await set.get(name);
    if(file)return file;
  }catch(error){if(error.name!=='NotFoundError')throw error;}
  throw Error('Не найдена часть «'+name+'». Распакуйте все архивы серии в общую папку.');
}

export async function restoreFile(set,signal,progress=()=>{}){
  signal.throwIfAborted();
  const {name,folder}=set;
  const file=await read(set,name+suffix);
  const invalid=()=>Error('Не удалось проверить описание фрагментов «'+name+'».');
  if(file.size>8192||!safeLeaf(name)||!mime(name))throw invalid();
  let doc;
  try{doc=JSON.parse(await file.text());}catch{throw invalid();}
  if(typeof doc?.name!=='string'||doc.name.split('/').some(s=>!safeLeaf(s))||
    doc.name.split('/').at(-1).normalize('NFC')!==name.normalize('NFC')||
    !Number.isInteger(doc.parts)||doc.parts<2||doc.parts>100000||
    !Number.isSafeInteger(doc.bytes)||doc.bytes<doc.parts||
    !Number.isInteger(doc.crc32)||doc.crc32<0||doc.crc32>0xffffffff)throw invalid();
  if(folder){
    // Never assume an already present result is a complete file from this
    // series. Leave it alone, even when the bytes are different.
    try{
      const existing=await (await folder.getFileHandle(name)).getFile();
      if(existing.size===doc.bytes&&await crc32(existing,signal)===doc.crc32)return {existing:true};
      throw Error('Файл с этим именем уже существует и отличается от оригинала. Он сохранён.');
    }catch(e){if(e.name!=='NotFoundError')throw e;}
  }
  let size=0;
  const parts=[];
  for(let i=1;i<=doc.parts;i++){
    signal.throwIfAborted();
    const part=await read(set,name+'.afpart-'+String(i).padStart(5,'0'));
    size+=part.size;
    if(!part.size||size>doc.bytes)throw invalid();
    parts.push(part);
    if(i%256===0)await pause();
  }
  if(size!==doc.bytes)throw Error('Размер собранного файла не совпал с описанием.');
  const blob=new Blob(parts,{type:mime(name)});
  let checked=0;
  const crc=await crc32(blob,signal,n=>{
    checked+=n;
    progress(checked/doc.bytes*(folder ? .8 : 1));
  });
  if(crc!==doc.crc32)throw Error('Фрагменты повреждены. Контрольная сумма CRC32 не совпала.');
  signal.throwIfAborted();
  if(!folder)return {blob};
  // Do not create the destination until validation is complete. openNew()
  // repeats the existence check and reserves a unique writer on the disk.
  const output=await openNew(folder,name,new Set(),signal);
  try{
    if(output.name!==name)throw Error('В папке уже появился файл с этим именем.');
    await blob.stream().pipeTo(output.out,{signal});
    progress(1);
    return {written:true};
  }catch(e){await output.discard();throw e;}
}
