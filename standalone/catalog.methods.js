  // IndexedDB persists independent blobs and the descriptor tables in one database.
  // Stream local File contents into independent storage before commit. A reference
  // to a path chosen in the importer would break as soon as that file was moved.
  async store(id,file,space='originals'){
    const blob=file instanceof File
      ? await new Response(file.stream(),{headers:{'Content-Type':file.type||'application/octet-stream'}}).blob()
      : file;
    if(!blob || blob.size!==file.size)throw new Error('Не удалось целиком скопировать файл в каталог');
    await this.write({files:[{id:space+'/'+id,blob}]});
  }
  async binary(space,id){
    const row=await this.get('files',space+'/'+id);
    if(!row?.blob)throw new DOMException('В локальном каталоге нет файла '+id,'NotFoundError');
    return row.blob;
  }
  original(id){return this.binary('originals',id);}
  async removePhotoFiles(ids){
    if(ids.length)await this.write({},{files:ids.flatMap(id=>['originals/'+id,'linear/'+id])});
  }
