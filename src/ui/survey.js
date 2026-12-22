import {$,button,closeDialog,escape,explain,item,modal,notify,plural,popup,run} from './common.js';
import {indexing,photoInput} from '../core/pool.js';
import {capture,sortPhotos,sorts} from '../metadata/time.js';
import {buildTrackIndex,hasLocation,parseTrack,trackDefaults} from '../metadata/gpx.js';
import {exposurePosition} from '../metadata/groups.js';
import {refreshMetadata,metadataVersion} from '../metadata/read.js';
import {clocks,photoInfo,sensorDialog} from './shot.js';
import {groupDialog} from './groups.js';

const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
export class Survey {
  constructor(app){this.app=app;this.reset();}
  reset(){this.tracks=[];this.runs=[];this.folders=[];this.invalidate();}
  enter(routes,folders){
    this.tracks=routes;this.folders=folders;
    this.invalidate(true);
  }
  invalidate(rebuild=false){
    this.sorted=null;
    if(rebuild)this.runs=buildTrackIndex(this.tracks,this.app.project?.survey?.track);
    if(this.app.catalogOnly&&this.app.active&&!this.app.inspector.root.hidden)this.app.inspector.show();
  }
  get config(){return this.app.project?.survey||{};}
  get sort(){return this.config.sort||'import';}
  ready(){return this.app.photos.filter(p=>!p.pending);}
  ordered(){
    const {photos,project}=this.app;
    if(this.sort==='import')return photos;
    if(!this.sorted||this.sorted.length!==photos.length)this.sorted=sortPhotos(photos,project);
    return this.sorted;
  }
  position(p){return exposurePosition(p,this.app.project,this.runs);}
  subtitle(p){
    if(p.pending)return '';
    const {corrected:c}=capture(p,this.app.project);
    if(!c)return 'Нет времени';
    if(this.sort==='time')return c.wall.slice(11)+(c.fraction?'.'+c.fraction:'')+(c.offset==null?' · без UTC':'');
    return c.offset==null?'Без UTC':'';
  }
  menu(){
    return item('survey-clocks','clock','Синхронизация камер')+
      item('survey-routes','route','GPS-треки',this.tracks.length?String(this.tracks.length):'GPX')+
      item('survey-groups','layers','Общие планы и детали')+
      item('survey-sensors','camera','Профили камер')+item('survey-refresh','refresh-cw','Перечитать EXIF')+
      (this.folders.length?item('survey-access','folder-check','Доступ к оригиналам'):'');
  }
  tools(anchor){
    const active=this.sort;
    const items=Object.entries(sorts).map(([k,v])=>item('survey-order-'+k,k===active?'check':'circle-small',v,'',
      'aria-pressed="'+(k===active)+'"')).join('');
    popup(anchor,'<div class="survey-label">Сортировка списка и ленты</div>'+items+'<hr>'+
      item('board-align','grid-2x2','Применить к сетке','','title="Отменить размещение можно по Ctrl Z"')+
      '<hr>'+item('survey-clocks','clock','Синхронизация камер')+item('survey-groups','layers','Общие планы и детали'),'survey-pop');
  }
  apply(patch){
    const app=this.app;
    app.project.survey={...this.config,...patch};
    // Restoring the implicit, enabled defaults on undo writes null.
    this.invalidate(Object.hasOwn(patch,'track'));
    app.board.tools();
    if(app.page==='detail')app.detail.film();
    app.saveProject();app.headerState();
  }
  change(patch,label){
    const app=this.app,before={};
    app.commit();
    for(const k of Object.keys(patch))before[k]=this.config[k]??null;
    if(JSON.stringify(before)===JSON.stringify(patch))return;
    if(label){
      app.history.past.push({rows:[],label,survey:structuredClone({before,after:patch})});
      if(app.history.past.length>80)app.history.past.shift();
      app.history.future=[];
      app.saves.put('history',app.history);
    }
    this.apply(patch);
  }
  action(key,anchor){
    const app=this.app;
    if(key==='sort')return this.tools(anchor);
    if(key.startsWith('order-')){
      this.change({sort:key.slice(6)});
      return notify('Список и лента · '+sorts[this.sort]+'. Расположение на полотне сохранено.');
    }
    if(key==='routes')return this.routeDialog();
    if(key==='import')return $('#tracksInput').click();
    if(key==='access')return app.linked.access();
    if(!app.photos.some(p=>!p.pending))return notify('Сначала добавьте фотографии.');
    if(key==='clocks')return clocks(this);
    if(key==='sensors')return sensorDialog(this,app.active);
    if(key==='refresh')return this.refresh(app.selected.length?app.selected:this.ready());
    if(key==='groups')return groupDialog(this);
  }
  info(p){return photoInfo(this,p);}
  async refresh(photos,legacy=false){
    if(legacy)photos=photos.filter(p=>!p.pending&&p.meta?.metadataVersion!==metadataVersion);
    if(!photos.length)return;
    const app=this.app,project=app.project;
    if(this.reading)return notify('Чтение EXIF уже выполняется.');
    this.reading=true;
    const job={id:crypto.randomUUID(),title:legacy?'Обновление EXIF':'Чтение EXIF',total:photos.length,done:0,progress:0};
    app.imports.set(job.id,job);app.showJobs();
    let failed=0,first='',index=0;
    const worker=async()=>{
      while(!job.cancelled&&index<photos.length){
        const photo=photos[index++];
        try{
          const {meta,tile}=await indexing.run('metadata',{...photoInput(photo),thumb:photo.tile?null:photo.thumb},{priority:-2});
          if(job.cancelled||project!==app.project||!app.byId(photo.id))return;
          photo.meta=refreshMetadata(photo.meta,meta);
          if(tile)photo.tile=tile;
          app.storePhotos([photo]);
        }catch(err){failed++;first||=explain(err);}
        job.done++;job.progress=job.done/job.total;
        if(job.done%24===0){
          app.showJobs();await app.saves.flush();await tick();
        }
      }
    };
    try{
      await Promise.all([worker(),worker()]);
      await app.saves.flush();
      const count=job.done-failed;
      notify((job.cancelled?'Остановлено. ':'')+'EXIF прочитан · '+plural(count)+(failed?' · ошибок '+failed+'. '+first:''),
        failed?'error':'success',failed?7000:3100);
    }finally{
      this.reading=false;app.imports.delete(job.id);
      this.invalidate();app.showJobs();app.board.tools();
      if(app.page==='detail')app.detail.film();
    }
  }
  async importTracks(files,show=true){
    if(!files.length)return;
    const app=this.app;
    if(!app.project)await app.createProject('Серия '+(app.projects.length+1));
    const abort=new AbortController();
    const job={id:crypto.randomUUID(),title:'Импорт GPX',total:files.length,done:0,progress:0,cancel:()=>abort.abort()};
    app.imports.set(job.id,job);app.showJobs();
    const messages=[];
    try{
      for(const file of files){
        if(job.cancelled)break;
        try{
          const track=await parseTrack(file,app.project.id,abort.signal,f=>{
            job.progress=(job.done+f)/job.total;app.showJobs();
          });
          abort.signal.throwIfAborted();
          await app.db.write({routes:[track]});
          this.tracks.push(track);
        }catch(e){if(e.name!=='AbortError')messages.push(file.name+' · '+explain(e));}
        job.done++;
      }
      this.invalidate(true);app.saveProject();
      if(show&&!job.cancelled)this.routeDialog(messages);
      else if(messages.length)notify(messages[0],'error');
    }finally{app.imports.delete(job.id);app.showJobs();}
  }
  routeDialog(errors=[]){
    const {app,tracks}=this,settings={...trackDefaults,...this.config.track};
    const fmt=t=>new Date(t).toISOString().slice(0,19).replace('T',' ');
    const lines=tracks.map((t,i)=>'<li><div><b class="cut">'+escape(t.name)+'</b><small>'+fmt(t.min)+' — '+
      (fmt(t.min).slice(0,10)===fmt(t.max).slice(0,10)?fmt(t.max).slice(11):fmt(t.max))+' UTC</small>'+
      '<small>GPX '+t.version+' · точек '+t.count+' · сегментов '+t.segments.length+(t.rejected?' · пропущено '+t.rejected:'')+'</small></div>'+
      button('delete-route','trash-2','Убрать трек из проекта','iconbtn','data-route="'+i+'"',16)+'</li>').join('');
    const dialog=modal({title:'GPS-треки',glyph:'route',size:'survey-dialog routes',
      body:'<div class="survey-stack"><div class="survey-row">'+button('load-route','file-up','Добавить GPX','secondary')+
        '<span class="muted">GPX 1.0 и 1.1 · локально</span></div>'+
        (errors.length?'<div class="form-error">'+errors.map(escape).join('<br>')+'</div>':'')+
        (lines?'<ul class="route-list">'+lines+'</ul>':'<p class="survey-note">Выберите один или несколько треков. Снимки без GPS получат примерные координаты по времени съёмки.</p>')+
        '<label class="check-line"><input id="trackEnabled" type="checkbox" '+(settings.enabled?'checked':'')+'>Дополнять GPS из треков</label>'+
        '<div class="survey-grid"><label class="field">Макс. интервал, с<input type="number" id="trackGap" min="1" max="3600" value="'+settings.maxGap+'"></label>'+
        '<label class="field">Скорость до, м/с<input type="number" id="trackSpeed" min="1" max="500" step="any" value="'+settings.maxSpeed+'"></label></div>'+
        '<div class="survey-note" id="trackBreakdown" role="status"></div>'+
        '<p class="muted">Координаты EXIF имеют приоритет. Точки между сегментами и за пределами трека пропускаются. Курс движения не задаёт направление объектива.</p></div>',
      footer:button('route-time','clock','Часы камер','quiet')+'<span class="grow"></span>'+button('close-dialog','','Закрыть','secondary')+button('route-apply','check','Применить','primary')});
    const read=()=>({enabled:$('#trackEnabled').checked,maxGap:$('#trackGap').valueAsNumber,maxSpeed:$('#trackSpeed').valueAsNumber});
    const valid=()=>['#trackGap','#trackSpeed'].every(s=>$(s).value&&$(s).checkValidity());
    let generation=0;
    const preview=async()=>{
      const ticket=++generation,out=$('#trackBreakdown');
      const validInputs=valid();
      $('[data-action=route-apply]',dialog).disabled=!validInputs;
      if(!validInputs){out.textContent='Разрыв от 1 до 3600 с, скорость от 1 до 500 м/с.';return;}
      const runs=buildTrackIndex(tracks,read());
      const stats={native:0,gpx:0,unknown:0,out:0,missing:0};
      let i=0;
      for(const p of this.ready()){
        if(++i%1500===0){await tick();if(ticket!==generation||!out.isConnected)return;}
        const {corrected,utcMs,gps}=exposurePosition(p,app.project,runs);
        if(hasLocation(p.meta.gps))stats.native++;
        else if(hasLocation(gps))stats.gpx++;
        else if(!corrected)stats.missing++;
        else if(utcMs==null)stats.unknown++;
        else stats.out++;
      }
      out.innerHTML='<strong>Из GPX ≈ '+stats.gpx+'</strong> · из EXIF '+stats.native+' · вне треков или в разрыве '+stats.out+
        '<br>Без смещения UTC '+stats.unknown+' · без даты '+stats.missing;
    };
    const save=()=>{if(!valid())return false;this.change({track:read()},'Настройки GPX');return true;};
    $('.modal-content',dialog).oninput=()=>run(preview);
    $('[data-action=load-route]',dialog).onclick=()=>{if(save())$('#tracksInput').click();};
    $('[data-action=route-time]',dialog).onclick=()=>{if(save()){closeDialog();this.action('clocks');}};
    $('[data-action=route-apply]',dialog).onclick=()=>{if(save())closeDialog();};
    for(const button of dialog.querySelectorAll('[data-route]'))button.onclick=()=>run(async()=>{
      const t=tracks[Number(button.dataset.route)];
      if(button.dataset.armed!=='1'){
        button.dataset.armed='1';button.className='secondary';button.textContent='Убрать';
        button.setAttribute('aria-label','Подтвердить удаление трека');return;
      }
      if(!save())return;
      button.disabled=true;await app.db.write({},{routes:[t.id]});
      this.tracks=this.tracks.filter(track=>track.id!==t.id);
      this.invalidate(true);app.saveProject();this.routeDialog();
    });
    run(preview);
  }
}
