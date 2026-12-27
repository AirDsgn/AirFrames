import {$,escape,button,icon,plural,bindDrag,popup,item,separator,closePopup,disposableURLs,show} from './common.js';
import {sizeOf} from '../engine/geometry.js';
import {clamp} from '../core/settings.js';
import {stars} from './detail.js';
import {inlineName} from './rename.js';
import {BoardWindow} from './board-window.js';

const modifier=e=>e.ctrlKey||e.metaKey||e.shiftKey;
const icons={select:'mouse-pointer-2',hand:'hand',align:'grid-2x2',center:'scan',add:'image-plus'};
const labels={select:'Выбор',hand:'Рука',align:'В сетку',center:'Вписать',add:'Добавить'};
const emptyFilter=()=>({stars:0,flag:'all',collection:'all'});
// The same controls are available for a single card without selecting it,
// or for the entire selection in the board context menu.
function ratings(p,prefix=''){
  return stars(p.rating,prefix+'rate')+separator+
    button(prefix+'flag','flag','Отобрать','iconbtn','aria-pressed="'+(p.flag===1)+'"',15)+
    button(prefix+'reject','flag-off','Отклонить','iconbtn','aria-pressed="'+(p.flag===-1)+'"',15);
}
function cardControls(p){
  return '<div class="frame-actions" role="group" data-card-id="'+p.id+'" aria-label="Отбор · '+escape(p.name)+'">'+
    ratings(p,'frame-')+
    button('frame-collection','folder-plus','В коллекцию','frame-folder','data-hint="В коллекцию" aria-haspopup="dialog"',15)+'</div>';
}
const captionHeight=prefs=>prefs.cardTools?prefs.names?55:34:prefs.names?34:0;
export class Board {
  constructor(app) {
    this.app=app;
    this.root=$('#board');this.world=$('#world');this.paper=$('#paper');this.box=$('#marquee');
    this.nodes=new Map();this.urls=disposableURLs();this.visible=new Set();
    this.window=new BoardWindow(this);
    this.filter=emptyFilter();this.hand=false;this.pointers=new Map();
    this.ctrl=false;
    this.observer=new IntersectionObserver(entries=>{
      for(const e of entries) {
        const id=e.target.dataset.id;
        if(!this.nodes.has(id)||this.nodes.get(id)!==e.target) continue;
        if(e.isIntersecting){
          this.visible.add(id);this.cover(id);
          if(this.app.page==='board'&&this.app.activeId===id)this.app.render();
        } else {
          this.visible.delete(id);this.unload(id);
          if(this.app.page==='board'&&this.app.activeId===id){
            this.app.invalidate();this.app.trimPreview();
          }
        }
      }
      this.app.runThumbnails();
    },{root:this.root,rootMargin:'70px'});
    const dockBtn=id=>button('board-'+id,icons[id],labels[id],'dock-btn','',18);
    $('#boardEmpty').innerHTML='<div class="empty"><img class="empty-frame" src="./assets/camera.png" alt="" width="236" height="165"><h2>Добавьте фотографии</h2>'+
      '<p>Перетащите на полотно отдельные кадры<br>или папку со всей съёмкой.</p><div class="row">'+button('add-files','plus','Выбрать фото','primary')+button('add-folder','folder','Добавить папку','secondary')+'</div></div>';
    $('#dock').innerHTML=dockBtn('select')+dockBtn('hand')+separator+dockBtn('add')+dockBtn('align')+dockBtn('center');
    $('#boardZoom').innerHTML=button('board-controls','panel-bottom','Скрыть панель под фото','iconbtn','aria-pressed="true"',17)+separator+
      button('minus','minus','Уменьшить')+'<button data-action="board-percent" class="numeric" id="zoomValue" aria-label="Масштаб полотна"></button>'+button('plus','plus','Увеличить');
    this.setTool(false);
    this.root.addEventListener('wheel',e=>this.wheel(e),{passive:false});
    this.root.addEventListener('pointerdown',e=>this.down(e));
    this.root.addEventListener('pointermove',e=>this.touchMove(e),{passive:true});
    for(const name of ['pointerup','pointercancel']) this.root.addEventListener(name,e=>{
      this.pointers.delete(e.pointerId);
      if(!this.pointers.size) this.pinch=null;
    });
    this.root.addEventListener('contextmenu',e=>{
      if(e.target.closest('button')) return;
      e.preventDefault();
      const id=(e.target.closest('.photo-card')||this.window.hit(e))?.dataset.id;
      if(id&&!this.app.selection.has(id)) this.app.select([id],id);
      const selected=this.app.selection.size;
      popup({left:e.clientX,right:e.clientX,top:e.clientY,bottom:e.clientY},
        (selected?'<div class="row pop-rating">'+ratings(this.app.active)+'</div><hr>'+
        (this.app.catalogOnly?item('detail','info','Сведения о кадре','Space'):item('detail','maximize-2','Открыть кадр','Space'))+
        item('fit-selection','scan','К выделению','F')+'<hr>'+
        (this.app.catalogOnly?'':item('auto-light','sparkles','Автокорректировка'))+
        (this.app.catalogOnly?'':item('copy','copy','Копировать настройки','Ctrl C')+item('paste','clipboard-paste','Применить настройки','Ctrl V'))+
        item('add-collection','folder-plus','В коллекцию')+'<hr>'+item('remove','trash-2','Удалить из проекта','Del','style="color:var(--danger)"'):
        item('add-files','image-plus','Добавить фотографии')+item('add-folder','folder-open','Добавить папку')+
        item('board-align','grid-2x2','Выровнять по сетке')+item('fit-all','scan','Вписать всё')));
    });
    this.resize=new ResizeObserver(()=>this.resized());
    this.resize.observe(this.root);
  }
  get view(){return this.app.project?.view;}
  reset() {
    this.window.reset();
    this.observer.disconnect();this.nodes.clear();this.visible.clear();this.urls.clear();
    this.world.replaceChildren(this.paper);this.sheet=null;this.filter=emptyFilter();this.oldSize=null;this.fitOnReturn=false;this.lastTap=null;
    this.setTool(false);
  }
  matches(p) {
    const f=this.filter;
    return (p.rating||0)>=f.stars && (f.flag==='all'||f.flag===String(p.flag||0)) &&
      (f.collection==='all'||p.collections?.includes(f.collection));
  }
  list(){return this.app.survey.ordered().filter(p=>this.matches(p));}
  get minimumZoom(){return this.app.photos.length>1200 ? .0008 : .0125;}
  init() {
    this.reset();
    for(const p of this.app.photos) this.add(p);
    this.tools();this.resized();this.draw();
  }
  setTool(hand) {
    this.hand=hand;
    this.root.classList.toggle('hand',hand);
    for(const [key,on] of [['select',!hand],['hand',hand]]) $('[data-action="board-'+key+'"]').setAttribute('aria-pressed',on);
  }
  tools() {
    if(this.window.large||this.window.enabled){this.window.invalidate();this.draw();}
    const all=this.app.photos.length,n=this.list().length,selected=this.app.selection.size;
    const filtered=this.filter.stars||this.filter.flag!=='all'||this.filter.collection!=='all';
    const collection=this.app.project?.collections?.find(c=>c.id===this.filter.collection);
    $('#boardTools').innerHTML='<div class="filterbar">'+button('filter','list-filter',collection?.name||'Фильтр','quiet','aria-pressed="'+!!filtered+'"')+
      (filtered?button('clear-filter','x','Сбросить фильтр','iconbtn','',15):'')+
      button('survey-sort','arrow-up-down','Сортировка и группировка','iconbtn','aria-pressed="'+(this.app.survey.sort!=='import')+'"',16)+
      '<span class="count numeric">'+(selected?'Выбрано '+selected+' из '+n:filtered?n+' из '+all:plural(n))+'</span></div>'+
      (selected>1&&!this.app.catalogOnly?'<div class="batch-tools">'+
        button('batch-light','sparkles','Автокорректировка','quiet batch-apply batch-light',
          'data-hint="Подобрать свет отдельно для каждого кадра"'+(this.app.autoJob||this.app.exporter.busy?' disabled':''),16)+
        button('paste','clipboard-paste','Применить ко всем выбранным','quiet batch-apply','data-hint="Применить ко всем выбранным"'+(this.app.prefs.clipboard?'':' disabled'),16)+'</div>':'');
    show($('#boardTools'),!!all);
    show($('#boardEmpty'),!all);
    show($('#boardFiltered'),all>0&&!n);
    $('#dock [data-action="board-align"]').disabled=!all;
    $('#dock [data-action="board-center"]').disabled=!n;
    this.paper.classList.toggle('no-dots',!this.app.prefs.dots);
    this.root.classList.toggle('no-caption',!this.app.prefs.names);
    this.root.classList.toggle('with-frame-actions',this.app.prefs.cardTools);
    const toggle=$('[data-action="board-controls"]',this.root);
    toggle.setAttribute('aria-pressed',this.app.prefs.cardTools);
    toggle.dataset.hint=this.app.prefs.cardTools?'Скрыть панель под фото':'Показать панель под фото';
    toggle.setAttribute('aria-label',toggle.dataset.hint);
    this.app.rail.refresh();
  }
  toggleControls(){
    this.app.prefs.cardTools=!this.app.prefs.cardTools;
    this.app.persistPrefs();
    for(const id of this.nodes.keys()){
      const p=this.app.byId(id);if(p)this.update(p);
    }
    this.tools();
  }
  cardAction(key,target){
    const p=this.app.byId(target.closest('[data-card-id]')?.dataset.cardId||target.closest('.photo-card')?.dataset.id);
    if(!p||p.pending)return;
    this.lastTap=null;
    if(key==='more')return popup(target,cardControls(p),'frame-popup');
    closePopup();
    if(key==='collection')return this.app.collections([p]);
    if(key.startsWith('rate-')){
      const value=Number(key.slice(5));
      return this.app.mark('rating',p.rating===value?0:value,[p]);
    }
    if(key==='flag'||key==='reject'){
      const value=key==='flag'?1:-1;
      return this.app.mark('flag',p.flag===value?0:value,[p]);
    }
  }
  openFilter(anchor) {
    const f=this.filter, app=this.app;
    const options=[['all','Все кадры'],['1','С флагом'],['-1','Отклонённые'],['0','Без флага']];
    const collections=app.project.collections||[];
    const select=(k,label,values)=>'<label class="field">'+label+'<select data-filter="'+k+'">'+values.map(([id,n])=>'<option value="'+escape(id)+'" '+(String(f[k])===id?'selected':'')+'>'+escape(n)+'</option>').join('')+'</select></label>';
    popup(anchor,'<div class="column">'+select('collection','Коллекция',[['all','Весь проект'],...collections.map(c=>[c.id,c.name])])+
      select('flag','Статус',options)+select('stars','Рейтинг',[['0','Любой'],...Array.from({length:5},(_,i)=>[''+(i+1),'★'.repeat(i+1)+(i<4?' и выше':'')])])+
      button('add-collection','folder-plus','Создать коллекцию','secondary')+
      button('clear-filter','x','Сбросить фильтр','quiet')+'</div>','filter-menu',el=>{
        el.onchange=e=>{const k=e.target.dataset.filter;if(k){this.filter[k]=k==='stars'?+e.target.value:e.target.value;this.applyFilter();}};
      });
  }
  applyFilter() {
    for(const [id,node] of this.nodes){
      const p=this.app.byId(id);if(p)node.hidden=!this.matches(p);
    }
    const keep=[...this.app.selection].filter(id=>this.matches(this.app.byId(id)));
    this.app.select(keep);this.tools();this.fit(false);
  }
  clearFilter(){this.filter=emptyFilter();this.applyFilter();closePopup();}
  dimensions(p) {
    const sz=p.meta?sizeOf(p.meta,p.state?.crop):p.draft||{w:3,h:2};
    const ratio=sz.w/sz.h;
    const width=Math.min(374,253*ratio);
    return {w:Math.max(22,width),image:width/ratio,h:width/ratio+captionHeight(this.app.prefs)};
  }
  add(p,mount=false) {
    if(!mount&&this.window.enabled){this.window.invalidate(true);return;}
    const node=document.createElement('article');
    node.className='photo-card';node.dataset.id=p.id;node.setAttribute('aria-label',p.name);
    node.innerHTML='<div class="card-image"><div class="indexing"></div></div><div class="card-title"><span class="cut" data-hint="'+escape(p.name)+'">'+escape(p.name)+'</span></div><div class="frame-controls"></div>';
    const caption=$('.card-title',node);
    caption.querySelector('.cut').dataset.hint=p.name+' · Дважды нажмите, чтобы переименовать';
    caption.ondblclick=e=>{
      if(!p.pending&&!this.hand&&!this.space){e.preventDefault();e.stopPropagation();this.rename(p);}
    };
    this.nodes.set(p.id,node);this.world.append(node);this.observer.observe(node);
    this.update(p,true);
    return node;
  }
  indexProgress(p){
    // The visible DOM row, pending state and inspector stay live even if
    // the world overview has no reason to redraw the rest of the project.
    this.update(p,true);
    if(!p.pending||p.draft)this.window.indexed(p);
  }
  update(p,mount=false) {
    if(!mount&&this.window.enabled)this.window.invalidate(true);
    const node=this.nodes.get(p.id);
    if(!node){this.app.rail.update(p);return;}
    const title=$('.card-title .cut',node);
    if(title.textContent!==p.name){
      title.textContent=p.name;
      title.dataset.hint=p.name+' · Дважды нажмите, чтобы переименовать';
      node.setAttribute('aria-label',p.name);
      $('.frame-actions',node)?.setAttribute('aria-label','Отбор · '+p.name);
    }
    const {w,h,image}=this.dimensions(p);
    node.style.cssText='width:'+w+'px;height:'+h+'px;left:'+p.x+'px;top:'+p.y+'px;--image:'+image+'px';
    node.hidden=!this.matches(p);
    node.classList.toggle('selected',this.app.selection.has(p.id));
    node.classList.toggle('pending',!!p.pending);
    this.refreshControls(p,node,w);
    const queued=p.pending&&this.app.pendingFocus?.id===p.id;
    node.classList.toggle('priority',!!queued);
    node.classList.toggle('draft',!!(p.pending&&p.thumb));
    node.setAttribute('aria-busy',String(!!p.pending));
    const indicator=$('.indexing',node);
    const phase=p.pending?p.processing?indicator.phase==='rows'?'rows':'decoding':'queued':!p.thumb&&this.app.catalogOnly?'file':'';
    if(indicator.phase!==phase) {
      indicator.phase=phase;indicator.hidden=!phase;
      indicator.innerHTML=!phase?'':p.processing?icon('scan-line',22):icon('clock-3',21);
      indicator.title=phase==='queued'?'В очереди':phase?'Чтение исходника':'';
      if(phase==='file'){
        indicator.innerHTML=icon('image',23)+'<strong></strong><small>Без миниатюры</small>';
        $('strong',indicator).textContent=p.meta?.model||p.meta?.format||p.name;
        indicator.title='В файле нет доступной миниатюры. Дважды нажмите для просмотра EXIF.';
      }
    }
    if(this.visible.has(p.id)) this.cover(p.id);
    this.app.rail.update(p);
  }
  refreshControls(p,node,width){
    const enabled=this.app.prefs.cardTools&&!p.pending&&this.visible.has(p.id);
    const variant=!enabled?'off':width<134||this.view.z<.48?'tiny':width<196?'compact':width<304?'narrow':'wide';
    if(variant!==node.controls){
      const slot=$('.frame-controls',node);
      slot.innerHTML=!enabled?'':variant==='tiny'?button('frame-more','ellipsis','Отбор кадра','iconbtn','aria-haspopup="true"',20):cardControls(p);
      slot.dataset.size=variant;node.controls=variant;node.marks=null;
    }
    if(!enabled||variant==='tiny')return;
    const marks=[p.rating,p.flag,p.collections?.length].join('/');
    if(marks===node.marks)return;
    node.marks=marks;
    for(const [i,btn] of node.querySelectorAll('.star').entries()){
      btn.setAttribute('aria-pressed',i<p.rating);
      btn.classList.toggle('lit',i<p.rating);
      btn.dataset.hint=i+1===p.rating?'Снять оценку':(i+1)+' из 5';
    }
    for(const [key,value] of [['flag',1],['reject',-1]]){
      const button=$('[data-action="frame-'+key+'"]',node);
      button.setAttribute('aria-pressed',p.flag===value);
      button.dataset.hint=p.flag===value?'Снять флаг':button.getAttribute('aria-label');
    }
    const folder=$('.frame-folder',node);
    const count=p.collections?.length||0;
    folder.classList.toggle('assigned',count>0);
    folder.dataset.hint=count?'В коллекциях · '+count:'В коллекцию';
  }
  progress(id,rows,height) {
    const node=this.nodes.get(id);
    if(!node)return;
    const el=$('.indexing',node);
    if(el.phase!=='rows'){
      el.phase='rows';
      el.innerHTML='<svg class="icon index-progress" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">'+
        '<circle cx="12" cy="12" r="9" opacity=".28"/><circle cx="12" cy="12" r="9" pathLength="1" stroke-linecap="round" transform="rotate(-90 12 12)"/></svg>';
    }
    $('.index-progress circle:last-child',el).setAttribute('stroke-dasharray',(rows/height)+' 1');
    el.title='Превью · обработано строк '+rows+' из '+height;
  }
  unload(id) {
    const node=this.nodes.get(id);if(!node) return;
    if(node.url) this.urls.drop(node.url);
    $('img',node)?.remove();
    $('canvas',node)?.remove();
    if(node.controls!=='off'){
      $('.frame-controls',node).replaceChildren();node.controls='off';
    }
    node.blob=null;node.url=null;
  }
  cover(id) {
    const p=this.app.byId(id),node=this.nodes.get(id);
    if(node&&p&&(!node.controls||node.controls==='off'))this.refreshControls(p,node,this.dimensions(p).w);
    if(!node||!p?.thumb||node.blob===p.thumb) return;
    const url=this.urls.add(p.thumb),previous=node.url;
    node.url=url;node.blob=p.thumb;
    const img=$('img',node)||document.createElement('img');
    img.draggable=false;img.alt='';img.decoding='async';img.src=url;
    if(!img.parentElement) $('.card-image',node).prepend(img);
    if(previous)this.urls.drop(previous);
  }
  remove(id,refresh=true){
    this.unload(id);
    const el=this.nodes.get(id);
    if(el){this.observer.unobserve(el);el.remove();}
    this.nodes.delete(id);this.visible.delete(id);if(refresh)this.tools();
  }
  select(){
    const app=this.app;
    for(const [id,node] of this.nodes){
      node.classList.toggle('selected',app.selection.has(id));
      node.classList.toggle('primary-selection',id===app.activeId);
      node.classList.toggle('priority',id===app.pendingFocus?.id);
      if(id!==app.activeId) $('canvas',node)?.remove();
    }
    this.tools();
  }
  request() {
    const p=this.app.active,node=this.nodes.get(p?.id);
    if(!node||p.pending||node.hidden||!this.visible.has(p.id)) return null;
    const frame=$('.card-image',node);
    let canvas=$('canvas',frame);
    if(!canvas) {canvas=document.createElement('canvas');canvas.className='live-frame';canvas.hidden=true;frame.append(canvas);}
    const {w,image}=this.dimensions(p);
    const ratio=Math.min(1600/w,1600/image,Math.max(1.3,devicePixelRatio*this.view.z));
    return {canvas,w:Math.max(1,Math.round(w*ratio)),h:Math.max(1,Math.round(image*ratio)),native:ratio*w>1200};
  }
  align(history=true) {
    const list=this.list();if(!list.length) return;
    // Indexing may finish after a double click has hidden the board. A
    // display:none container has no layout box, so use the last real size
    // to persist the grid even if the project closes before the user returns.
    const width=this.root.clientWidth||this.oldSize?.w;
    const height=this.root.clientHeight||this.oldSize?.h;
    if(!width||!height)return;
    const cols=Math.max(1,Math.min(list.length,Math.round(Math.sqrt(list.length*Math.max(.4,width/Math.max(1,height-150))/1.45))));
    const dims=list.map(p=>this.dimensions(p));
    const changes=[];
    const gap=23;
    // The frames stay at their saved positions when controls are toggled.
    // Leave enough space for both rows when aligning a hidden interface.
    const rowGap=Math.max(gap,67-captionHeight(this.app.prefs));
    const colWidth=Array(cols).fill(0);
    dims.forEach((d,i)=>{colWidth[i%cols]=Math.max(d.w,colWidth[i%cols]);});
    let y=0;
    for(let i=0;i<list.length;i+=cols) {
      const row=dims.slice(i,i+cols);
      const height=Math.max(...row.map(d=>d.h));
      let x=0;
      for(let j=0;j<row.length;j++){
        const p=list[i+j],d=row[j];
        const dx=Math.round(x+(colWidth[j]-d.w)/2),dy=Math.round(y+(height-d.h)/2);
        changes.push({id:p.id,before:{x:p.x,y:p.y},after:{x:dx,y:dy}});
        p.x=dx;p.y=dy;
        this.update(p);x+=colWidth[j]+gap;
      }
      y+=height+rowGap;
    }
    if(history) this.app.record(changes,'Выровнять по сетке');
    this.fit(false);
  }
  // Additional batches get the whole space of a card even if the user
  // has hidden its filename and controls while importing.
  importBounds(list){
    const bounds=this.bounds(list);
    bounds.h+=55-captionHeight(this.app.prefs);
    return bounds;
  }
  bounds(list) {
    let x=Infinity,y=Infinity,r=-Infinity,b=-Infinity;
    for(const p of list) {
      const d=this.dimensions(p);
      x=Math.min(x,p.x);y=Math.min(y,p.y);r=Math.max(r,p.x+d.w);b=Math.max(b,p.y+d.h);
    }
    return {x,y,w:r-x,h:b-y};
  }
  fit(selection=true) {
    const app=this.app;
    if(!this.view)return;
    if(!this.root.clientWidth||!this.root.clientHeight){
      if(!selection&&this.view.fit)this.fitOnReturn=true;
      return;
    }
    this.fitOnReturn=false;
    const selected=selection&&app.selection.size>0;
    const list=selected?app.selected:this.list();
    if(!list.length){Object.assign(this.view,{x:0,y:0,z:1,fit:true});this.draw();return;}
    const r=this.bounds(list),w=this.root.clientWidth,h=this.root.clientHeight;
    const edge=w<560?17:Math.max(30,w*.05);
    const compact=w<551||h<405;
    const top=Math.min(compact?55:68,h*.24),bottom=compact?62:92;
    const avail=h-top-bottom;
    const cap=selected?3.6:list.length===1?1.82:1.42;
    const z=clamp(Math.min((w-2*edge)/r.w,avail/r.h,cap),this.minimumZoom,4);
    Object.assign(this.view,{z,x:(w-r.w*z)/2-r.x*z,y:top+(avail-r.h*z)/2-r.y*z,fit:!selected});
    this.draw();this.saveCamera();
  }
  resized() {
    const w=this.root.clientWidth,h=this.root.clientHeight;
    if(!this.view||!w||!h) return;
    const last=this.oldSize,outerW=window.innerWidth,outerH=window.innerHeight;
    this.oldSize={w,h,outerW,outerH};
    // Finish a real import layout exactly once when the board is measurable
    // again. A manual zoom or pan always takes precedence over auto-fit.
    if(this.fitOnReturn){
      this.fitOnReturn=false;
      if(this.view.fit){this.fit(false);return;}
    }
    // Changing a side panel changes the clipping area only. Moving the
    // camera here would pull a selected card away from the pointer.
    if(last&&outerW===last.outerW&&outerH===last.outerH){
      if(w!==last.w||h!==last.h)this.draw();
      return;
    }
    if(this.view.fit) this.fit(false);
    else if(last){
      this.view.x+=(w-last.w)/2;this.view.y+=(h-last.h)/2;
      this.draw();this.saveCamera();
    }
  }
  saveCamera(){
    clearTimeout(this.debounce);
    this.debounce=setTimeout(()=>{
      if(this.app.project) this.app.saveProject(false);
    },180);
  }
  paperBounds(x,y,z) {
    // The dots share the photo layer and are cached beyond the viewport.
    // Repaint only on leaving the overscan area or crossing a scale octave.
    let gap=23;
    while(gap*z<9)gap*=4;
    const coverage=this.sheet,left=-x/z,top=-y/z;
    const width=(this.oldSize?.w||this.root.clientWidth)/z;
    const height=(this.oldSize?.h||this.root.clientHeight)/z;
    if(coverage&&gap===coverage.gap&&coverage.x<=left&&coverage.y<=top&&
      coverage.r>=left+width&&coverage.b>=top+height&&z>coverage.z*.64&&z<coverage.z*1.56)return;
    const extra=380/z;
    const a=Math.floor((left-extra)/gap)*gap,b=Math.floor((top-extra)/gap)*gap;
    const r=left+width+extra,d=top+height+extra;
    this.sheet={x:a,y:b,r,b:d,z,gap};
    this.paper.style.cssText='left:'+a+'px;top:'+b+'px;width:'+(r-a)+'px;height:'+(d-b)+'px;'+
      'background-size:'+gap+'px '+gap+'px;--dot:'+.9/z+'px;--fade:'+1.3/z+'px';
  }
  draw(){
    if(this.raf) return;
    this.raf=requestAnimationFrame(()=>{
      this.raf=0;
      if(!this.view) return;
      const {x,y,z}=this.view;
      this.paperBounds(x,y,z);
      this.window.refresh(x,y,z);
      this.world.style.transform='translate3d('+x+'px,'+y+'px,0) scale('+z+')';
      if(this.world.classList.contains('mini')!==(z<.48)){
        this.world.classList.toggle('mini',z<.48);
        for(const id of this.visible){
          const p=this.app.byId(id),node=this.nodes.get(id);
          if(p&&node)this.refreshControls(p,node,this.dimensions(p).w);
        }
      }
      if(this.lastScale!==z){
        this.lastScale=z;
        const label=(z<.1?Math.round(z*10000)/100:Math.round(z*100)).toString().replace('.',',')+'%';
        const output=$('#zoomValue');
        if(output.textContent!==label)output.textContent=label;
        $('#boardZoom [data-action=minus]').disabled=z<=this.minimumZoom;
        $('#boardZoom [data-action=plus]').disabled=z>=4;
        if(!this.unitScale||Math.abs(z/this.unitScale-1)>.16){
          this.world.style.setProperty('--unit',1/z+'px');
          this.unitScale=z;
        }
      }
    });
  }
  zoom(z,x=this.root.clientWidth/2,y=this.root.clientHeight/2) {
    const v=this.view, next=clamp(z,this.minimumZoom,4),factor=next/v.z;
    Object.assign(v,{z:next,x:x-(x-v.x)*factor,y:y-(y-v.y)*factor,fit:false});
    this.draw();this.saveCamera();
    clearTimeout(this.sharpTimer);
    this.sharpTimer=setTimeout(()=>{if(this.app.page==='board'&&this.app.active)this.app.render();},210);
  }
  wheel(e) {
    e.preventDefault();
    const unit=e.deltaMode===1?16:e.deltaMode===2?this.root.clientHeight:1;
    const {wheelSpeed,wheelZoom}=this.app.prefs;
    if(e.ctrlKey||e.metaKey||wheelZoom){
      const r=this.root.getBoundingClientRect();
      const gain=e.ctrlKey&&!this.ctrl&&e.deltaMode===0 ? .01 : .0012;
      this.zoom(this.view.z*Math.exp(-clamp(e.deltaY*unit,-160,160)*gain*wheelSpeed/100),e.clientX-r.left,e.clientY-r.top);
    } else {
      this.view.x-=(e.deltaX||(e.shiftKey?e.deltaY:0))*unit;
      this.view.y-=(e.shiftKey&&!e.deltaX?0:e.deltaY)*unit;
      this.view.fit=false;this.draw();this.saveCamera();
    }
  }
  touchPoints(){
    const [a,b]=[...this.pointers.values()],r=this.root.getBoundingClientRect();
    return {x:(a.x+b.x)/2-r.left,y:(a.y+b.y)/2-r.top,d:Math.max(1,Math.hypot(b.x-a.x,b.y-a.y))};
  }
  touchMove(e) {
    if(!this.pointers.has(e.pointerId))return;
    this.pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(!this.pinch||this.pointers.size!==2) return;
    const {c,v}=this.pinch,next=this.touchPoints();
    const z=clamp(v.z*next.d/c.d,this.minimumZoom,4);
    Object.assign(this.view,{x:next.x+(v.x-c.x)*z/v.z,y:next.y+(v.y-c.y)*z/v.z,z,fit:false});
    this.draw();this.saveCamera();
  }
  rename(p) {
    if(!p||p.pending||this.app.page!=='board')return;
    const node=this.nodes.get(p.id)||(this.window.large&&this.add(p,true));
    if(!node||node.hidden)return;
    const caption=$('.card-title .cut',node);
    const row=this.app.rail.rows.get(p.id)?.querySelector('.cat-label .cut');
    const anchor=[caption,row,node].find(el=>el?.getClientRects().length);
    if(!anchor)return;
    this.lastTap=null;
    this.app.commit();
    inlineName(anchor,p.name,name=>{
      if(this.app.byId(p.id)!==p)return;
      // The decoder always sees the imported filename, including its suffix.
      const originalName=p.originalName||p.name;
      this.app.applyChanges([{id:p.id,before:{name:p.name,originalName},after:{name,originalName}}],'Переименовать кадр');
    },value=>{
      caption.textContent=value;
      if(row)row.textContent=value;
    });
  }
  down(e) {
    if(e.target.closest('button,.floatbar,.stageTools,#boardEmpty,#boardFiltered')){
      this.lastTap=null;return;
    }
    if(e.button===2)return;
    if(e.pointerType==='touch'){
      this.pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if(this.pointers.size>1) {
        this.pinch={c:this.touchPoints(),v:{...this.view}};this.box.hidden=true;return;
      }
    }
    const target=e.target.closest('.photo-card')||this.window.hit(e);
    const app=this.app,id=target?.dataset.id,p=id&&app.byId(id);
    const tap=this.lastTap;
    if(tap&&id===tap.id&&!modifier(e)&&!this.hand&&!this.space&&!app.picking&&e.button===0&&tap.id===app.activeId&&
       performance.now()-tap.time<430&&Math.hypot(e.clientX-tap.x,e.clientY-tap.y)<7) {
      this.lastTap=null;e.preventDefault();
      if(e.target.closest('.card-title'))this.rename(p);
      else app.openDetail();
      return;
    }
    const v={...this.view},r=this.root.getBoundingClientRect();
    const x=e.clientX-r.left,y=e.clientY-r.top;
    if(this.hand||e.button===1||this.space||e.altKey||(e.pointerType==='touch'&&!id)){
      this.root.classList.add('panning');
      bindDrag(e,q=>{
        if(this.pinch) return;
        const dx=q.clientX-e.clientX,dy=q.clientY-e.clientY;
        if(this.space&&Math.abs(dx)+Math.abs(dy)>3) this.spaceMoved=true;
        Object.assign(this.view,{x:v.x+dx,y:v.y+dy,fit:false});this.draw();
      },()=>{this.root.classList.remove('panning');this.saveCamera();});
      return;
    }
    if(p?.pending){
      e.preventDefault();
      const double=tap?.id===id&&performance.now()-tap.time<450;
      app.prioritize(id,double);
      this.lastTap={id,time:performance.now(),x:e.clientX,y:e.clientY};
      return;
    }
    if(p) {
      if(app.picking&&app.activeId===id) {
        const b=$('.card-image',target).getBoundingClientRect();
        if(e.clientY<=b.bottom) app.pick((e.clientX-b.left)/b.width,(e.clientY-b.top)/b.height);
        return;
      }
      const was=app.selection.has(id);
      if(modifier(e)) {
        const next=new Set(app.selection);
        if(was) next.delete(id);else next.add(id);
        app.select([...next],was?null:id);
        if(was) return;
      } else if(!was) app.select([id],id);
      else if(id!==app.activeId) app.select([...app.selection],id);
      const group=app.selected.map(f=>({f,x:f.x,y:f.y}));
      let moved=false;
      bindDrag(e,q=>{
        if(this.pinch) return;
        const dx=q.clientX-e.clientX,dy=q.clientY-e.clientY;
        if(!moved&&Math.abs(dx)+Math.abs(dy)<4) return;
        moved=true;this.view.fit=false;
        for(const a of group) {
          a.f.x=a.x+dx/this.view.z;a.f.y=a.y+dy/this.view.z;
          const n=this.nodes.get(a.f.id);
          if(n){n.style.left=a.f.x+'px';n.style.top=a.f.y+'px';}
        }
        this.window.invalidate(true);
      },()=>{
        if(moved) {
          app.record(group.map(a=>({id:a.f.id,before:{x:a.x,y:a.y},after:{x:a.f.x,y:a.f.y}})),'Переместить');
          this.lastTap=null;
        } else if(!modifier(e)&&!this.pinch){
          const now=performance.now();
          if(was&&app.selection.size>1) app.select([id],id);
          this.lastTap={id,time:now,x:e.clientX,y:e.clientY};
        }
      });
      return;
    }
    if(p) return;
    const fixed=modifier(e)?new Set(app.selection):new Set();
    let moved=false,chosen=new Set(fixed);
    bindDrag(e,q=>{
      if(this.pinch) return;
      const a=q.clientX-r.left,b=q.clientY-r.top;
      if(!moved&&Math.abs(a-x)+Math.abs(b-y)<4) return;
      moved=true;
      const left=Math.min(a,x),top=Math.min(b,y),right=Math.max(a,x),bottom=Math.max(b,y);
      this.box.hidden=false;
      this.box.style.cssText='left:'+left+'px;top:'+top+'px;width:'+(right-left)+'px;height:'+(bottom-top)+'px';
      chosen=new Set(fixed);
      for(const f of this.list()) {
        if(f.pending) continue;
        const d=this.dimensions(f);
        if((f.x+d.w)*v.z+v.x>left&&f.x*v.z+v.x<right&&(f.y+d.h)*v.z+v.y>top&&f.y*v.z+v.y<bottom) chosen.add(f.id);
        this.nodes.get(f.id)?.classList.toggle('selected',chosen.has(f.id));
      }
    },()=>{
      this.box.hidden=true;
      if(!this.pinch) app.select([...chosen]);
    });
  }
}
