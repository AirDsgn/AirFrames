// Catalog descriptors live in IDB. Originals, linear preview caches and model files live in OPFS.
const stores=['projects','photos','history','presets','models','preferences','cleanup','routes','ingest','folders'];
const request=req=>new Promise((resolve,reject)=>{
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(req.error);
});
export class Catalog {
  async open() {
    const req=indexedDB.open('airframes-local',3);
    req.onupgradeneeded=()=>{
      for(const name of stores) {
        if(req.result.objectStoreNames.contains(name))continue;
        const store=req.result.createObjectStore(name,{keyPath:'id'});
        if(['photos','routes','ingest','folders'].includes(name))store.createIndex('project','project');
      }
      const photos=req.transaction.objectStore('photos');
      if(!photos.indexNames.contains('projectPage'))photos.createIndex('projectPage',['project','id']);
    };
    req.onblocked=()=>this.onblocked?.();
    this.db=await request(req);
    this.db.onversionchange=()=>this.db.close();
    this.root=await navigator.storage.getDirectory();
    this.originals=await this.root.getDirectoryHandle('originals',{create:true});
    this.proxies=await this.root.getDirectoryHandle('linear',{create:true});
    this.models=await this.root.getDirectoryHandle('models',{create:true});
    const queued=await this.all('cleanup');
    this.resuming=this.finishRemoval(queued.map(row=>row.id));
    return this;
  }
  get(table,id) {return request(this.db.transaction(table).objectStore(table).get(id));}
  all(table) {return request(this.db.transaction(table).objectStore(table).getAll());}
  related(table,id,keys=false){
    const index=this.db.transaction(table).objectStore(table).index('project');
    return request(keys?index.getAllKeys(id):index.getAll(id));
  }
  async list(id,progress){
    // Read descriptors in bounded batches. Decoding a single multi-thousand
    // row getAll result monopolises the renderer even when thumbnails are Blobs.
    const rows=[];
    let from=[id];
    for(;;){
      const range=IDBKeyRange.bound(from,[id,[]],from.length>1,true);
      const index=this.db.transaction('photos').objectStore('photos').index('projectPage');
      const page=await request(index.getAll(range,384));
      rows.push(...page);
      progress?.(rows.length);
      if(page.length<384)return rows;
      from=[id,page.at(-1).id];
    }
  }
  async write(upserts={},removals={}) {
    const keys=[...new Set([...Object.keys(upserts),...Object.keys(removals)])];
    if(!keys.length) return;
    const tx=this.db.transaction(keys,'readwrite');
    let failure;
    const done=new Promise((resolve,reject)=>{
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(failure||tx.error||new Error('Запись каталога прервана'));
    });
    // Queue a bounded number of structured clones at a time. An IDB
    // success callback runs while this same transaction is active, so a
    // late invalid row still rolls back the entire edit including history.
    function* requests(){
      for(const [table,values] of Object.entries(upserts)){
        const store=tx.objectStore(table);
        for(const item of values)yield store.put(item);
      }
      for(const [table,ids] of Object.entries(removals)){
        const store=tx.objectStore(table);
        for(const id of ids)yield store.delete(id);
      }
    }
    const next=requests();
    function batch(){
      try{
        let item;
        for(let i=0;i<128;i++){
          item=next.next();
          if(item.done)return;
        }
        item.value.onsuccess=batch;
      }catch(error){failure=error;tx.abort();}
    }
    batch();
    return done;
  }
  async store(id,blob,dir=this.originals) {
    const handle=await dir.getFileHandle(id,{create:true});
    let stream;
    try {stream=await handle.createWritable();await stream.write(blob);await stream.close();}
    catch(error) {
      await stream?.abort().catch(()=>{});
      // OPFS commits a replacement only on close. A failed re-import must not erase a cached model.
      if(dir===this.originals)await dir.removeEntry(id).catch(()=>{});
      throw error;
    }
  }
  async original(id) {
    const handle=await this.originals.getFileHandle(id);
    return handle.getFile();
  }
  async removePhotoFiles(ids) {
    for(const id of ids) {
      for(const dir of [this.originals,this.proxies]){
        try{await dir.removeEntry(id);}
        catch(e){if(e.name!=='NotFoundError') throw e;}
      }
    }
  }
  commitCover(projectId,photoId,revision,thumb) {
    // A worker may finish after a second edit, a new cover, a rename,
    // or deletion. Read the latest pair and patch only the generated pixels
    // in a single transaction, never a stale snapshot of the project.
    const tx=this.db.transaction(['projects','photos'],'readwrite');
    const projects=tx.objectStore('projects'),photos=tx.objectStore('photos');
    const p=projects.get(projectId),f=photos.get(photoId);
    return new Promise((resolve,reject)=>{
      let loaded=0,updated=false;
      tx.onabort=()=>reject(tx.error||new Error('Не удалось обновить обложку проекта'));
      tx.oncomplete=()=>resolve(updated);
      p.onsuccess=f.onsuccess=()=>{
        if(++loaded!==2)return;
        const project=p.result,photo=f.result;
        if(!photo||!project||photo.project!==projectId||photo.revision!==revision||
           project.coverId!==photoId||project.coverRevision!==revision)return;
        Object.assign(photo,{thumb,thumbRevision:revision});
        Object.assign(project,{cover:thumb,coverDrawn:revision});
        photos.put(photo);projects.put(project);updated=true;
      };
    });
  }
  // IndexedDB and OPFS have no shared transaction. Only a committed
  // deletion can authorize the second step, and only for these exact IDs.
  removeRecords(ids,upserts={},removals={}) {
    return this.write({...upserts,cleanup:ids.map(id=>({id}))},{...removals,photos:ids});
  }
  async finishRemoval(ids) {
    if(!ids.length)return 0;
    const done=[];
    for(const id of ids) {
      try {await this.removePhotoFiles([id]);done.push(id);}
      catch { /* File is in use. Its durable cleanup entry stays for the next launch. */ }
    }
    if(done.length) {
      try {await this.write({},{cleanup:done});}
      catch {return ids.length;}
    }
    return ids.length-done.length;
  }
  async deleteProject(id) {
    const [photoIds,routes,ingest,folders]=await Promise.all(['photos','routes','ingest','folders'].map(k=>this.related(k,id,true)));
    const ids=[...new Set([...photoIds,...ingest])];
    await this.removeRecords(ids,{},{history:[id],projects:[id],routes,ingest,folders});
    return this.finishRemoval(ids);
  }
  async cacheModel(file,verify) {
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()));
    const id=Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('')+'.onnx';
    const schema=await verify(id,file);
    const model={id,name:file.name.replace(/\.onnx$/i,''),size:file.size,schema};
    let existing;
    try {existing=await (await this.models.getFileHandle(id)).getFile();}
    catch(error){if(error.name!=='NotFoundError')throw error;}
    let matches=false;
    if(existing?.size===file.size){
      const cached=new Uint8Array(await crypto.subtle.digest('SHA-256',await existing.arrayBuffer()));
      matches=cached.every((n,i)=>n===digest[i]);
    }
    try{
      if(!matches)await this.store(id,file,this.models);
      await this.write({models:[model]});
    }catch(error){
      if(!existing)await this.models.removeEntry(id).catch(()=>{});
      throw error;
    }
    return model;
  }
}
export class SaveQueue {
  constructor(catalog,onstatus) {
    this.catalog=catalog;this.onstatus=onstatus;this.pending=new Map();
    this.tail=Promise.resolve();this.writes=0;this.failed=false;this.latest=new Map();
  }
  put(table,...values){
    this.putList(table,values);
  }
  putList(table,values){
    if(!this.pending.has(table)) this.pending.set(table,new Map());
    const entries=this.pending.get(table);
    for(const value of values) entries.set(value.id,value);
    this.onstatus('writing');
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.flush().catch(()=>{}),185);
  }
  flush() {
    clearTimeout(this.timer);
    if(!this.pending.size) return this.tail;
    const data={};
    for(const [name,m] of this.pending){
      const rows=[...m.values()];
      // cleanPhoto has already detached each row from the mutable card.
      // Its state, metadata, tile and associations are replaced on edit.
      // Cloning all nested LUTs and thumbnails at once doubles peak memory.
      if(name==='photos')data[name]=rows;
      else if(name==='history')data[name]=rows.map(h=>({...h,past:h.past.slice(),future:h.future.slice()}));
      else data[name]=structuredClone(rows);
    }
    this.pending.clear();
    // Each flush has its own snapshot. An older failed write cannot overwrite
    // a newer gesture which has already been queued for the same record.
    for(const [name,values] of Object.entries(data))
      for(const value of values)this.latest.set(name+'/'+value.id,value);
    this.writes++;
    this.tail=this.tail.catch(()=>{}).then(async()=>{
      try {
        await this.catalog.write(data);
        if(!this.pending.size)this.failed=false;
      } catch(error){
        this.failed=true;
        for(const [name,values] of Object.entries(data)) {
          for(const value of values){
            if(this.latest.get(name+'/'+value.id)!==value)continue;
            if(!this.pending.has(name))this.pending.set(name,new Map());
            const m=this.pending.get(name);
            if(!m.has(value.id))m.set(value.id,value);
          }
        }
        this.onstatus('error',error.message);
        throw error;
      } finally {
        for(const [name,values] of Object.entries(data))for(const value of values){
          const key=name+'/'+value.id;
          if(this.latest.get(key)===value)this.latest.delete(key);
        }
        if(!--this.writes&&!this.pending.size&&!this.failed) this.onstatus('saved');
      }
    });
    return this.tail;
  }
}
export const newProject=name=>({id:crypto.randomUUID(),name,created:Date.now(),modified:Date.now(),count:0,
  view:{x:0,y:0,z:1,fit:true},cover:null,pinned:false});
export const cleanPhoto=p=>{
  const {file,pending,error,live,sourceHandle,processing,draft,...saved}=p;
  return saved;
};
