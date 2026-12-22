import {$,button,icon,escape,plural,popup,item,askName,confirmAction,bindDrag,disposableURLs,closePopup,notify} from './common.js';
import {clamp} from '../core/settings.js';

export class ProjectRail {
  constructor(app){
    this.app=app;
    this.el=$('#catalog');
    this.rows=new Map();
    this.visible=new Set();
    this.urls=disposableURLs();
    this.room=matchMedia('(min-width: 1190px)');
    this.room.onchange=()=>{this.floating=false;this.layout();};
    this.observer=new IntersectionObserver(entries=>{
      for(const e of entries) {
        const id=e.target.dataset.photo;
        if(this.rows.get(id)!==e.target) continue;
        if(e.isIntersecting) {
          this.visible.add(id);
          this.loadCover(this.app.byId(id));
        } else this.unloadCover(id);
      }
    },{root:this.el,rootMargin:'40px'});
    document.addEventListener('pointerdown',e=>{
      if(this.floating&&!e.target.closest('#catalog,[data-action="rail-toggle"],#popover,dialog')) this.hideFloating();
    },true);
  }
  get shown(){return this.app.page==='board'&&(this.room.matches?this.app.prefs.sidebar!==false:this.floating);}
  init(){
    this.reset();
    this.el.innerHTML='<section class="cat-upper"><div class="cat-heading"><h2>Коллекции</h2><span class="cat-count"></span><span class="grow"></span>'+
      button('rail-new','plus','Создать коллекцию','iconbtn','',17)+'</div><div id="filters"></div></section>'+
      '<div id="divider" role="separator" aria-orientation="horizontal" aria-label="Высота списка коллекций" tabindex="0"></div>'+
      '<section class="cat-lower"><div class="cat-heading"><h2>Кадры</h2><span class="cat-count"></span><span class="grow"></span>'+
      button('rail-search','search','Найти кадр','iconbtn','',16)+'</div>'+
      '<div class="cat-search" hidden><input id="findPhoto" type="search" aria-label="Имя файла" autocomplete="off">'+button('rail-search','x','Закрыть поиск','iconbtn','',15)+'</div>'+
      '<div id="catList"></div></section>';
    const divider=$('#divider');
    const size=height=>{
      const v=clamp(height,118,Math.max(120,this.el.clientHeight-165));
      this.el.style.setProperty('--split',v+'px');
      divider.setAttribute('aria-valuenow',Math.round(v));
      this.app.prefs.split=v;
    };
    if(this.app.prefs.split)this.el.style.setProperty('--split',this.app.prefs.split+'px');
    divider.onpointerdown=e=>{
      const original=$('.cat-upper',this.el).offsetHeight;
      bindDrag(e,q=>size(original+q.clientY-e.clientY),()=>this.app.persistPrefs());
    };
    divider.onkeydown=e=>{
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        e.stopPropagation();e.preventDefault();
        size($('.cat-upper',this.el).offsetHeight+(e.key==='ArrowDown'?20:-20));
        this.app.persistPrefs();
      }
    };
    $('#findPhoto').oninput=()=>this.list();
    const catalog=$('#catList');
    catalog.onscroll=()=>{
      if(this.listed?.length>120&&!this.frame)this.frame=requestAnimationFrame(()=>{
        this.frame=null;
        if(catalog.isConnected&&this.shown)this.renderRows(catalog);
      });
    };
    this.resize=new ResizeObserver(()=>{if(this.listed?.length>120&&this.shown)this.renderRows(catalog);});
    this.resize.observe(catalog);
    $('#findPhoto').onkeydown=e=>{if(e.key==='Escape') {e.stopPropagation();this.search();}};
    this.layout();
  }
  reset(){
    cancelAnimationFrame(this.frame);this.frame=null;this.resize?.disconnect();this.listed=null;
    this.observer.disconnect();this.urls.clear();this.visible.clear();this.rows.clear();
    this.el.replaceChildren();this.el.style.removeProperty('--split');
    this.floating=false;this.members=null;this.filters=null;
  }
  layout(){
    const app=this.app;
    const visible=!!this.shown;
    app.app.classList.toggle('with-catalog',visible);
    this.el.hidden=!visible;
    $('[data-action=rail-toggle]')?.setAttribute('aria-pressed',visible);
    if(visible&&$('#catList')) this.refresh();
    if(!visible) for(const id of [...this.visible]) this.unloadCover(id);
  }
  hideFloating(){
    if(!this.floating)return;
    this.floating=false;this.layout();
  }
  toggle(){
    if(this.room.matches){
      this.app.prefs.sidebar=!this.shown;
      this.app.persistPrefs();
    } else this.floating=!this.floating;
    this.layout();
  }
  refresh(){
    if(!this.shown||!$('#filters'))return;
    const app=this.app,f=app.board.filter;
    const all=app.photos,collections=app.project.collections||[];
    const counts=new Map();let good=0,bad=0;
    for(const p of all){
      if(p.flag===1)good++;
      else if(p.flag===-1)bad++;
      for(const id of p.collections)counts.set(id,(counts.get(id)||0)+1);
    }
    const groups=[
      ['all','images','Все кадры',all.length],
      ['yes','flag','Отобранные',good],
      ['no','flag-off','Отклонённые',bad],
      ...collections.map(c=>[c.id,'folder',c.name,counts.get(c.id)||0,true])
    ];
    const chosen=f.collection!=='all'?f.collection:f.flag==='1'?'yes':f.flag==='-1'?'no':f.flag==='all'&&!f.stars?'all':'';
    const key=JSON.stringify([chosen,groups]);
    if(this.filters!==key){
      this.filters=key;
      $('.cat-upper .cat-count').textContent=collections.length;
      $('#filters').innerHTML=groups.map(([id,glyph,name,count,user])=>
        '<div class="cat-item" data-folder="'+id+'" '+(id===chosen?'aria-current="true"':'')+'>'+
        '<button data-action="rail-filter" title="'+escape(name)+'">'+icon(glyph,15)+'<span class="cut">'+escape(name)+'</span><small>'+count+'</small></button>'+
        (user?button('rail-more','ellipsis','Действия с коллекцией','iconbtn','',14):'')+'</div>').join('');
    }
    this.list();
  }
  search(){
    const area=$('.cat-search'),field=$('#findPhoto');
    area.hidden=!area.hidden;
    if(area.hidden){field.value='';this.list();}
    else field.focus();
  }
  list(){
    const app=this.app,el=$('#catList');
    if(!this.shown||!el)return;
    const query=$('#findPhoto').value.trim().toLowerCase();
    const list=app.board.list();
    this.listed=query?list.filter(p=>p.name.toLowerCase().includes(query)):list;
    if(this.lastQuery!==query){el.scrollTop=0;this.lastQuery=query;}
    $('.cat-lower .cat-count').textContent=this.listed.length;
    this.renderRows(el);
  }
  renderRows(el){
    const {app,listed}=this;
    if(!listed)return;
    const virtual=listed.length>120,stride=55;
    const count=virtual?Math.ceil(el.clientHeight/stride)+14:listed.length;
    const start=virtual?Math.min(Math.max(0,listed.length-count),Math.max(0,Math.floor(el.scrollTop/stride)-7)):0;
    const photos=virtual?listed.slice(start,start+count):listed;
    const ids=photos.map(p=>p.id);
    const key=listed.length+'/'+start+'/'+ids.join(',');
    if(!photos.length){
      this.clearRows();
      el.innerHTML=app.photos.length?'<div class="cat-empty">'+icon('folder-search',28)+'<strong>Нет совпадений</strong>'+
        (query?button('rail-search','','Закрыть поиск','quiet'):button('clear-filter','','Сбросить фильтр','quiet'))+'</div>':
        '<div class="cat-empty">'+icon('gallery-vertical-end',34)+'<strong>Здесь будут кадры</strong><p>Добавьте фотографии<br>или папку с диска.</p>'+
        button('add-files','plus','Добавить фото','secondary','',15)+'</div>';
      return;
    }
    if(this.members!==key) {
      this.members=key;
      const keys=new Set(ids);
      for(const [id,row] of this.rows) if(!keys.has(id)){
        this.unloadCover(id);this.observer.unobserve(row);this.rows.delete(id);
      }
      const fragment=document.createDocumentFragment();
      const spacer=n=>{
        if(n<=0)return;
        const node=document.createElement('div');
        node.style.height=(n*stride)+'px';node.setAttribute('aria-hidden','true');fragment.append(node);
      };
      spacer(start);
      for(const p of photos) {
        let row=this.rows.get(p.id);
        if(!row) {
          row=document.createElement('button');row.className='cat-photo';
          row.dataset.photo=p.id;row.setAttribute('aria-label',p.name);
          row.innerHTML='<span class="cat-img"></span><span class="cat-label"><span class="cut">'+escape(p.name)+'</span><small></small></span>';
          row.onclick=e=>this.choose(p.id,e);
          row.ondblclick=()=>app.openDetail(p.id);
          this.rows.set(p.id,row);this.observer.observe(row);
        }
        fragment.append(row);
      }
      spacer(listed.length-start-photos.length);
      el.replaceChildren(fragment);
    }
    for(const p of photos)this.update(p);
  }
  update(p){
    const row=this.rows.get(p.id);
    if(!row)return;
    const label=row.querySelector('.cat-label .cut');
    if(label.textContent!==p.name){label.textContent=p.name;row.setAttribute('aria-label',p.name);}
    const selected=this.app.selection.has(p.id);
    row.classList.toggle('current',this.app.activeId===p.id);
    row.classList.toggle('chosen',selected);
    row.setAttribute('aria-pressed',selected);
    const first=p.pending&&this.app.pendingFocus?.id===p.id;
    row.classList.toggle('priority',!!first);
    row.setAttribute('aria-busy',String(!!p.pending));
    const time=this.app.survey.subtitle(p);
    const score=[p.flag,p.rating,p.meta?.width,p.meta?.height,!!p.pending,!!first,time,p.association?.status].join('/');
    if(row.score!==score){
      row.score=score;
      $('small',row).innerHTML=p.pending?(first?'В приоритете…':'Импорт…'):(p.flag?icon(p.flag===1?'flag':'flag-off',11):'')+
        (p.association?.referencePhotoId?icon('link',11):'')+
        (p.rating?'★'.repeat(p.rating)+(time?' · ':''):'')+
        (time?escape(time):p.rating?'':p.meta.width+' × '+p.meta.height);
    }
    if(this.visible.has(p.id)) this.loadCover(p);
  }
  loadCover(photo){
    const node=this.rows.get(photo?.id);
    if(node&&photo?.meta&&!photo.pending&&!photo.thumb&&this.app.catalogOnly){
      $('.cat-img',node).textContent=photo.meta.format;
      return;
    }
    if(!node||!photo?.thumb||node.thumb===photo.thumb) return;
    if(node.source)this.urls.drop(node.source);
    node.thumb=photo.thumb;node.source=this.urls.add(photo.thumb);
    $('.cat-img',node).innerHTML='<img alt="" decoding="async" src="'+node.source+'">';
  }
  unloadCover(id){
    const node=this.rows.get(id);this.visible.delete(id);
    if(!node)return;
    if(node.source)this.urls.drop(node.source);
    node.thumb=node.source=null;
    $('.cat-img',node).replaceChildren();
  }
  clearRows(){
    this.urls.clear();this.observer.disconnect();this.rows.clear();this.members=null;this.visible.clear();
  }
  choose(id,e){
    const app=this.app,b=app.board,prior=app.activeId;
    if(app.byId(id)?.pending){app.prioritize(id,e.detail>=2);this.hideFloating();return;}
    let ids=[id];
    if(e.shiftKey&&prior){
      const all=this.listed.map(p=>p.id),a=all.indexOf(prior),j=all.indexOf(id);
      if(a>=0) ids=all.slice(Math.min(a,j),Math.max(a,j)+1);
    } else if(e.ctrlKey||e.metaKey) {
      const set=new Set(app.selection);
      if(set.has(id))set.delete(id);else set.add(id);ids=[...set];
    }
    this.hideFloating();
    app.select(ids,id);
    if(app.activeId===id) {
      requestAnimationFrame(()=>{
        if(app.page!=='board'||app.activeId!==id)return;
        const box=b.nodes.get(id)?.getBoundingClientRect(),r=b.root.getBoundingClientRect();
        if(!box||box.right<=r.left||box.left>=r.right||box.bottom<=r.top||box.top>=r.bottom)b.fit();
      });
    }
  }
  filter(id){
    const b=this.app.board;
    b.filter={stars:0,collection:['all','yes','no'].includes(id)?'all':id,flag:id==='yes'?'1':id==='no'?'-1':'all'};
    b.applyFilter();this.hideFloating();
  }
  create(photos=this.app.selected){
    const app=this.app,project=app.project;
    askName({title:'Новая коллекция',label:photos.length?'Название · '+plural(photos.length):'Название',value:'Коллекция '+((project.collections?.length||0)+1),onSubmit:name=>{
      const c={name,id:crypto.randomUUID()};
      (project.collections??=[]).push(c);
      if(photos.length) app.assignCollection(photos,c.id);
      app.saveProject();this.refresh();notify('Коллекция создана · '+name,'success');
    }});
  }
  action(key,el){
    const app=this.app,b=app.board,project=app.project;
    if(key==='toggle')return this.toggle();
    if(key==='search')return this.search();
    if(key==='new')return this.create();
    const id=el?.closest('[data-folder]')?.dataset.folder||this.context;
    if(key==='filter')return this.filter(id);
    const c=project.collections?.find(c=>c.id===id);
    if(!c)return;
    if(key==='more'){
      this.context=c.id;
      return popup(el,(app.selected.length?item('rail-assign','folder-plus','Добавить выбранные'):'')+
        item('rail-name','pencil','Переименовать')+'<hr>'+item('rail-delete','trash-2','Удалить коллекцию','','style="color:var(--danger)"'));
    }
    closePopup();
    if(key==='name')return askName({title:'Переименовать коллекцию',value:c.name,cta:'Переименовать',onSubmit:name=>{
      c.name=name;app.saveProject();b.tools();
    }});
    if(key==='assign'){app.assignCollection(app.selected,c.id);this.refresh();return;}
    if(key==='delete')confirmAction('Удалить коллекцию?','Все кадры останутся в проекте.','Удалить',()=>{
      project.collections=project.collections.filter(x=>x.id!==id);
      const affected=app.photos.filter(p=>p.collections.includes(id));
      for(const p of affected){
        p.collections=p.collections.filter(v=>v!==id);b.update(p);
      }
      for(const command of [...app.history.past,...app.history.future])for(const row of command.rows)
        for(const entry of [row.before,row.after]) if(entry.collections)entry.collections=entry.collections.filter(v=>v!==id);
      app.saves.put('history',app.history);app.storePhotos(affected);app.saveProject();
      if(b.filter.collection===id)b.clearFilter();else b.tools();
    },c.name);
  }
}

