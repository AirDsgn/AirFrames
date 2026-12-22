import {nameKey,titleStem} from './names.js';

// Recheck at creation time. A second export or another application may
// have created a file since the directory was enumerated.
export async function openNew(folder,wanted,reserved,signal) {
  let name=wanted;
  const end=name.lastIndexOf('.'),stem=name.slice(0,end),ext=name.slice(end);
  for(let i=2;;){
    signal.throwIfAborted();
    try{await folder.getFileHandle(name);}
    catch(err){
      if(err.name==='NotFoundError')break;
      if(err.name!=='TypeMismatchError')throw err;
    }
    do{name=stem+' ('+(i++)+')'+ext;}while(reserved.has(nameKey(name)));
    reserved.add(nameKey(name));
  }
  signal.throwIfAborted();
  const handle=await folder.getFileHandle(name,{create:true});
  let out;
  const discard=async()=>{
    await out?.abort().catch(()=>{});
    try{
      const file=await handle.getFile();
      if(file.size===0&&await (await folder.getFileHandle(name)).isSameEntry(handle))
        await folder.removeEntry(name);
    }catch{}
  };
  try {
    if((await handle.getFile()).size)throw new Error('Файл с таким именем уже появился в папке');
    out=await handle.createWritable({mode:'exclusive'});
    signal.throwIfAborted();
    reserved.add(nameKey(name));
    return {name,out,discard};
  } catch(e) {
    await discard();
    throw e;
  }
}

export async function writeNew(folder,wanted,reserved,signal,write){
  const {name,out,discard}=await openNew(folder,wanted,reserved,signal);
  try{return {name,result:await write(out)};}
  catch(err){await discard();throw err;}
}

// Never merge an export into a previous photo package or an original directory.
export async function newFolder(parent,title,signal){
  const root=titleStem(title),seen=new Set();
  for await(const name of parent.keys()){signal.throwIfAborted();seen.add(nameKey(name));}
  for(let i=1;;i++){
    signal.throwIfAborted();
    const name=i===1?root:root+' ('+i+')';
    if(seen.has(nameKey(name)))continue;
    try{await parent.getDirectoryHandle(name);}
    catch(err){
      if(err.name==='TypeMismatchError')continue;
      if(err.name!=='NotFoundError')throw err;
      return parent.getDirectoryHandle(name,{create:true});
    }
  }
}
