import {speedButton} from './performance.js';
import {installProductInfo} from './about.js';
import {$,$$,escape,icon,button,brand,separator,plural,fmtDate,modal,askName,disposableURLs,confirmAction,popup,item,run,notify} from './common.js';
import {spline} from '../engine/math.js';
import {indexing,photoInput} from '../core/pool.js';
import {ranges,curveKeys,displayNumber} from '../core/settings.js';

const firstProject='<img src="./assets/first-project.png" class="empty-art" width="520" height="306" alt="" draggable="false">';

const tabs=[['projects','layout-dashboard','Проекты'],['favorites','heart','Избранное'],['styles','swatch-book','Пресеты']];
export class Home {
  constructor(app) {
    this.app=app;this.tab='projects';this.query='';this.searching=false;
    this.urls=disposableURLs();this.covers=new Map();
  }
  show(tab=this.tab){
    this.tab=tab;this.query='';this.searching=false;
    const app=this.app;
    $('#app').dataset.page='home';
    $('#home').hidden=false;$('#desk').hidden=true;
    $('#top').innerHTML=brand+'<nav class="home-nav" aria-label="Разделы AirFrames">'+
      tabs.map(([key,glyph,title])=>button('home-'+key,glyph,title,'',this.tab===key?'aria-current="page"':'')).join('')+
      '</nav><div class="grow"></div><div class="home-tools row">'+
      button('add-folder','folder-input','Импортировать папку')+separator+
      button('search','search','Поиск · Ctrl F')+speedButton()+button('settings','settings','Настройки')+
      button('help','circle-question-mark','Справка и клавиши')+'</div>';
    installProductInfo($('.home-tools'),$('#top .brand img'));
    $('#home').innerHTML='<div id="shelf"><div class="shelf-heading"></div><div id="entries"></div></div>';
    $('#home').scrollTop=0;
    this.heading();this.grid();
    if(app.project) this.urls.clear();
  }
  heading() {
    const library=this.tab==='styles',favorite=this.tab==='favorites';
    const title=library?'Пресеты':favorite?'Избранное':'Мои проекты';
    document.title='AirFrames — '+title;
    const all=this.app.projects;
    const tools=library?button('import-xmp','file-up','Импорт XMP','primary'):all.length&&!favorite?
      button('add-files','image-plus','Импорт фото','secondary')+button('new','plus','Новый проект','primary'):'';
    $('.shelf-heading').innerHTML='<h1>'+title+'</h1><div class="row">'+
      (this.searching?'<label class="shelf-search">'+icon('search',16)+'<input id="shelfSearch" type="search" aria-label="Поиск по названию" autocomplete="off"></label>'+button('search','','Закрыть','quiet'):tools)+'</div>';
    if(this.searching){
      const input=$('#shelfSearch');input.value=this.query;input.focus();
      input.oninput=()=>{this.query=input.value;this.grid();};
    }
  }
  grid(){
    this.urls.clear();
    const library=this.tab==='styles',fav=this.tab==='favorites';
    const list=library?this.app.presets:this.app.projects.filter(p=>!fav||p.pinned).sort((a,b)=>b.modified-a.modified);
    const visible=list.filter(p=>p.name.toLowerCase().includes(this.query.trim().toLowerCase()));
    const el=$('#entries');
    el.className=visible.length?'card-grid':!list.length&&!fav&&!library?'landing':'empty';
    if(visible.length) {
      el.innerHTML=visible.map(p=>library?this.preset(p):this.card(p)).join('');
      if(!library)for(const project of visible)this.queueCover(project);
    } else if(!list.length&&!fav&&!library) {
      el.innerHTML=firstProject+
        '<h2>Создайте первый проект</h2><p>Отберите лучшие кадры на одном полотне. <br>Проявите RAW и экспортируйте всю серию.</p>'+
        '<div class="row">'+button('new','plus','Новый проект','primary')+button('add-files','folder','Импорт фото','secondary')+'</div>';
    } else if(list.length){
      el.innerHTML=icon('folder-search',48)+'<h2>Ничего не найдено</h2><p>Проверьте название или сократите запрос.</p>'+button('reset-query','rotate-ccw','Сбросить поиск','secondary');
    } else {
      el.innerHTML=icon('heart',52)+'<h2>Добавьте любимые проекты</h2><p>Откройте меню проекта и выберите «В избранное».</p><div class="row">'+button('home-projects','layout-dashboard','К проектам','secondary')+'</div>';
    }
  }
  stopCover(id){
    this.covers.delete(id);
    indexing.cancelPending('home-cover-'+id);
  }
  queueCover(project) {
    const {id,coverId,coverRevision}=project;
    if(!coverId||project.coverDrawn===coverRevision||this.covers.has(id))return;
    const ticket=Symbol();
    this.covers.set(id,ticket);
    const current=()=>this.covers.get(id)===ticket&&project.coverId===coverId&&
      project.coverRevision===coverRevision&&this.app.projects.includes(project);
    run(async()=>{
      try{
        if(!await this.app.canDevelop())return;
        const photo=await this.app.db.get('photos',coverId);
        if(!current()||!photo||photo.revision!==coverRevision)return;
        const {thumb}=photo.thumbRevision===coverRevision&&photo.thumb?photo:
          await indexing.run('thumbnail',photoInput(photo),{priority:-3,key:'home-cover-'+id});
        if(!current())return;
        const old={cover:project.cover,coverDrawn:project.coverDrawn};
        Object.assign(project,{cover:thumb,coverDrawn:coverRevision});
        let written=false;
        try{written=await this.app.db.commitCover(id,coverId,coverRevision,thumb);}
        finally{if(!written&&current())Object.assign(project,old);}
        if(!written||!current()||this.app.page!=='home')return;
        const card=$$('.project-card').find(el=>el.dataset.id===id);
        const img=card&&$('.cover img',card);
        if(img){
          const last=img.src;
          img.src=this.urls.add(thumb);
          this.urls.drop(last);
        }
      }catch(error){
        if(current())throw error;
      }finally{
        if(this.covers.get(id)===ticket)this.covers.delete(id);
      }
    });
  }
  card(p) {
    return '<article class="project-card" data-id="'+escape(p.id)+'"><button class="open" data-action="open-project">'+
      '<span class="cover">'+(p.cover?'<img alt="" src="'+this.urls.add(p.cover)+'">':icon('images',44))+'</span>'+
      '<span class="caption"><strong class="cut" title="'+escape(p.name)+'">'+escape(p.name)+'</strong><small>'+plural(p.count)+'  ·  '+fmtDate(p.modified)+'</small></span></button>'+
      (p.pinned?'<span class="pinned">'+icon('heart',15)+'</span>':'')+button('project-menu','ellipsis','Действия с проектом','iconbtn more')+'</article>';
  }
  preset(p){
    const s=p.values, curve=spline(s.ToneCurvePV2012||[[0,0],[255,255]]);
    const d=Array.from({length:101},(_,x)=>(x?'L':'M')+x+' '+(100-curve(2.55*x)/2.55).toFixed(2)).join('');
    const art='<svg viewBox="-1 -1 102 102" fill="none" aria-hidden="true"><path stroke="#ffffff29" d="M0 0H100V100H0ZM0 25H100M0 50H100M0 75H100M25 0V100M50 0V100M75 0V100"/><path d="'+d+'" stroke="#b2d5f5" stroke-width="1.75"/></svg>';
    return '<article class="style-card" data-id="'+escape(p.id)+'"><button data-action="inspect-style"><span class="style-art">'+art+'<em>'+
      displayNumber('Exposure2012',s.Exposure2012||0)+'</em></span><span class="caption"><strong class="cut">'+escape(p.name)+'</strong>'+
      '<small>'+(s.ConvertToGrayscale?'Чёрно-белый':'Цветной')+' · '+(p.builtin?'Встроенный':'Импортирован')+'</small></span></button></article>';
  }
  describe(p) {
    const rows=Object.keys(p.values).map(key=>{
      const i=curveKeys.indexOf(key);
      const label=i>=0?'Кривая '+['RGB','R','G','B'][i]:ranges[key]?.name||(key==='ConvertToGrayscale'?'Чёрно-белый режим':'Стиль виньетки');
      const value=i>=0?p.values[key].map(pair=>pair.join(', ')).join(' · '):ranges[key]?displayNumber(key,p.values[key]):key==='ConvertToGrayscale'?(p.values[key]?'Да':'Нет'):p.values[key];
      return '<div><span>'+escape(label)+'<small>'+key+'</small></span><strong>'+escape(value)+'</strong></div>';
    });
    const el=modal({title:p.name,glyph:'swatch-book',body:'<p class="modal-copy">Выберите фотографию на полотне и откройте «Пресеты», чтобы увидеть результат на своём кадре.</p><div class="tag-table">'+rows.join('')+'</div>',
      footer:(!p.builtin?button('remove-style','trash-2','Удалить','quiet danger'):'')+'<span class="grow"></span>'+button('close-dialog','','Закрыть','secondary')});
    const del=$('[data-action="remove-style"]',el);
    if(del) del.onclick=()=>confirmAction('Удалить пресет?',p.name+' исчезнет из библиотеки. Проявленные кадры сохранят свои настройки.','Удалить',async()=>{
      await this.app.db.write({},{presets:[p.id]});
      this.app.presets=this.app.presets.filter(q=>q.id!==p.id);
      this.grid();
    });
  }
  create(){askName({title:'Новый проект',value:'Проект '+(this.app.projects.length+1),onSubmit:name=>this.app.createProject(name)});}
  rename(p) {
    askName({title:'Переименовать проект',value:p.name,cta:'Переименовать',onSubmit:async name=>{
      p.name=name;p.modified=Date.now();await this.app.db.write({projects:[p]});
      if(this.app.project) this.app.header();else this.grid();
    }});
  }
  async action(key,target) {
    if(key.startsWith('home-')) return this.show(key.slice(5));
    const id=target?.closest('[data-id]')?.dataset.id||this.menuId;
    const p=this.app.projects.find(p=>p.id===id);
    switch(key) {
      case 'new':return this.create();
      case 'open-project':return this.app.openProject(p);
      case 'search':
        this.searching=!this.searching;this.query='';this.heading();this.grid();
        if(!this.searching)$('#top [data-action=search]').focus({preventScroll:true});
        break;
      case 'reset-query':
        this.query='';$('#shelfSearch').value='';$('#shelfSearch').focus();this.grid();break;
      case 'inspect-style':return this.describe(this.app.presets.find(p=>p.id===id));
      case 'project-menu':
        this.menuId=p.id;
        return popup(target,item('rename-project','pencil','Переименовать')+
          item('favorite','heart',p.pinned?'Убрать из избранного':'В избранное')+
          '<hr>'+item('delete-project','trash-2','Удалить проект','','style="color:var(--danger)"'));
      case 'rename-project':return this.rename(p);
      case 'favorite':p.pinned=!p.pinned;await this.app.db.write({projects:[p]});return this.grid();
      case 'delete-project':return confirmAction('Удалить проект?',p.count?'Кадры и история правок будут удалены из каталога. Файлы в исходной папке останутся на месте.':'Проект пуст. После удаления его нельзя будет восстановить.','Удалить',async()=>{
        this.stopCover(p.id);
        const pending=await this.app.db.deleteProject(p.id);
        this.app.projects=this.app.projects.filter(x=>x!==p);
        this.heading();this.grid();
        if(pending)this.app.cleanupNotice(pending);
        else notify('Проект удалён');
      },p.name);
    }
  }
}
