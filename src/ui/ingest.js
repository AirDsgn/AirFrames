import {defaults} from '../core/settings.js';
import {refreshHardware,planBatch,startStats,addStats,finishStats,checkPressure} from '../core/acceleration.js';
import {cleanPhoto} from '../core/storage.js';
import {importSpace} from '../core/import-space.js';
import {maxProxyBytes,proxyBytes} from '../engine/proxy-data.js';
import {WorkerPool,batchParallelism} from '../core/pool.js';
import {referencedFile} from '../core/references.js';
import {button,bytes,escape,explain,modal,notify,plural,duration} from './common.js';

const label=id=>'airframes-ingest/'+id;
const cancelled=()=>new DOMException('Остановлено','AbortError');
const frame=()=>new Promise(resolve=>{
  const timer=setTimeout(resolve,60);
  if(!document.hidden)requestAnimationFrame(()=>{clearTimeout(timer);resolve();});
});

async function capacity(app,job,files){
  const [info,profile]=await Promise.all([
    navigator.storage?.estimate?.().catch(()=>null),app.db.profileSpace?.()
  ]);
  let reserved=0;
  for(const other of app.imports.values())reserved+=other.reserved||0;
  const total=files.reduce((sum,file)=>sum+file.size,0);
  const plan=importSpace(total,files.length,info,profile,reserved);
  if(total>plan.available){
    const limit=plan.volumeLimited?'На диске профиля с резервом для браузера доступно ':'В каталоге свободно ';
    throw Error(limit+bytes(plan.available)+', для оригиналов нужно '+bytes(total)+
      (window.showDirectoryPicker?'. Освободите место или подключите папку без копирования.':'. Освободите место или импортируйте часть серии.'));
  }
  job.reserved=total+plan.cache;
  return plan.cache;
}

export async function recoverImports(app,rows){
  if(!rows?.length||!app.project)return;
  const project=app.project;
  async function recover(){
    if(project!==app.project)return;
    const complete=[],stale=[],incomplete=[];
    for(const row of rows){
      const record=await app.db.get('ingest',row.id);
      if(!record)continue;
      if(app.byId(row.id)||await app.db.get('photos',row.id)){stale.push(row.id);continue;}
      try{
        const file=await app.db.original(row.id);
        if(row.size===file.size&&file.size>0)complete.push({name:row.originalName,file,row});
        else incomplete.push(row.id);
      }catch(e){if(e.name==='NotFoundError')incomplete.push(row.id);else throw e;}
    }
    // Only unpublished, demonstrably incomplete local copies are discarded.
    if(stale.length)await app.db.write({},{ingest:stale});
    if(incomplete.length){
      await app.db.removeRecords(incomplete,{},{ingest:incomplete});
      await app.db.finishRemoval(incomplete);
    }
    if(project!==app.project)return;
    if(complete.length)await runImport(app,complete,null,{resume:true});
    if(incomplete.length)notify('Копирование прервалось · '+plural(incomplete.length)+'. Добавьте эти исходники снова.','info',7500);
  }
  // The journal may belong to a second live tab. Never consume another
  // tab's in-flight file. In old browsers only recover aged records.
  if(navigator.locks)return navigator.locks.request(label(project.id),{ifAvailable:true},lock=>lock?recover():undefined);
  rows=rows.filter(row=>Date.now()-row.created>24*3600000);
  if(rows.length)await recover();
}
export async function ingest(app,images,folderName,options={}){
  const project=app.project;
  const start=()=>project===app.project?runImport(app,images,folderName,options):undefined;
  if(navigator.locks)return navigator.locks.request(label(project.id),{mode:'shared'},start);
  return start();
}

async function runImport(app,images,folderName,{folder,resume=false}){
  const project=app.project;
  const id=crypto.randomUUID();
  const job={id,title:resume?'Восстановление':folder?'Подключение':'Импорт',total:images.length,
    done:0,progress:0,cancelled:false,errors:[],note:'Подготовка файлов'};
  const started=performance.now();
  const seconds=()=>Math.max(.001,(performance.now()-started)/1000);
  const speed=n=>n.toFixed(2).replace('.',',')+' фото/с';
  let warning='';
  function updateTime(){
    if(!job.cancelled){
      const t=seconds(),fps=job.done/t;
      job.note=(job.done?speed(fps)+' · осталось '+duration((job.total-job.done)/fps):
        'Чтение файлов · '+duration(t))+warning;
    }
    app.showJobs();
  }
  app.imports.set(id,job);app.showJobs();
  const timer=setInterval(updateTime,1000);
  job.cancel=()=>{job.cancelled=true;};
  const profile=await refreshHardware(app);
  const compact=file=>/\.dng$/i.test(file.name)&&file.size<=52*1024**2;
  const plan=planBatch(profile,'import',images.length,batchParallelism(images,compact),
    0,images.every(compact),app.exporter.busy||app.imports.size>1);
  const {count}=plan;
  const stats=startStats(plan);
  app.liveImport=stats;
  const pool=new WorkerPool(count,'Индексация'),drafts=new WorkerPool(1,'Миниатюры');
  // A worker can be closing an OPFS writable. Let that write settle
  // before removal, otherwise a late cache file can outlive its photo.
  job.cancel=()=>{
    job.cancelled=true;job.note='Завершаем запись и очистку…';
    pool.cancelTasks();drafts.close();app.showJobs();
  };
  let added=[],accepted=0,pendingCards,ready=false,time;
  try{
    let cache=folder||resume?Infinity:await capacity(app,job,images);
    if(job.cancelled)return;
    if(!resume){
      if(app.page==='detail')app.exitDetail();
      app.board.clearFilter();
      app.select([]);
    }
    const order=app.photos.reduce((n,p)=>Math.max(n,p.order+1),0);
    const sessionLabel=[folderName,new Date().toLocaleString('ru')].filter(Boolean).join(' · ');
    const pending=defaults();
    added=images.map((file,i)=>({
      id:file.row?.id||crypto.randomUUID(),project:project.id,name:file.name,originalName:file.name,
      sessionId:file.row?.sessionId||(folder&&file.sessionId)||id,
      sessionLabel:file.row?.sessionLabel||(folder&&file.sessionLabel)||sessionLabel,
      order:file.row?.order??(order+i),pending:true,revision:0,x:file.row?.x||0,y:file.row?.y||0,
      thumbRevision:0,rating:0,flag:0,collections:[],meta:null,state:pending,
      ...(folder?{folderId:folder.id,sourceHandle:folder.handle,sourcePath:file.path}:{})
    }));
    const previous=app.photos.length?app.board.importBounds(app.photos):null;
    app.survey.invalidate();
    for(const p of added){app.index.set(p.id,p);app.photos.push(p);app.board.add(p);}
    if(resume)app.photos.sort((a,b)=>a.order-b.order);
    const arrange=()=>{
      if(resume){if(project.view.fit)app.board.fit(false);return;}
      if(!previous){app.board.align(false);return;}
      const cols=Math.max(1,Math.ceil(Math.sqrt(added.length)));
      for(let i=0;i<added.length;i++){
        const p=added[i];if(!app.byId(p.id))continue;
        p.x=previous.x+(i%cols)*397;p.y=previous.y+previous.h+28+Math.floor(i/cols)*331;
        app.board.update(p);
      }
      app.board.fit(false);
    };
    arrange();app.board.tools();app.headerState();app.showJobs();app.saveState('writing');ready=true;
    const queue=added.map((_,i)=>i);
    let cursor=0,last=0;
    job.promote=key=>{
      const i=added.findIndex(p=>p.id===key);
      if(i<0)return false;
      const at=queue.indexOf(i,cursor);
      if(at>cursor)queue.splice(cursor,0,...queue.splice(at,1));
      return true;
    };
    async function previews(){
      if(folder||resume)return;
      for(let i=0;i<added.length&&!job.cancelled;i++){
        const p=added[i],file=images[i];
        if(!p.pending||p.thumb||!app.byId(p.id)||/\.(tiff?|png)$/i.test(file.name))continue;
        if(added.length>180&&!app.board.visible.has(p.id))continue;
        if(i<pool.count&&!/\.(jpe?g|webp)$/i.test(file.name))continue;
        const draft=await drafts.run('contact',{file}).catch(()=>null);
        if(!draft?.cover||job.cancelled||!p.pending||p.thumb||!app.byId(p.id))continue;
        p.thumb=draft.cover;
        p.draft={w:draft.w||3,h:draft.h||2,embedded:draft.embedded};
        app.board.indexProgress(p);
      }
    }
    pendingCards=previews();
    if(added.length>pool.count)await frame();
    async function process(){
      while(cursor<added.length&&!job.cancelled){
        await checkPressure(stats,pool);
        if(cursor>=added.length||job.cancelled)break;
        const i=queue[cursor++],p=added[i],item=images[i];
        let journal=false,retry=false;
        // Reserve a full plane for each in-flight decoder. Return the
        // unused bytes as soon as its actual, lossless size is known.
        const noCache=cache<maxProxyBytes;
        if(noCache)warning=' · Мало места, часть превью без кеша';
        else cache-=maxProxyBytes;
        try{
          p.processing=true;app.board.indexProgress(p);
          const file=folder?await referencedFile(folder.handle,item.path):resume?item.file:item;
          if(folder)p.sourceModified=file.lastModified;
          if(!folder&&!resume){
            const {id,project,originalName,sessionId,sessionLabel,order,x,y}=p;
            await app.db.write({ingest:[{id,project,originalName,sessionId,sessionLabel,order,x,y,size:file.size,created:Date.now()}]});
            journal=true;
          }
          if(job.cancelled)throw cancelled();
          const writeStart=performance.now();
          let stored=0;
          const write=folder||resume?Promise.resolve():app.db.store(p.id,file).then(()=>{stored=performance.now()-writeStart;});
          const task=pool.run('index',{id:p.id,file,name:p.originalName,linked:!!folder,noCache,gpuIndex:stats.gpuIndexEnabled&&!stats.reason,catalogOnly:app.catalogOnly,
            embeddedSize:p.draft?.embedded?p.thumb?.size:0},{key:p.id,priority:5,oninfo:info=>{
            if(job.cancelled||!app.byId(p.id))return;
            if(info.cover){p.thumb=info.cover;app.board.indexProgress(p);}
            if(info.phase==='rows'&&p.pending)app.board.progress(p.id,info.rows,info.height);
          }});
          const [original,indexed]=await Promise.allSettled([write,task]);
          if(original.status==='rejected')throw original.reason;
          if(indexed.status==='rejected')throw indexed.reason;
          if(job.cancelled)throw cancelled();
          delete p.draft;delete p.processing;
          const {timing,...result}=indexed.value;
          // Atomically publish the descriptor and remove its recovery record.
          // A failed transaction leaves a complete copy available next time.
          retry=journal||resume;
          await app.db.write({photos:[cleanPhoto({...p,...result})]},folder?{}:{ingest:[p.id]});
          journal=false;
          Object.assign(p,result,{pending:false});
          accepted++;project.count++;
          addStats(stats,{...timing,store:stored});
          app.board.indexProgress(p);
          if(app.pendingFocus?.id===p.id){
            const {detail}=app.pendingFocus;
            app.select([p.id],p.id);
            if(detail)app.openDetail(p.id);
            else if(!app.board.visible.has(p.id))app.board.fit();
          }
        }catch(error){
          if(app.pendingFocus?.id===p.id)app.pendingFocus=null;
          if(error.name!=='AbortError')job.errors.push(item.name+' · '+explain(error));
          if(!p.pending)continue;
          app.index.delete(p.id);app.board.remove(p.id,false);
          if(!resume&&!folder&&!retry&&journal){
            try{
              await app.db.removeRecords([p.id],{},{ingest:[p.id]});
              await app.db.finishRemoval([p.id]);
            }catch(e){
              // The original ingest record remains until a durable cleanup
              // can be committed. Surface the storage error to the user.
              job.errors.push(item.name+' · '+explain(e));
            }
          }
          if(error.name==='QuotaExceededError')job.cancel();
        }finally{
          const used=proxyBytes(p.meta?.proxy);
          if(!noCache)cache+=maxProxyBytes-used;
          if(job.reserved)job.reserved=Math.max(0,job.reserved-item.size-used);
          job.done++;job.progress=job.done/job.total;
          updateTime();
          if(performance.now()-last>320){
            app.survey.invalidate();
            app.headerState();app.saveProject();
            last=performance.now();
          }
        }
      }
    }
    await Promise.all(Array.from({length:Math.min(pool.count,added.length)},process));
  }finally{
    clearInterval(timer);
    drafts.close();pool.close();
    await pendingCards;
    // Cancellation should be O(number of remaining descriptors), not a
    // database transaction and two OPFS deletions for every unstarted file.
    for(const p of added)if(p.pending){
      app.index.delete(p.id);app.board.remove(p.id,false);
      if(app.pendingFocus?.id===p.id)app.pendingFocus=null;
    }
    app.photos=app.photos.filter(p=>app.byId(p.id));
    app.board.window.invalidate(true);
    // Every accepted original and its index are durable at this point.
    // Publish the numbers when the progress panel closes. Waiting for
    // layout autosave here can leave a prior batch visible or overwrite
    // the results of a later import that finishes its layout first.
    time=seconds();
    app.lastImport={count:accepted,time,fps:accepted/time,cancelled:job.cancelled};
    app.importReport=finishStats(stats,time,job.cancelled);
    if(app.liveImport===stats)app.liveImport=null;
    app.survey.invalidate();app.imports.delete(id);app.showJobs();
    if(ready&&project===app.project){
      if(app.page==='detail')app.detail.film();
      if(!resume&&!app.imports.size&&project.view.fit&&(!app.active||app.page==='detail')){
        // Keep hand-placed photos fixed. Refit new catalogs with accurate
        // aspect ratios and persist only slots whose coordinates changed.
        if(!app.active&&app.photos.length===accepted&&accepted<=500){
          const was=app.photos.map(p=>[p.x,p.y]);
          app.board.align(false);
          app.storePhotos(app.photos.filter((p,i)=>p.x!==was[i][0]||p.y!==was[i][1]));
        }else app.board.fit(false);
      }
      app.board.tools();app.projectStats();app.headerState();app.runThumbnails();
      await app.saves.flush();
    }
  }
  if(job.errors.length){
    for(const error of job.errors.slice(0,100))app.errorLog.push(error);
    modal({title:'Не удалось импортировать · '+job.errors.length,body:'<div class="modal-copy column">'+
      job.errors.slice(0,100).map(e=>'<p>'+escape(e)+'</p>').join('')+
      (job.errors.length>100?'<small>Показаны первые 100 ошибок</small>':'')+'</div>',
      footer:button('close-dialog','','Закрыть','secondary')});
  }else notify((job.cancelled?'Импорт остановлен. Добавлено':resume?'Восстановлено':folder?'Подключено':'Добавлено')+
    ' · '+plural(accepted)+(accepted>1?' за '+duration(time)+' · '+speed(accepted/time):''),
    'success',resume||accepted>1?5600:2400);
  return !job.cancelled&&!job.errors.length&&accepted===added.length;
}
