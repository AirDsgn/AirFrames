import {button,closeDialog,escape,item,modal,notify,plural,run} from './common.js';
import {referencedFile} from '../core/references.js';
import {isImage} from '../core/files.js';

const available=()=>!!window.showDirectoryPicker;
// File System Access path components cannot contain '/'. Keep exact case
// and Unicode here, unlike output names. Distinct folders can contain the
// same name and two subfolders of a single root can both have IMGP0001.DNG.
const key=path=>path.join('/');

function plan(rows,folder,photos){
  const known=new Set();
  for(const p of photos)if(p.folderId===folder.id&&p.sourcePath)known.add(key(p.sourcePath));
  const unfinished=new Map();
  for(const session of [...(folder.pending||[]),...(folder.waiting||[])]){
    for(const path of session.paths)if(!known.has(path))unfinished.set(path,session);
  }
  // Persist the session, not a duplicate copy of a linked original. Files
  // added since the interruption must not inherit an earlier clock offset.
  const fresh={id:crypto.randomUUID(),label:folder.name+' · '+new Date().toLocaleString('ru')};
  const groups=new Map(),files=[];
  for(const row of rows){
    const path=key(row.path);
    if(known.has(path))continue;
    const {id,label}=unfinished.get(path)||fresh;
    unfinished.delete(path);
    if(!groups.has(id))groups.set(id,{id,label,paths:[]});
    groups.get(id).paths.push(path);
    files.push({...row,sessionId:id,sessionLabel:label});
  }
  const waiting=new Map();
  for(const [path,{id,label}] of unfinished){
    if(!waiting.has(id))waiting.set(id,{id,label,paths:[]});
    waiting.get(id).paths.push(path);
  }
  return {files,pending:[...groups.values()],waiting:[...waiting.values()],missing:unfinished.size};
}

export class LinkedFolders {
  constructor(app){this.app=app;this.open=new Set();}
  menu(){return available()?item('linked-folder','link','Подключить без копирования'):'';}
  async pick(handle=null){
    const app=this.app,project=app.project;
    handle??=await window.showDirectoryPicker({mode:'read',id:'AirFramesReference'});
    if(project!==app.project)return;
    // Two button presses may arrive before the first directory walk ends.
    // Independent cards can still import concurrently.
    const other=[...this.open];
    const active={handle};
    this.open.add(active);
    try{
      for(const scan of other)if(await handle.isSameEntry(scan.handle))
        return notify('Эта папка уже читается.');
      if(project===app.project)await this.scan(handle);
    }finally{this.open.delete(active);}
  }
  async scan(handle){
    const app=this.app,project=app.project;
    const job={id:crypto.randomUUID(),title:'Чтение папки',done:0,total:0,progress:0};
    app.imports.set(job.id,job);app.showJobs();
    const rows=[];
    async function walk(dir,prefix){
      for await(const entry of dir.values()){
        if(job.cancelled)return;
        if(entry.kind==='directory')await walk(entry,[...prefix,entry.name]);
        else if(isImage(entry)){
          rows.push({name:entry.name,path:[...prefix,entry.name]});
          if(rows.length%50===0){job.note='Найдено · '+plural(rows.length);app.showJobs();}
        }
      }
    }
    let folder,batch;
    try{
      await walk(handle,[]);
      if(job.cancelled)return notify('Подключение остановлено.');
      if(!rows.length)return notify('В папке не найдено поддерживаемых фотографий.');
      const collator=new Intl.Collator('ru',{numeric:true});
      rows.sort((a,b)=>collator.compare(a.name,b.name));
      for(const existing of app.survey.folders)if(await handle.isSameEntry(existing.handle)){folder=existing;break;}
      if(job.cancelled||project!==app.project)return;
      const first=!folder;
      folder??={id:crypto.randomUUID(),project:project.id,name:handle.name,handle};
      batch=plan(rows,folder,app.photos);
      const next={...folder,handle,name:handle.name};
      // The user may have remounted a card without all of its subfolders.
      // Remember the sessions of absent paths for a later rescan, too.
      if(batch.missing)next.waiting=batch.waiting;
      else delete next.waiting;
      if(batch.files.length)next.pending=batch.pending;
      else delete next.pending;
      await app.db.write({folders:[next]});
      if(!next.waiting)delete folder.waiting;
      if(!next.pending)delete folder.pending;
      Object.assign(folder,next);
      if(first)app.survey.folders.push(folder);
      if(job.cancelled||project!==app.project)return;
      if(!batch.files.length)return notify(batch.missing?'Не найдены файлы прерванного импорта · '+batch.missing:
        'Все пути из этой папки уже есть в проекте.');
    }finally{app.imports.delete(job.id);app.showJobs();}
    const complete=await app.addFiles(batch.files,folder.name,{folder});
    if(complete&&project===app.project){
      const next={...folder};
      delete next.pending;
      await app.db.write({folders:[next]});
      delete folder.pending;
      if(batch.missing)notify('Не найдены файлы прерванного импорта · '+batch.missing,'info',6500);
    }
  }
  async access(){
    const {app}=this;
    const folders=app.survey.folders,project=app.project;
    const rows=await Promise.all(folders.map(async f=>{
      const granted=await f.handle?.queryPermission?.({mode:'read'}).catch(()=>null);
      const total=app.photos.filter(p=>p.folderId===f.id).length;
      const missing=f.waiting?.reduce((n,s)=>n+s.paths.length,0);
      return '<li><div><b class="cut" data-hint="'+escape(f.name)+'">'+escape(f.name)+'</b><small>'+plural(total)+' · '+
        (granted==='granted'?'доступ открыт':'нужно разрешение')+
        (f.pending?.length?' · импорт не завершён':'')+(missing?' · не найдено '+missing:'')+'</small></div>'+
        (granted==='granted'?button('rescan','refresh-cw',f.pending?.length?'Продолжить':'Найти новые кадры',
          f.pending?.length?'secondary':'iconbtn','data-folder="'+f.id+'"',16):'')+
        (granted!=='granted'&&f.handle?.requestPermission?button('grant','lock-open','Разрешить','secondary','data-folder="'+f.id+'"',15):'')+
        (available()?button('relocate','folder-open','Найти папку','iconbtn','data-folder="'+f.id+'"',17):'')+'</li>';
    }));
    if(project!==app.project)return;
    const dlg=modal({title:'Доступ к оригиналам',glyph:'link',size:'survey-dialog',
      body:'<div class="survey-stack"><ul class="route-list linked-list">'+rows.join('')+'</ul>'+
        '<p class="modal-copy">Нажмите ↻, чтобы добавить новые кадры. При продолжении импорта сохраняется поправка часов. Если файл заменён по тому же пути, добавьте его отдельно.</p></div>',
      footer:button('close-dialog','','Закрыть','secondary')});
    for(const node of dlg.querySelectorAll('[data-folder]')){
      node.onclick=()=>run(async()=>{
        const folder=folders.find(f=>f.id===node.dataset.folder);
        if(!folder||project!==app.project)return;
        if(node.dataset.action==='rescan'){
          closeDialog();
          return this.pick(folder.handle);
        }
        for(const scan of this.open)if(await scan.handle.isSameEntry(folder.handle))
          return notify('Дождитесь завершения чтения этой папки.');
        if(node.dataset.action==='grant'){
          if(await folder.handle.requestPermission({mode:'read'})!=='granted')throw Error('Разрешение не получено.');
          if(folder.pending?.length){closeDialog();return this.access();}
        }else{
          const handle=await window.showDirectoryPicker({mode:'read',id:'AirFramesReference'});
          const linked=app.photos.filter(p=>p.folderId===folder.id);
          for(const p of linked.slice(0,3))await referencedFile(handle,p.sourcePath,p.meta.size,p.sourceModified);
          const next={...folder,handle,name:handle.name};
          await app.db.write({folders:[next]});
          Object.assign(folder,next);
          for(const p of linked)p.sourceHandle=handle;
        }
        closeDialog();app.render();app.runThumbnails();notify('Папка доступна для чтения.','success');
      });
    }
  }
}
