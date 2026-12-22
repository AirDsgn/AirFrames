// Linked originals are read-only. Persist one directory handle per root, not
// thousands of file handles or machine-specific absolute paths.
export async function referencedFile(directory,path,size,lastModified){
  if(!directory||!Array.isArray(path)||!path.length)throw Error('Подключите папку в меню проекта → Доступ к оригиналам.');
  let file;
  try{
    let folder=directory;
    for(const name of path.slice(0,-1))folder=await folder.getDirectoryHandle(name);
    file=await (await folder.getFileHandle(path.at(-1))).getFile();
  }catch(e){
    if(e.name==='NotAllowedError'||e.name==='SecurityError')throw Error('Подтвердите чтение папки в меню проекта → Доступ к оригиналам.');
    if(e.name==='NotFoundError')throw Error('Оригинал не найден. Проверьте файл и путь в подключённой папке.');
    throw e;
  }
  if(size!=null&&file.size!==size||lastModified!=null&&file.lastModified!==lastModified)
    throw Error('Оригинал изменён на диске. Импортируйте его отдельно, чтобы сохранить прежние правки.');
  return file;
}
export function attachSources(photos,folders){
  const byId=new Map(folders.map(f=>[f.id,f.handle]));
  for(const p of photos)if(p.folderId)p.sourceHandle=byId.get(p.folderId);
}
