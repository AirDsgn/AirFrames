export class WorkerPool {
  constructor(count,label) {
    this.label=label;this.next=0;this.queue=[];this.workers=[];
    this.count=count;
  }
  makeSlot() {
    const worker=new Worker(new URL('../workers/develop.js',import.meta.url),{type:'module',name:this.label+' '+(this.workers.length+1)});
    const slot={worker,task:null};
    worker.onmessage=({data})=>{
      const task=slot.task;
      if(data.seq!==task?.seq){data.value?.bitmap?.close();return;}
      if(data.info) {task.oninfo?.(data.info);return;}
      slot.task=null;
      if(data.error) task.reject(Object.assign(new Error(data.error),{name:data.name||'Error'}));
      else task.resolve(data.value);
      this.pump();
    };
    worker.onerror=e=>{
      e.preventDefault();
      this.remove(slot,new Error(e.message||'Сбой рабочего потока'));
      this.pump();
    };
    this.workers.push(slot);
    return slot;
  }
  limit(count) {
    this.count=Math.max(1,Math.min(this.count,count));
    for(const slot of [...this.workers]){
      if(!slot.task&&this.workers.length>this.count)this.remove(slot);
    }
  }
  remove(slot,error) {
    if(!this.workers.includes(slot))return;
    clearTimeout(slot.timer);
    slot.task?.reject(error);
    slot.worker.terminate();
    this.workers.splice(this.workers.indexOf(slot),1);
  }
  run(kind,payload,{oninfo,key,priority=0,transfer=[]}={}) {
    // Different split positions and strengths reuse the same inference. A new
    // frame, model or magnifier position supersedes the old tensor work.
    const neural=kind==='render'&&payload.state.neural.engine==='onnx';
    const reuse=neural?JSON.stringify([payload.id,payload.w,payload.h,payload.rect,payload.state.crop,payload.state.neural]):null;
    if(key) this.cancelPending(key,reuse);
    const stop=key&&(neural||kind==='presets'||kind==='index')&&typeof SharedArrayBuffer!=='undefined'
      ?new Int32Array(new SharedArrayBuffer(4)):null;
    return new Promise((resolve,reject)=>{
      this.queue.push({seq:++this.next,kind,payload,oninfo,key,priority,resolve,reject,transfer,stop,reuse});
      this.queue.sort((a,b)=>b.priority-a.priority);
      this.pump();
    });
  }
  pump() {
    if(this.workers.length>this.count)this.limit(this.count);
    while(this.queue.length) {
      const slot=this.workers.find(t=>!t.task)||(this.workers.length<this.count?this.makeSlot():null);
      if(!slot) return;
      clearTimeout(slot.timer);
      const {seq,kind,payload,transfer,stop}=slot.task=this.queue.shift();
      try{slot.worker.postMessage({seq,kind,payload,stop},transfer);}
      catch(error){slot.task.reject(error);slot.task=null;}
    }
    if(this.label!=='Просмотр') for(const slot of this.workers) if(!slot.task) {
      clearTimeout(slot.timer);
      slot.timer=setTimeout(()=>this.remove(slot),30000);
    }
  }
  cancelPending(key,reuse=null) {
    for(const {task} of this.workers)if(task?.stop&&task.key===key&&(!reuse||reuse!==task.reuse))
      Atomics.store(task.stop,0,1);
    this.queue=this.queue.filter(task=>{
      if(task.key!==key) return true;
      task.reject(new DOMException('Заменено новым запросом','AbortError'));return false;
    });
  }
  cancelTasks(){
    const keys=new Set(this.queue.map(t=>t.key));
    for(const {task} of this.workers)if(task)keys.add(task.key);
    for(const key of keys)this.cancelPending(key);
  }
  close() {
    const reason=new DOMException('Обработка остановлена','AbortError');
    for(const t of this.queue) t.reject(reason);
    this.queue=[];
    for(const slot of [...this.workers]) this.remove(slot,reason);
  }
  get busy() {return this.queue.length+this.workers.filter(w=>w.task).length;}
}
export const parallelism=Math.max(1,Math.min(3,Math.floor((navigator.hardwareConcurrency||4)/2),Math.floor((navigator.deviceMemory||4)/2)));
// A third in-flight RAW can be useful on many-core laptops. Keep the
// two-worker ceiling for unknown hardware, large frames and heavy edits.
export function batchParallelism(items,compact){
  if(parallelism>=3&&navigator.hardwareConcurrency>=8&&navigator.deviceMemory>=8&&
     items.length>=3&&items.every(compact))return 3;
  return Math.min(parallelism,2);
}
export const preview=new WorkerPool(1,'Просмотр');
export const indexing=new WorkerPool(parallelism,'Каталог');
export const photoInput=p=>({id:p.id,name:p.originalName||p.name,displayName:p.name,state:p.state,meta:p.meta,
  ...(p.folderId?{folderId:p.folderId,sourceHandle:p.sourceHandle,sourcePath:p.sourcePath,sourceModified:p.sourceModified}:{})});
