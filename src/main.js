import {Catalog,SaveQueue,newProject,cleanPhoto} from './core/storage.js';
import {accepts,pickFolder,dropFiles,isImage} from './core/files.js';
import {defaults} from './core/settings.js';
import {proxyBound} from './engine/proxies.js';
import {preview,indexing,photoInput,parallelism,WorkerPool} from './core/pool.js';
import {builtinPresets,parseXMP} from './xmp/presets.js';
import {$,$$,icon,button,brand,escape,separator,plural,modal,dialogOpen,closeDialog,popup,closePopup,confirmAction,
  notify,explain,report,paint,item,run} from './ui/common.js';
import {Home} from './ui/home.js';
import {Board} from './ui/board.js';
import {ProjectRail} from './ui/rail.js';
import {Detail,stars} from './ui/detail.js';
import {Inspector} from './ui/inspector.js';
import {Denoise} from './ui/denoise.js';
import {Exporter} from './ui/export.js';
import {Survey} from './ui/survey.js';
import {settingsDialog} from './ui/copy.js';
import {help,preferences} from './ui/preferences.js';
import {cloud} from './ui/cloud.js';

const prefs={id:'user',dots:true,names:true,cardTools:true,wheelZoom:false,wheelSpeed:100,filmstrip:true,
  web:{format:'jpeg',mode:'long',sharp:true},format:'jpeg',quality:95};
const coverFields=first=>({cover:first?.thumb||null,coverId:first?.id||null,
  coverRevision:first?.revision??0,coverDrawn:first?.thumbRevision??0});
class AirFrames {
  constructor(){
    this.app=$('#app');this.project=null;this.projects=[];this.photos=[];this.index=new Map();
    this.selection=new Set();this.activeId=null;this.picking=false;this.status='saved';
    this.imports=new Map();this.dirtyThumbs=new Set();this.pendingThumbs=new Map();this.thumbTimers=new Map();
    this.renderId=0;this.viewEpoch=0;this.errorLog=[];
    this.db=new Catalog();
    this.db.onblocked=()=>notify('Закройте другие вкладки AirFrames для обновления каталога.','info',14000);
    this.survey=new Survey(this);
    this.saves=new SaveQueue(this.db,(state,message)=>this.saveState(state,message));
    this.home=new Home(this);this.board=new Board(this);this.detail=new Detail(this);this.rail=new ProjectRail(this);
    this.inspector=new Inspector(this);this.denoise=new Denoise(this);this.exporter=new Exporter(this);
  }
  get page(){return this.app.dataset.page;}
  byId(id){return this.index.get(id);}
  get active(){return this.byId(this.activeId);}
  get selected(){return this.survey.ordered().filter(p=>this.selection.has(p.id)&&!p.pending);}
  exportable(){return this.selection.size?this.selected:this.board.list().filter(p=>!p.pending);}
  async start() {
    if(!window.isSecureContext||!navigator.storage?.getDirectory)
      throw new Error('Откройте AirFrames через локальный сервер на localhost. Для каталога нужен защищённый контекст с OPFS.');
    const [db,builtins]=await Promise.all([this.db.open(),builtinPresets()]);
    const [projects,stored,models,user]=await Promise.all([db.all('projects'),db.all('presets'),db.all('models'),db.get('preferences','user')]);
    this.projects=projects;this.presets=[...builtins,...stored];this.models=models;this.prefs={...prefs,...user};
    this.events();this.home.show();this.app.dataset.ready='true';
    const desktopURL = new URL(location.href);
    const previousPort = desktopURL.searchParams.get('previousPort');
    if(location.hostname==='localhost' && /^[0-9]{1,5}$/.test(previousPort||'')){
      desktopURL.searchParams.delete('previousPort');
      history.replaceState(history.state,'',desktopURL);
      notify('Порт '+previousPort+' занят. На порту '+location.port+' открылся отдельный каталог. Прежние проекты остались на старом адресе.','info',9000);
    }
    db.resuming.then(count=>this.cleanupNotice(count)).catch(report);
    if(location.hash.startsWith('#project/')){
      const id=location.hash.slice(9);
      const project=this.projects.find(p=>p.id===id);
      if(project) await this.openProject(project);
    }
  }
  cleanupNotice(count) {
    if(count)notify('Локальные копии ожидают очистки · '+plural(count)+'. Повторим при следующем запуске.','error',6400);
  }
  persistPrefs(){this.saves.put('preferences',this.prefs);}
  saveState(state,message='') {
    this.status=state;
    const node=$('#saved');if(!node) return;
    const hint=state==='error'?'Не удалось записать изменения. '+explain(message):state==='writing'?'Сохраняем изменения…':'Все изменения сохраняются автоматически';
    node.dataset.state=state;
    node.setAttribute('aria-label',hint);
    $('.save-tooltip',node).textContent=hint;
    if(state==='error') notify(hint,'error',9000);
  }
  saveProject(modified=true) {
    if(!this.project)return;
    if(this.removing){this.deferredSummary=true;return;}
    if(modified)this.project.modified=Date.now();
    const first=this.photos.find(p=>!p.pending);
    Object.assign(this.project,coverFields(first));
    this.saves.put('projects',this.project);
  }
  storePhotos(list) {
    const ready=list.filter(p=>p&&!p.pending&&!this.removing?.has(p.id));
    if(ready.length)this.saves.put('photos',...ready.map(cleanPhoto));
  }
  projectStats(){
    const valid=this.photos.filter(p=>!p.pending);
    this.project.count=valid.length;
    this.saveProject();
  }
  async createProject(name){
    const project=newProject(name);
    await this.db.write({projects:[project]});
    this.projects.unshift(project);
    await this.openProject(project);
  }
  async openProject(project) {
    if(!project)return;
    this.home.stopCover(project.id);
    await this.saves.flush();
    this.home.urls.clear();
    const [photos,history,routes,folders]=await Promise.all([this.db.list(project.id),this.db.get('history',project.id),
      this.db.related('routes',project.id),this.db.related('folders',project.id)]);
    this.project=project;
    this.survey.enter(routes,folders);
    this.photos=photos.sort((a,b)=>a.order-b.order);
    this.index=new Map(this.photos.map(p=>[p.id,p]));
    this.history=history||{id:project.id,past:[],future:[]};
    this.pageSetup('board');this.header();
    this.board.init();this.rail.init();this.showJobs();
    for(const p of photos)if(p.thumbRevision!==p.revision) this.dirtyThumbs.add(p.id);
    this.runThumbnails();
    window.history.replaceState(null,'','#project/'+project.id);
    run(()=>this.survey.refresh(photos,true));
  }
  async goHome(){
    if(this.imports.size) return notify('Импорт продолжается. Его можно остановить внизу полотна.');
    this.inspector.finishCrop();
    this.commit();
    if(this.project) {
      this.projectStats();
      this.storePhotos(this.photos.filter(p=>this.dirtyThumbs.has(p.id)));
      await this.saves.flush();
    }
    this.invalidate();
    this.clearThumbJobs();
    this.selection.clear();this.activeId=null;this.project=null;
    this.detail.close();this.board.reset();this.rail.reset();this.inspector.hide();
    this.index.clear();this.photos=[];
    this.survey.reset();
    this.home.show('projects');this.rail.layout();
    window.history.replaceState(null,'',location.pathname+location.search);
    preview.run('release',{}).catch(report);
  }
  pageSetup(page) {
    this.app.dataset.page=page;$('#home').hidden=true;$('#desk').hidden=false;
    $('#board').hidden=page!=='board';$('#detail').hidden=page!=='detail';
    this.rail.floating=false;this.rail.layout();
    this.picking=false;this.app.classList.remove('picking');
    document.title=(this.project?.name||'Мои проекты')+' — AirFrames';
  }
  header() {
    const detail=this.page==='detail';
    const home=detail?'<button class="back-home" data-action="exit-detail" aria-label="На полотно">'+icon('arrow-left',18)+'<span>Полотно</span></button>':
      button('rail-toggle','panel-left','Коллекции и кадры','iconbtn','aria-pressed="'+!!this.rail.shown+'"',18)+
      '<button class="back-home" data-action="home" aria-label="Мои проекты"><img src="./assets/mark.svg" alt="" width="31" height="31"><span>Мои проекты</span></button>';
    const name='<button class="crumb" data-action="project-options"><span class="cut">'+escape(this.project.name)+'</span>'+icon('chevron-down',14)+'</button>';
    const family=detail?'':'<button type="button" data-action="home" class="board-brand" aria-label="AirFrames · Мои проекты">'+brand+'</button>';
    $('#top').innerHTML=family+'<div class="row breadcrumbs">'+home+icon('chevron-right',15,'path-sep')+name+'</div>'+
      '<div id="saved" role="status" tabindex="0">'+cloud+'<span class="save-tooltip" role="tooltip"></span></div>'+
      '<span class="grow"></span><div class="row history">'+button('undo','undo-2','Отменить · Ctrl Z')+button('redo','redo-2','Повторить · Ctrl Shift Z')+'</div>'+
      '<div class="row transfer">'+separator+button('copy','copy','Копировать настройки · Ctrl C')+button('paste','clipboard-paste','Применить настройки · Ctrl V')+'</div>'+
      '<div class="row top-actions">'+button('import-menu','image-plus','Добавить','quiet import-menu','data-hint="Добавить фото или папку"')+
      button('full-export','download','Экспорт','secondary','id="fullExport" data-hint="Полный экспорт · Ctrl E"',16)+
      button('web-export','zap','Быстрый экспорт для веба','primary','id="quickExport"',16)+'</div>'+
      button('toggle-inspector','panel-right','Показать инспектор','iconbtn','id="showInspector" hidden');
    this.saveState(this.status);this.headerState();
    document.title=this.project.name+' — AirFrames';
  }
  headerState(){
    if(!this.project||!$('#quickExport'))return;
    const n=this.exportable().length;
    const setEnabled=(key,value)=>{for(const btn of $$('[data-action="'+key+'"]',$('#app')))btn.disabled=!value;};
    const history=this.inspector.cropDraft||this.history;
    setEnabled('undo',history.past.length);setEnabled('redo',history.future.length);
    setEnabled('web-export',n||this.exporter.busy);setEnabled('full-export',n||this.exporter.busy);
    setEnabled('copy',!!this.active);setEnabled('paste',!!this.active&&!!this.prefs.clipboard);
    $('#showInspector').hidden=!this.active||!$('#inspector').hidden;
    $('#quickExport').dataset.hint=this.exporter.busy?'Экспорт выполняется':'Для веба · '+plural(n);
  }
  openDetail(id=this.activeId){
    const photo=this.byId(id);
    if(!photo)return;
    if(photo.pending)return this.prioritize(id,true);
    if(id!==this.activeId)this.inspector.finishCrop();
    this.pendingFocus=null;
    this.commit();this.invalidate();
    this.selection=new Set([id]);this.activeId=id;
    this.pageSetup('detail');this.header();
    this.detail.setup();this.inspector.show();this.render();
  }
  exitDetail(){
    if(this.page!=='detail')return;
    this.inspector.finishCrop();
    this.commit();this.invalidate();
    this.detail.close();
    this.pageSetup('board');this.header();this.board.select();
    this.inspector.show();this.board.resized();this.render();
    requestAnimationFrame(()=>{if(this.page==='board'&&!this.activeInView)this.trimPreview();});
  }
  step(delta) {
    const list=this.board.list().filter(p=>!p.pending);
    if(!list.length)return;
    const i=list.findIndex(p=>p.id===this.activeId);
    const p=list[(i+delta+list.length)%list.length];
    this.select([p.id],p.id);
  }
  select(ids,activeId=null) {
    const pending=this.byId(this.pendingFocus?.id);
    this.pendingFocus=null;
    if(pending)this.board.update(pending);
    this.commit();
    const selected=[...new Set(ids.filter(id=>this.byId(id)&&!this.byId(id).pending))];
    const old=this.activeId;
    const next=selected.includes(activeId)?activeId:selected.includes(old)?old:selected[0]||null;
    if(old!==next)this.inspector.finishCrop();
    this.selection=new Set(selected);
    this.activeId=next;
    const changed=old!==this.activeId;
    this.invalidate();
    if(this.page==='detail'&&!this.active) this.exitDetail();
    if(changed){this.picking=false;this.app.classList.remove('picking');}
    this.board.select();
    if(!this.active){
      this.inspector.hide();
      preview.cancelPending('presets');this.trimPreview();
    }else{
      if(this.page==='detail')this.detail.setup(changed);
      this.inspector.show(changed);
      this.render();
      if(changed)this.trimPreview();
    }
    this.headerState();
  }
  get activeInView(){
    return !!this.active&&(this.page==='detail'||this.board.visible.has(this.activeId)||!!this.denoise.el);
  }
  trimPreview(){
    const ids=this.activeInView?[this.activeId]:[];
    if(preview.workers.length)preview.run('release',{ids},{priority:-3,key:'evict'}).catch(report);
  }
  invalidate(){
    this.renderId++;this.viewEpoch++;cancelAnimationFrame(this.scheduled);this.scheduled=null;
    preview.cancelPending('view');
    preview.cancelPending('crop-proxy');
    clearTimeout(this.busyTimer);$('#busyView').hidden=true;
  }
  render(fast=false) {
    if(!this.active||!this.project) return;
    this.fast=fast;
    this.renderId++;
    if(this.scheduled)return;
    this.scheduled=requestAnimationFrame(()=>{
      this.scheduled=null;
      const detail=this.page==='detail',p=this.active;
      if(!p||p.pending)return;
      const spec=detail?this.detail.request(this.fast):this.board.request();
      if(!spec)return;
      const {canvas,...options}=spec;
      const revision=this.renderId,epoch=this.viewEpoch,interactive=this.fast;
      const source=photoInput(p);
      const draft=this.inspector.cropDraft;
      if(draft)source.state={...source.state,crop:{...draft.value,x:0,y:0,w:1,h:1}};
      const payload={...source,...options,warnings:this.inspector.warn,histogram:this.prefs.histRegion?'region':'frame'};
      // Give cached, ungraded camera data the exact same crop geometry as
      // the full decode. Only the full render can complete the revision.
      const needsPreview=draft||p.thumbRevision!==p.revision;
      if(detail&&this.detail.fitted&&needsPreview&&canvas.hidden&&p.meta.proxy&&options.native&&!options.split){
        const {w,h}=source.state.crop;
        const k=proxyBound/Math.max(options.w/w,options.h/h);
        if(k<1&&Math.min(options.w,options.h)*k>=8){
          preview.run('render',{...payload,w:Math.floor(options.w*k),h:Math.floor(options.h*k),
            native:false,histogram:false},{key:'crop-proxy',priority:6}).then(({bitmap})=>{
            if(!canvas.isConnected||!canvas.hidden||revision!==this.renderId||this.inspector.cropDraft!==draft)return bitmap.close();
            this.detail.place(canvas,options.rect);
            paint(canvas,bitmap);
          }).catch(err=>{if(err.name!=='AbortError'&&revision===this.renderId)report(err);});
        }
      }
      clearTimeout(this.busyTimer);
      const busy=$('#busyView');
      this.busyTimer=setTimeout(()=>{
        if(revision===this.renderId){
          busy.innerHTML=icon('loader-circle',16,'spinner')+'Проявка…';busy.hidden=false;
        }
      },360);
      preview.run('render',payload,{key:'view',priority:6,oninfo:info=>{
        if(info.phase==='inference'&&revision===this.renderId){
          busy.hidden=false;busy.innerHTML=icon('loader-circle',16,'spinner')+'Тайл '+info.index+' из '+info.total;
        }
      }}).then(result=>{
        if(!canvas.isConnected||epoch!==this.viewEpoch||p!==this.active||((draft||!interactive)&&revision!==this.renderId)){result.bitmap.close();return;}
        if(detail) this.detail.place(canvas,options.rect);
        paint(canvas,result.bitmap);
        this.inspector.displayHistogram(result.hist);
        this.gpuStats=result.stats;
        canvas.dataset.rev=String(revision);canvas.dataset.photo=p.id;
        this.drawn=revision;
      }).catch(err=>{
        if(err.name!=='AbortError'&&revision===this.renderId){this.errorLog.push(err.message);report(err);}
      }).finally(()=>{if(revision===this.renderId){clearTimeout(this.busyTimer);busy.hidden=true;}});
    });
  }
  setPicking(on){
    this.picking=on;this.app.classList.toggle('picking',on);
    $('[data-action="i-pick"]')?.setAttribute('aria-pressed',on);
    if(on)notify('Выберите нейтрально-серую точку на фотографии');
  }
  async pick(x,y) {
    const p=this.active;
    if(!p)return;
    this.setPicking(false);
    try {
      const patch=await preview.run('pick',{...photoInput(p),x,y},{priority:7});
      if(this.activeId===p.id){this.adjust(patch,true,'Пипетка');this.inspector.show();}
    } catch(err){report(err);}
  }
  adjust(patch,finish=true,label='Проявка') {
    const p=this.active;
    if(!p)return;
    if(!this.pendingEdit) this.pendingEdit={id:p.id,before:structuredClone(p.state),label};
    p.state={...p.state,...structuredClone(patch)};
    if(patch.crop) this.board.update(p);
    this.render(!finish);
    if(finish) this.commit();
    else {
      this.saveState('writing');
      clearTimeout(this.autoCommit);
      this.autoCommit=setTimeout(()=>this.commit(),850);
    }
  }
  commit() {
    clearTimeout(this.autoCommit);
    const edit=this.pendingEdit;
    if(!edit)return;
    this.pendingEdit=null;
    const p=this.byId(edit.id);
    if(!p)return;
    this.record([{id:p.id,before:{state:edit.before},after:{state:structuredClone(p.state)}}],edit.label);
    if(this.fast)this.render(false);
    if(this.activeId===p.id)this.inspector.scheduleStyles();
  }
  record(rows,label){
    const items=rows.filter(row=>JSON.stringify(row.before)!==JSON.stringify(row.after));
    if(!items.length){
      if(!this.saves.pending.size&&!this.saves.writes&&!this.saves.failed)this.saveState('saved');
      return;
    }
    const history=this.history;
    history.past.push({rows:structuredClone(items),label});
    if(history.past.length>80) history.past.shift();
    history.future=[];
    this.persistCommand(items);
  }
  persistCommand(rows) {
    const affected=[];
    for(const change of rows) {
      const p=this.byId(change.id);if(!p)continue;
      if(change.after.state){
        p.revision++;
        this.queueThumb(p);
      }
      affected.push(p);
    }
    this.storePhotos(affected);
    this.saves.put('history',this.history);
    this.saveProject();this.headerState();
  }
  applyChanges(rows,label) {
    this.commit();
    for(const r of rows){
      const p=this.byId(r.id);if(!p)continue;
      Object.assign(p,structuredClone(r.after));this.board.update(p);
    }
    this.record(rows,label);
    this.syncActive(rows);
  }
  syncActive(rows=null) {
    if(rows?.some(r=>Object.hasOwn(r.after,'name')))this.survey.invalidate();
    this.board.tools();
    if(rows?.some(r=>Object.hasOwn(r.after,'name'))){
      this.rail.list();
      const label=$('.filename strong',this.inspector.root);
      if(label&&this.active){
        label.dataset.hint=this.active.name;
        label.textContent=(this.selection.size>1?'Выбрано '+this.selection.size+' · ':'')+this.active.name;
      }
    }
    const keep=this.selected.filter(p=>this.board.matches(p));
    if(keep.length!==this.selection.size) {
      this.select(keep.map(p=>p.id),this.activeId);
      return;
    }
    if(!this.active)return;
    if(rows&&!rows.some(r=>r.id===this.activeId&&r.after.state)){
      if(this.page==='detail'){this.detail.tools();this.detail.film();}
      return;
    }
    const visible=!this.inspector.root.hidden;
    if(visible) {this.inspector.activeStyle=null;this.inspector.show();}
    if(this.page==='detail')this.detail.setup(false);
    this.render();
  }
  historyStep(redo=false) {
    if(this.inspector.cropDraft)return this.inspector.cropStep(redo);
    this.commit();
    const cmd=(redo?this.history.future:this.history.past).pop();
    if(!cmd)return;
    (redo?this.history.past:this.history.future).push(cmd);
    if(cmd.survey){
      this.saves.put('history',this.history);
      this.survey.apply(redo?cmd.survey.after:cmd.survey.before);
      return;
    }
    for(const r of cmd.rows) {
      const p=this.byId(r.id);if(!p)continue;
      Object.assign(p,structuredClone(redo?r.after:r.before));
      this.board.update(p);
    }
    this.persistCommand(cmd.rows);this.syncActive(cmd.rows);
    notify((redo?'Повторено · ':'Отменено · ')+cmd.label,'info',1700);
  }
  mark(field,value,photos=this.selected) {
    const changes=photos.map(p=>({id:p.id,before:{[field]:p[field]},after:{[field]:value}}));
    if(!changes.length)return;
    this.applyChanges(changes,field==='rating'?'Рейтинг':'Флаг');
  }
  queueThumb(p) {
    this.dirtyThumbs.add(p.id);
    clearTimeout(this.thumbTimers.get(p.id));
    this.thumbTimers.set(p.id,setTimeout(()=>{
      this.thumbTimers.delete(p.id);
      this.runThumbnails();
    },450));
  }
  runThumbnails() {
    if(!this.project||this.exporter.busy||!this.dirtyThumbs.size||this.imports.size) return;
    const queued=[...this.dirtyThumbs].sort((a,b)=>Number(this.board.visible.has(b))-Number(this.board.visible.has(a)));
    for(const id of queued){
      if(this.pendingThumbs.size>=parallelism)break;
      const p=this.byId(id);
      if(!p||p.pending||this.removing?.has(id)||this.pendingThumbs.has(id)||this.thumbTimers.has(id))continue;
      const revision=p.revision;
      this.pendingThumbs.set(id,p);
      const selected=p===this.active&&this.activeInView;
      const job=selected?preview:indexing;
      job.run(selected?'cover':'thumbnail',photoInput(p),{priority:-2,key:'thumb-'+id}).then(({thumb})=>{
        if(this.byId(id)!==p||p.revision!==revision||this.removing?.has(id))return;
        p.thumb=thumb;p.thumbRevision=revision;
        this.dirtyThumbs.delete(id);
        this.board.update(p);this.storePhotos([p]);
        if(p===this.photos[0]) this.projectStats();
        if(this.page==='detail')this.detail.updatePreview(p);
      }).catch(err=>{
        if(this.byId(id)!==p||p.revision!==revision||this.removing?.has(id))return;
        this.dirtyThumbs.delete(id);report(err);
      }).finally(()=>{
        if(this.pendingThumbs.get(id)!==p)return;
        if(selected&&(p!==this.active||!this.activeInView))this.trimPreview();
        this.pendingThumbs.delete(id);this.runThumbnails();
      });
    }
  }
  clearThumbJobs() {
    for(const id of [...this.pendingThumbs.keys(),...this.dirtyThumbs]) {
      indexing.cancelPending('thumb-'+id);preview.cancelPending('thumb-'+id);
    }
    for(const timer of this.thumbTimers.values()) clearTimeout(timer);
    this.thumbTimers.clear();this.pendingThumbs.clear();this.dirtyThumbs.clear();
  }
  removeSelected() {
    const selected=this.selected;
    if(!selected.length||this.exporter.busy) return;
    confirmAction('Удалить из проекта?',plural(selected.length)+' и история их правок будут удалены из каталога. Исходные файлы на диске сохранятся.','Удалить',async()=>{
      this.commit();
      const ids=this.removing=new Set(selected.map(p=>p.id));
      const keys=[...ids];
      let committed=false;
      try {
        await this.saves.flush();
        // Keep the visible record and both history stacks untouched until
        // the project update, deletion and cleanup queue commit together.
        const ready=this.photos.filter(p=>!p.pending&&!ids.has(p.id));
        const project={...this.project,count:ready.length,modified:Date.now(),...coverFields(ready[0])};
        const history={id:this.history.id};
        for(const key of ['past','future']){
          history[key]=this.history[key].map(cmd=>({...cmd,
            rows:cmd.rows.filter(row=>!ids.has(row.id)&&!ids.has(row.before.association?.referencePhotoId)&&
              !ids.has(row.after.association?.referencePhotoId))})).filter(cmd=>cmd.rows.length||cmd.survey);
        }
        const unlinked=ready.filter(p=>ids.has(p.association?.referencePhotoId));
        await this.db.removeRecords(keys,{projects:[project],history:[history],photos:unlinked.map(p=>({...cleanPhoto(p),association:null}))});
        for(const p of unlinked)p.association=null;
        this.survey.invalidate();
        committed=true;
        this.inspector.finishCrop(false);
        if(this.page==='detail')this.exitDetail();
        this.select([]);
        this.history=history;
        this.photos=this.photos.filter(p=>!ids.has(p.id));
        for(const id of ids){
          this.index.delete(id);this.board.remove(id,false);this.dirtyThumbs.delete(id);
          clearTimeout(this.thumbTimers.get(id));this.thumbTimers.delete(id);
          indexing.cancelPending('thumb-'+id);preview.cancelPending('thumb-'+id);
        }
        this.board.tools();this.board.fit(false);this.headerState();
      } finally {
        this.removing=null;
        // An import or a new cover can finish while the transaction is open.
        if(committed||this.deferredSummary)this.projectStats();
        this.deferredSummary=false;
        this.runThumbnails();
      }
      this.cleanupNotice(await this.db.finishRemoval(keys));
    });
  }
  collections(photos=this.selected) {
    closePopup();
    const project=this.project,all=project.collections||[];
    if(!all.length||!photos.length) return this.rail.create(photos);
    const d=modal({title:'Коллекции · '+plural(photos.length),glyph:'folders',body:'<div class="column">'+
      all.map(c=>'<label class="checkline"><input type="checkbox" value="'+c.id+'">'+escape(c.name)+'</label>').join('')+'</div>',
      footer:button('new-collection','plus','Новая коллекция','quiet')+'<span class="grow"></span>'+button('collection-apply','check','Применить','primary')});
    const boxes=$$('input',d);
    for(const b of boxes){
      const count=photos.filter(p=>p.collections?.includes(b.value)).length;
      b.checked=count===photos.length;b.indeterminate=count>0&&count!==photos.length;
    }
    $('[data-action="new-collection"]',d).onclick=()=>this.rail.create(photos);
    $('[data-action="collection-apply"]',d).onclick=()=>{
      const rows=photos.map(p=>({id:p.id,before:{collections:p.collections||[]},after:{collections:boxes.filter(b=>b.indeterminate?p.collections?.includes(b.value):b.checked).map(b=>b.value)}}));
      this.applyChanges(rows,'Коллекции');closeDialog();
    };
  }
  assignCollection(photos,id) {
    this.applyChanges(photos.map(p=>({id:p.id,before:{collections:p.collections||[]},after:{collections:[...new Set([...(p.collections||[]),id])]}})),'Добавить в коллекцию');
  }
  prioritize(id,detail=false){
    for(const job of this.imports.values())if(!job.cancelled&&job.promote?.(id)){
      const old=this.pendingFocus?.id;
      this.pendingFocus={id,detail};
      if(old&&old!==id&&this.byId(old))this.board.update(this.byId(old));
      this.board.update(this.byId(id));
      return;
    }
  }
  async addFiles(files,folderName) {
    const xmp=files.filter(file=>/\.xmp$/i.test(file.name));
    if(xmp.length) await this.importXmp(xmp);
    const images=files.filter(isImage);
    const tracks=files.filter(file=>/\.gpx$/i.test(file.name));
    if(!images.length&&!tracks.length){if(!xmp.length)notify('В этой папке нет поддерживаемых фотографий');return;}
    if(!this.project) await this.createProject(folderName||'Серия '+(this.projects.length+1));
    if(tracks.length)await this.survey.importTracks(tracks,!images.length);
    if(!images.length)return;
    if(this.page==='detail') this.exitDetail();
    this.board.clearFilter();
    this.select([]);
    const project=this.project,id=crypto.randomUUID(),order=this.photos.reduce((n,p)=>Math.max(n,p.order+1),0);
    const sessionLabel=[folderName,new Date().toLocaleString('ru')].filter(Boolean).join(' · ');
    const added=images.map((file,i)=>({
      sessionId:id,sessionLabel,originalName:file.name,
      id:crypto.randomUUID(),project:project.id,name:file.name,order:order+i,pending:true,revision:0,
      x:0,y:0,thumbRevision:0,rating:0,flag:0,collections:[],meta:null,state:defaults()
    }));
    const job={id,title:'Импорт',total:added.length,done:0,progress:0,cancelled:false,errors:[]};
    this.imports.set(id,job);
    this.survey.invalidate();
    const previous=this.photos.length?this.board.importBounds(this.photos):null;
    for(const p of added){
      this.index.set(p.id,p);this.photos.push(p);this.board.add(p);
    }
    const arrange=()=>{
      if(!previous) this.board.align(false);
      else {
        const cols=Math.max(1,Math.ceil(Math.sqrt(added.length)));
        for(let i=0;i<added.length;i++){
          const p=added[i];if(!this.byId(p.id))continue;
          p.x=previous.x+(i%cols)*397;p.y=previous.y+previous.h+28+Math.floor(i/cols)*331;
          this.board.update(p);
        }
        this.board.fit(false);
      }
    };
    arrange();this.board.tools();this.headerState();this.showJobs();this.saveState('writing');
    const queue=added.map((_,i)=>i);
    let cursor=0;
    job.promote=id=>{
      const i=added.findIndex(p=>p.id===id);
      if(i<0)return false;
      const at=queue.indexOf(i,cursor);
      if(at>cursor)queue.splice(cursor,0,...queue.splice(at,1));
      return true;
    };
    const drafts=new WorkerPool(1,'Миниатюры');
    const previewCards=async()=>{
      for(let i=0;i<added.length&&!job.cancelled;i++){
        const p=added[i],file=images[i];
        if(!p.pending||p.thumb||!this.byId(p.id)||/\.(tiff?|png)$/i.test(file.name))continue;
        if(i<parallelism&&!/\.(jpe?g|webp)$/i.test(file.name))continue;
        // A missing embedded thumbnail leaves the full decoder in charge.
        const draft=await drafts.run('contact',{file}).catch(()=>null);
        if(!draft?.cover||job.cancelled||!p.pending||p.thumb||!this.byId(p.id))continue;
        p.thumb=draft.cover;
        p.draft={w:draft.w||3,h:draft.h||2,embedded:draft.embedded};
        this.board.update(p);
      }
    };
    const pendingCards=previewCards();
    // Allow the first board frame to reach the compositor before full-size
    // uploads start competing for the graphics queue. Hidden tabs can import.
    if(added.length>parallelism&&!document.hidden) await new Promise(resolve=>{
      const timer=setTimeout(resolve,60);
      requestAnimationFrame(()=>{clearTimeout(timer);resolve();});
    });
    const process=async()=>{
      while(cursor<added.length){
        const i=queue[cursor++],p=added[i],file=images[i];
        try {
          if(job.cancelled) throw new DOMException('Остановлено','AbortError');
          p.processing=true;this.board.update(p);
          const write=this.db.store(p.id,file);
          const task=indexing.run('index',{id:p.id,file,name:file.name,embeddedSize:p.draft?.embedded?p.thumb?.size:0},{priority:5,key:undefined,oninfo:info=>{
            if(!this.byId(p.id))return;
            if(info.cover){p.thumb=info.cover;this.board.update(p);}
            if(info.phase==='rows'&&p.pending)this.board.progress(p.id,info.rows,info.height);
          }});
          // Both writes must finish before cleanup, including on quota/decoder errors.
          const [original,indexed]=await Promise.allSettled([write,task]);
          if(original.status==='rejected')throw original.reason;
          if(indexed.status==='rejected')throw indexed.reason;
          const result=indexed.value;
          if(job.cancelled) throw new DOMException('Остановлено','AbortError');
          delete p.draft;delete p.processing;
          Object.assign(p,result,{pending:false});
          this.survey.invalidate();
          this.board.update(p);
          this.storePhotos([p]);
          this.projectStats();
          if(this.pendingFocus?.id===p.id){
            const {detail}=this.pendingFocus;
            this.select([p.id],p.id);
            if(detail)this.openDetail(p.id);
            else if(!this.board.visible.has(p.id))this.board.fit();
          }
        } catch(error) {
          if(this.pendingFocus?.id===p.id)this.pendingFocus=null;
          if(error.name!=='AbortError')job.errors.push(file.name+' · '+explain(error));
          this.index.delete(p.id);this.photos=this.photos.filter(x=>x!==p);
          this.board.remove(p.id);
          await this.db.removePhotoFiles([p.id]).catch(()=>{});
        } finally {
          job.done++;job.progress=job.done/job.total;
          this.showJobs();this.headerState();
        }
      }
    };
    await Promise.all(Array.from({length:Math.min(parallelism,added.length)},process));
    drafts.close();
    await pendingCards;
    this.imports.delete(id);
    this.survey.invalidate();
    if(this.page==='detail')this.detail.film();
    if(project!==this.project)return;
    // On a visible board the user may already be editing an indexed photo.
    // The initial slots fit any orientation: do not move them on completion.
    if(this.project.view.fit&&(!this.active||this.page==='detail'))arrange();
    this.storePhotos(added.filter(p=>this.byId(p.id)));
    this.board.tools();this.projectStats();this.headerState();this.showJobs();
    this.runThumbnails();
    await this.saves.flush();
    if(job.errors.length){
      this.errorLog.push(...job.errors);
      modal({title:'Не удалось импортировать · '+job.errors.length,body:'<div class="modal-copy column">'+job.errors.map(e=>'<p>'+escape(e)+'</p>').join('')+'</div>',footer:button('close-dialog','','Закрыть','secondary')});
    } else notify(job.cancelled?'Импорт остановлен':'Добавлено · '+plural(added.length),'success',2100);
  }
  async importXmp(files) {
    let count=0;
    const failures=[];
    for(const file of files) {
      try {
        const preset=parseXMP(await file.text(),file.name);
        const existing=this.presets.findIndex(p=>p.id===preset.id);
        if(existing>=0&&this.presets[existing].builtin) {
          if(JSON.stringify(this.presets[existing].values)===JSON.stringify(preset.values))continue;
          preset.id=crypto.randomUUID();
        }
        await this.db.write({presets:[preset]});
        if(existing!==-1&&this.presets[existing].id===preset.id) this.presets[existing]=preset;
        else this.presets.push(preset);
        count++;
      } catch(e) {failures.push(file.name+' · '+e.message);}
    }
    if(this.page==='home')this.home.show('styles');
    else if(this.active) {this.inspector.thumbKey=null;this.inspector.changeMode('styles');}
    if(failures.length)notify(failures.join(' · '),'error',6800);
    else notify(count?'Импортировано пресетов · '+count:'Эти пресеты уже в библиотеке','success');
  }
  showJobs() {
    const container=$('#jobs');
    const jobs=[...this.imports.values(),this.exporter.job].filter(Boolean);
    container.hidden=!jobs.length;
    this.app.classList.toggle('importing',this.imports.size>0);
    // Retain the cancel button, focus and progress node across tile updates.
    const old=new Map([...container.children].map(el=>[el.dataset.job,el]));
    for(const job of jobs){
      const id=job.id||'export';
      let el=old.get(id);
      if(!el){
        el=document.createElement('div');el.className='progress-job';el.dataset.job=id;
        el.innerHTML='<div class="row"><b>'+escape(job.title)+'</b><span class="grow"></span><span class="completed"></span>'+
          button(job.id?'stop-import':'stop-export','x','Остановить','iconbtn',job.id?'data-import="'+id+'"':'',14)+'</div>'+
          '<progress aria-label="'+escape(job.title)+'" max="1"></progress><small></small>';
        container.append(el);
      }
      old.delete(id);
      const count=$('.completed',el),txt=job.done+' / '+job.total;
      if(count.textContent!==txt)count.textContent=txt;
      $('progress',el).value=job.progress;
      const note=$('small',el);
      note.hidden=!job.note;
      if(note.textContent!==(job.note||''))note.textContent=job.note||'';
    }
    for(const node of old.values())node.remove();
  }
  async action(key,target) {
    switch(key){
      case 'add-files':return $('#files').click();
      case 'add-folder':
        if(window.showDirectoryPicker) {
          try {const {files,name}=await pickFolder();return this.addFiles(files,name);}
          catch(error){if(error.name==='AbortError')return;}
        }
        return $('#directory').click();
      case 'import-xmp':return $('#presetsInput').click();
      case 'settings':return preferences(this);
      case 'help':return help();
      case 'stop-import':{const job=this.imports.get(target.dataset.import);if(job){job.cancelled=true;job.cancel?.();}return;}
      case 'stop-export':return this.exporter.cancel();
    }
    if(this.page==='home')return this.home.action(key,target);
    if(key.startsWith('survey-'))return this.survey.action(key.slice(7),target);
    if(key.startsWith('rail-'))return this.rail.action(key.slice(5),target);
    if(key.startsWith('frame-'))return this.board.cardAction(key.slice(6),target);
    if(key.startsWith('i-')&&this.active)return this.inspector.action(key.slice(2),target);
    if(this.inspector.cropDraft&&['copy','paste','web-export','full-export','reset'].includes(key))
      this.inspector.changeMode('done');
    if(key.startsWith('rate-')||key==='flag'||key==='reject')closePopup();
    if(key.startsWith('rate-'))return this.mark('rating',Number(key.slice(5))===this.active?.rating?0:Number(key.slice(5)));
    switch(key) {
      case 'home':return this.goHome();
      case 'project-options':return popup(target,
        (this.active&&matchMedia('(max-width:940px)').matches?
          '<div class="row pop-rating">'+stars(this.active.rating)+separator+
          button('flag','flag','Отобрать','iconbtn','aria-pressed="'+(this.active.flag===1)+'"',16)+
          button('reject','flag-off','Отклонить','iconbtn','aria-pressed="'+(this.active.flag===-1)+'"',16)+'</div><hr>'+
          item('copy','copy','Копировать настройки')+(this.prefs.clipboard?item('paste','clipboard-paste','Применить настройки'):'')+
          item('reset','rotate-ccw','Сбросить проявку')+'<hr>':'')+
        item('rename','pencil','Переименовать')+'<hr>'+this.survey.menu()+'<hr>'+
        item('settings','settings','Настройки')+item('help','circle-question-mark','Справка и клавиши')+
        '<hr>'+item('home','layout-dashboard','Мои проекты'));
      case 'rename':return this.home.rename(this.project);
      case 'import-menu':return popup(target,item('add-files','image-plus','Добавить фотографии','Ctrl O')+
        item('add-folder','folder-plus','Добавить папку')+'<hr>'+item('survey-import','route','Импорт GPX')+item('import-xmp','file-up','Импорт XMP'));
      case 'copy':this.commit();return settingsDialog(this);
      case 'paste':this.commit();return settingsDialog(this,true);
      case 'web-export':case 'full-export':
        this.commit();return this.exporter.show(key==='web-export',target);
      case 'undo':return this.historyStep(false);
      case 'redo':return this.historyStep(true);
      case 'board-select':return this.board.setTool(false);
      case 'board-hand':return this.board.setTool(true);
      case 'board-add':return $('#files').click();
      case 'board-controls':return this.board.toggleControls();
      case 'board-align':return this.board.align();
      case 'board-center':case 'fit-selection':return this.board.fit();
      case 'fit-all':return this.board.fit(false);
      case 'board-percent':return popup(target,[.25,.5,1,2,4].map(k=>item('scale-'+(k*100),'zoom-in',(k*100)+'%')).join('')+
        '<hr>'+item('fit-all','scan','Вписать всё')+item('fit-selection','focus','К выделению','F'));
      case 'plus':case 'minus':return this.board.zoom(this.project.view.z*(key==='plus'?1.25:.8));
      case 'filter':return this.board.openFilter(target);
      case 'clear-filter':return this.board.clearFilter();
      case 'remove':return this.removeSelected();
      case 'add-collection':return this.collections();
      case 'toggle-inspector':this.inspector.show();return this.render();
      case 'hide-inspector':
        if(this.inspector.mode==='crop')this.inspector.changeMode('done');
        this.setPicking(false);this.inspector.root.hidden=true;this.headerState();return;
      case 'detail':return this.openDetail();
      case 'exit-detail':return this.exitDetail();
      case 'detail-next':case 'detail-prev':return this.step(key==='detail-next'?1:-1);
      case 'detail-fit':return this.detail.fit();
      case 'zoom-100':case 'zoom-200':return this.detail.zoom(key==='zoom-100'?1:2);
      case 'flag':case 'reject':{
        const flag=key==='flag'?1:-1;
        return this.mark('flag',this.active.flag===flag?0:flag);
      }
      case 'compare':this.detail.compare=!this.detail.compare;this.detail.tools();return this.detail.layout();
      case 'filmstrip':
        this.prefs.filmstrip=!this.prefs.filmstrip;this.persistPrefs();return this.detail.setup(false);
      case 'open-strip':return this.select([target.dataset.id],target.dataset.id);
      case 'reset':
        if(!this.active)return;
        this.adjust(defaults(this.active.meta),true,'Сбросить проявку');return this.syncActive();
      default:if(key.startsWith('scale-'))this.board.zoom(+key.slice(6)/100);
    }
  }
  key(e) {
    if(e.key==='Control')this.board.ctrl=true;
    if(dialogOpen())return;
    if(e.key==='Escape'&&$('#popover').matches(':popover-open')) {e.preventDefault();closePopup();return;}
    if(e.key==='Escape'&&this.inspector.cropDraft){
      e.preventDefault();if(!e.repeat)this.inspector.changeMode('cancel');return;
    }
    if((e.key==='Enter'||e.code==='Space')&&e.target.closest?.('.frame-actions button,.frame-controls button,#boardZoom button,.crop-actions button,.pop-rating button'))return;
    const ctrl=e.ctrlKey||e.metaKey;
    const field=e.target.closest?.('input,textarea,select,[contenteditable="true"]');
    const onTrack=field?.type==='range';
    if(onTrack&&/^(Arrow|Home|End|Page)/.test(e.key))return;
    if(this.page==='home'&&ctrl&&e.code==='KeyF'){
      e.preventDefault();
      if(!this.home.searching)return run(()=>this.action('search'));
      const input=$('#shelfSearch');input.focus();input.select();return;
    }
    if(field&&!onTrack) {
      if(e.key==='Escape') {
        if(e.target.id==='shelfSearch'){e.preventDefault();run(()=>this.home.action('search'));}
        else e.target.blur();
      }
      return;
    }
    if(e.key==='F2'&&this.page==='board'&&this.active){
      e.preventDefault();if(!e.repeat)this.board.rename(this.active);return;
    }
    const action=key=>{e.preventDefault();return run(()=>this.action(key));};
    if(ctrl&&e.code==='KeyO')return action('add-files');
    if(this.page==='home')return;
    if(ctrl){
      switch(e.code) {
        case 'KeyC':return action('copy');
        case 'KeyV':return action('paste');
        case 'KeyZ':return action(e.shiftKey?'redo':'undo');
        case 'KeyY':return action('redo');
        case 'KeyE':return action(e.shiftKey?'web-export':'full-export');
        case 'KeyA':e.preventDefault();if(this.page==='board')this.select(this.board.list().filter(p=>!p.pending).map(p=>p.id),this.activeId);return;
      }
      return;
    }
    if(e.key==='Escape') {
      if(this.rail.floating)this.rail.hideFloating();
      else if(this.picking)this.setPicking(false);
      else if(this.page==='detail')this.exitDetail();
      else this.select([]);
      return;
    }
    if(e.code==='Space') {
      e.preventDefault();if(e.repeat)return;
      this.board.space=true;this.board.spaceMoved=false;this.board.root.classList.add('space');
      return;
    }
    if(e.code==='KeyF')return action(this.page==='detail'?'detail-fit':'fit-selection');
    if(e.code==='Equal'||e.code==='Minus'){
      const factor=e.code==='Equal'?1.25:.8;
      if(this.page==='board')this.board.zoom(this.project.view.z*factor);
      else this.detail.zoom(this.detail.scale*factor);
    }
    if(!this.active) return;
    if(e.key==='Delete'||e.key==='Backspace')return action('remove');
    if(e.code==='Backslash'&&this.page==='detail'&&!e.repeat&&!this.detail.cropping) {
      e.preventDefault();this.detail.before=true;this.detail.tools();this.detail.layout();return;
    }
    if(e.code==='KeyC')return action('i-crop');
    if(e.key==='Enter'&&this.inspector.cropDraft)return action('i-done');
    if(e.code==='KeyP')return this.mark('flag',1);
    if(e.code==='KeyX')return this.mark('flag',-1);
    if(e.code==='KeyU')return this.mark('flag',0);
    if(/^Digit[0-5]$/.test(e.code))return this.mark('rating',Number(e.code.slice(-1)));
    if(e.code==='ArrowRight'||e.code==='ArrowLeft')return action(e.code==='ArrowRight'?'detail-next':'detail-prev');
  }
  keyup(e) {
    if(e.key==='Control')this.board.ctrl=false;
    if(e.code==='Backslash'&&this.detail.before) {
      this.detail.before=false;
      if(this.page==='detail') {this.detail.tools();this.detail.layout();}
    }
    if(e.code==='Space'&&this.board.space) {
      this.board.space=false;this.board.root.classList.remove('space');
      if(!this.board.spaceMoved&&this.pendingFocus&&!dialogOpen())this.pendingFocus.detail=true;
      else if(!this.board.spaceMoved&&this.active&&!dialogOpen()){
        if(this.page==='detail') this.exitDetail();else this.openDetail();
      }
    }
  }
  events(){
    const input=$('#files');input.accept=accepts;
    for(const node of [input,$('#directory'),$('#weightsInput'),$('#presetsInput'),$('#tracksInput')]) {
      node.onchange=()=>{
        const files=Array.from(node.files);node.value='';
        if(node.id==='weightsInput')return run(()=>this.denoise.importWeights(files[0]));
        if(node.id==='presetsInput')return run(()=>this.importXmp(files));
        if(node.id==='tracksInput'){closeDialog();return run(()=>this.survey.importTracks(files));}
        const dir=files[0]?.webkitRelativePath?.split('/')[0];
        run(()=>this.addFiles(files,dir));
      };
    }
    document.addEventListener('click',e=>{
      const el=e.target.closest?.('[data-action]');
      if(!el||el.disabled||el.closest('dialog'))return;
      const key=el.dataset.action;
      if(key==='close-dialog')return;
      if(el.closest('.menu-item'))closePopup();
      run(()=>this.action(key,el));
    });
    document.addEventListener('keydown',e=>this.key(e));
    document.addEventListener('keyup',e=>this.keyup(e));
    document.addEventListener('wheel',e=>{
      if(e.ctrlKey&&!e.target.closest('#board,#viewport'))e.preventDefault();
    },{passive:false});
    window.addEventListener('blur',()=>{
      this.board.ctrl=false;this.board.space=false;this.board.root.classList.remove('space');
      if(this.detail.before)this.keyup({code:'Backslash'});
    });
    let depth=0;
    const drop=$('#drop');drop.innerHTML=icon('image-plus',30)+'Добавить фотографии';
    window.addEventListener('dragenter',e=>{
      if(!e.dataTransfer.types.includes('Files'))return;
      e.preventDefault();depth++;if(!dialogOpen())drop.hidden=false;
    });
    window.addEventListener('dragover',e=>{e.preventDefault();e.dataTransfer.dropEffect='copy';});
    window.addEventListener('dragleave',()=>{depth=Math.max(0,depth-1);if(!depth)drop.hidden=true;});
    window.addEventListener('drop',e=>{
      e.preventDefault();depth=0;drop.hidden=true;
      if(dialogOpen())return;
      dropFiles(e.dataTransfer).then(({files,name})=>this.addFiles(files,name)).catch(report);
    });
    const flush=()=>{
      if(this.pendingEdit)this.commit();
      if(this.project)this.saveProject(false);
      this.saves.flush().catch(report);
    };
    document.addEventListener('visibilitychange',()=>{if(document.hidden)flush();});
    window.addEventListener('pagehide',flush);
    window.addEventListener('focus',()=>{if(this.saves.failed)flush();});
  }
}
const app=new AirFrames();
export {app};
app.start().catch(err=>{
  modal({title:'Не удалось открыть AirFrames',body:'<p class="modal-copy">'+escape(err.message)+'</p>',
    footer:'<button type="button" class="primary" id="retry">Повторить</button>'});
  $('#retry').onclick=()=>location.reload();
});
