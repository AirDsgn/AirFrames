// Catalog descriptors live in IDB. Originals, linear preview caches and model files live in OPFS.
const stores=['projects','photos','photoData','history','presets','models','preferences','cleanup','routes','ingest','folders'];
const request=req=>new Promise((resolve,reject)=>{
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(req.error);
});
export class Catalog {
  async open() {
    const req=indexedDB.open('airframes-local',4);
    this.thumbnails=new Map();
    req.onupgradeneeded=()=>{
      for(const name of stores) {
        if(req.result.objectStoreNames.contains(name))continue;
        const store=req.result.createObjectStore(name,{keyPath:'id'});
        if(['photos','photoData','routes','ingest','folders'].includes(name))store.createIndex('project','project');
      }
      for(const name of ['photos','photoData']){
        const photos=req.transaction.objectStore(name);
        if(!photos.indexNames.contains('projectPage'))photos.createIndex('projectPage',['project','id']);
      }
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
  // The original photos store owns one thumbnail per ID. A legacy row also
  // contains its descriptor. On its first edit the separate descriptor wins
  // without having to rewrite even one Blob during a database upgrade.
  remember(id,project,thumb){
    if(thumb instanceof Blob)this.thumbnails.set(id,{project,ref:new WeakRef(thumb)});
    else this.thumbnails.delete(id);
  }
  async readPhotos(read,one=false){
    const tx=this.db.transaction(['photos','photoData']);
    const [base,latest]=await Promise.all(['photos','photoData'].map(name=>request(read(tx.objectStore(name)))));
    const combine=(row,data)=>{
      if(!row)return;
      if(!one||!this.thumbnails.has(row.id))this.remember(row.id,row.project,row.thumb);
      if(!data)return row;
      if(data.project!==row.project)throw Error('Неверный проект в записи фотографии.');
      data.thumb=row.thumb;
      return data;
    };
    if(one)return combine(base,latest);
    // Both indexes have the same bounds and order. A descriptor is always
    // written with its owner. Pre-upgrade rows can only omit descriptors.
    const entries=new Map(latest.map(p=>[p.id,p]));
    return base.map(p=>combine(p,entries.get(p.id)));
  }
  get(table,id) {
    if(table==='photos')return this.readPhotos(s=>s.get(id),true);
    return request(this.db.transaction(table).objectStore(table).get(id));
  }
  all(table) {
    if(table==='photos')return this.readPhotos(s=>s.getAll());
    return request(this.db.transaction(table).objectStore(table).getAll());
  }
  related(table,id,keys=false){
    if(table==='photos'&&!keys)return this.readPhotos(s=>s.index('project').getAll(id));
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
      const page=await this.readPhotos(s=>s.index('projectPage').getAll(range,384));
      rows.push(...page);
      progress?.(rows.length);
      if(page.length<384)return rows;
      from=[id,page.at(-1).id];
    }
  }
  async write(upserts={},removals={}) {
    const keys=[...new Set([...Object.keys(upserts),...Object.keys(removals)])];
    if(!keys.length) return;
    const tx=this.db.transaction(keys.includes('photos')?[...keys,'photoData']:keys,'readwrite');
    const thumbnails=this.thumbnails,changed=[];
    let failure;
    const done=new Promise((resolve,reject)=>{
      tx.oncomplete=()=>{
        if(failure){reject(failure);return;}
        for(const {id,project,thumb} of changed)this.remember(id,project,thumb);
        for(const id of removals.photos||[])this.thumbnails.delete(id);
        resolve();
      };
      tx.onabort=()=>reject(failure||tx.error||new Error('Запись каталога прервана'));
    });
    // Queue a bounded number of structured clones at a time. An IDB
    // success callback runs while this same transaction is active, so a
    // late invalid row still rolls back the entire edit including history.
    function* requests(){
      for(const [table,values] of Object.entries(upserts)){
        const store=tx.objectStore(table);
        if(table!=='photos'){
          for(const item of values)yield store.put(item);
          continue;
        }
        const descriptors=tx.objectStore('photoData');
        for(const item of values){
          const {thumb,...data}=item;
          const known=thumbnails.get(data.id);
          // A 50k-frame rating must not enqueue 50k Blob copies in one
          // transaction. Weak references never pin a closed project's media.
          if(!known||known.project!==data.project||!thumb||known.ref.deref()!==thumb){
            const row={id:data.id,project:data.project,thumb};
            yield store.put(row);
            changed.push(row);
          }
          yield descriptors.put(data);
        }
      }
      for(const [table,ids] of Object.entries(removals)){
        const store=tx.objectStore(table);
        const descriptors=table==='photos'?tx.objectStore('photoData'):null;
        for(const id of ids){
          yield store.delete(id);
          if(descriptors)yield descriptors.delete(id);
        }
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
      }catch(error){
        failure=error;
        // An external abort can happen between the thumbnail and descriptor
        // requests, including in a later batch. abort() then throws a second
        // InvalidStateError. Always return the original completion promise,
        // so callers observe exactly one rejection and wait for rollback.
        try{tx.abort();}
        catch(abortError){
          if(abortError.name==='InvalidStateError'){
            if(error.name==='TransactionInactiveError'||error.name==='InvalidStateError')
              failure=new Error('Запись каталога прервана. Изменения не применены.');
          }else failure=abortError;
        }
      }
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
  // The loopback host can see the usual profile volume. storage.estimate()
  // alone can report a fixed 10 GiB available even on a nearly full disk.
  async profileSpace(){
    if(!['localhost','127.0.0.1','[::1]'].includes(location.hostname))return null;
    try{
      const res=await fetch('/',{method:'HEAD',mode:'same-origin',cache:'no-store',
        headers:{'X-AirFrames-Space':'1'},signal:AbortSignal.timeout(1500)});
      const hint=res.headers.get('X-AirFrames-Free-MiB');
      if(res.ok&&hint&&/^\d+$/.test(hint))return Number(hint)*1024**2;
    }catch{/* A static host may not implement disk hints. */}
    return null;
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
    const tx=this.db.transaction(['projects','photos','photoData'],'readwrite');
    const projects=tx.objectStore('projects'),photos=tx.objectStore('photos'),descriptors=tx.objectStore('photoData');
    const p=projects.get(projectId),f=photos.get(photoId),d=descriptors.get(photoId);
    return new Promise((resolve,reject)=>{
      let loaded=0,updated=false;
      tx.onabort=()=>reject(tx.error||new Error('Не удалось обновить обложку проекта'));
      tx.oncomplete=()=>{
        if(updated)this.remember(photoId,projectId,thumb);
        resolve(updated);
      };
      p.onsuccess=f.onsuccess=d.onsuccess=()=>{
        if(++loaded!==3)return;
        const project=p.result,photo=d.result||f.result;
        if(!f.result||!project||photo.project!==projectId||photo.revision!==revision||
           project.coverId!==photoId||project.coverRevision!==revision)return;
        delete photo.thumb;
        photo.thumbRevision=revision;
        Object.assign(project,{cover:thumb,coverDrawn:revision});
        photos.put({id:photoId,project:projectId,thumb});descriptors.put(photo);projects.put(project);updated=true;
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
