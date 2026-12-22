import {$,button,closeDialog,escape,item,modal,notify,plural,run} from './common.js';
import {referencedFile} from '../core/references.js';
import {isImage} from '../core/files.js';

const available=()=>!!window.showDirectoryPicker;
export class LinkedFolders {
  constructor(app){this.app=app;}
  menu(){return available()?item('linked-folder','link','Подключить без копирования'):'';}
  async pick(handle=null){
    const app=this.app,project=app.project;
    handle??=await window.showDirectoryPicker({mode:'read',id:'AirFramesReference'});
    if(project!==app.project)return;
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
    let folder;
    try{
      await walk(handle,[]);
      if(job.cancelled)return notify('Подключение остановлено.');
      if(!rows.length)return notify('В папке не найдено поддерживаемых фотографий.');
      const collator=new Intl.Collator('ru',{numeric:true});
      rows.sort((a,b)=>collator.compare(a.name,b.name));
      for(const existing of app.survey.folders)if(await handle.isSameEntry(existing.handle)){folder=existing;break;}
      if(!folder){
        folder={id:crypto.randomUUID(),project:project.id,name:handle.name,handle};
        await app.db.write({folders:[folder]});
        app.survey.folders.push(folder);
      }
    }finally{app.imports.delete(job.id);app.showJobs();}
    return app.addFiles(rows,folder.name,{folder});
  }
  async access(){
    const {app}=this;
    const folders=app.survey.folders,project=app.project;
    const rows=await Promise.all(folders.map(async f=>{
      const granted=await f.handle?.queryPermission?.({mode:'read'}).catch(()=>null);
      const total=app.photos.filter(p=>p.folderId===f.id).length;
      return '<li><div><b class="cut">'+escape(f.name)+'</b><small>'+plural(total)+' · '+
        (granted==='granted'?'доступ открыт':'нужно разрешение')+'</small></div>'+
        (granted!=='granted'&&f.handle?.requestPermission?button('grant','lock-open','Разрешить','secondary','data-folder="'+f.id+'"',15):'')+
        (available()?button('relocate','folder-open','Найти папку','iconbtn','data-folder="'+f.id+'"',17):'')+'</li>';
    }));
    if(project!==app.project)return;
    const dlg=modal({title:'Доступ к оригиналам',glyph:'link',size:'survey-dialog',
      body:'<div class="survey-stack"><ul class="route-list">'+rows.join('')+'</ul>'+
        '<p class="modal-copy">Выдайте разрешение на чтение или укажите перемещённую папку. Для защиты правок проверяются относительный путь, размер и время изменения файла. Названия в AirFrames не меняют оригиналы.</p></div>',
      footer:button('close-dialog','','Закрыть','secondary')});
    for(const node of dlg.querySelectorAll('[data-folder]')){
      node.onclick=()=>run(async()=>{
        const folder=folders.find(f=>f.id===node.dataset.folder);
        if(node.dataset.action==='grant'){
          if(await folder.handle.requestPermission({mode:'read'})!=='granted')throw Error('Разрешение не получено.');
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
