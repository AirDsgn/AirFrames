import {$,$$,escape,icon,button,modal,separator,bytes,cameraData,report,disposableURLs} from './common.js';
import {connectSliders,slidersHTML,sliderHTML,Curve,Wheels,drawHistogram} from './widgets.js';
import {ranges,defaults,sections,curveKeys,mixer,colorStops,grades,setNumber,defaultCrop} from '../core/settings.js';
import {setAspect,rotateCrop,sizeOf} from '../engine/geometry.js';
import {CropDraft} from '../core/crop.js';
import {applyXMP} from '../xmp/presets.js';
import {preview,photoInput} from '../core/pool.js';

const groups=[
  ['tone','Свет'],['wb','Баланс белого'],['presence','Присутствие'],
  ['curve','Тоновая кривая'],['mixer','Микшер цветов'],
  ['grade','Цветовые круги'],['detail','Детализация'],['effects','Эффекты'],
  ['calibration','Калибровка']
];
const sectionKeys={
  ...sections,curve:[...curveKeys,...sections.parametric,...sections.splits],
  wb:[...sections.wb,'neutral'],mixer:[...mixer.flat(),'ConvertToGrayscale'],
  grade:[...grades.flat(),...sections.gradeMix],detail:[...sections.sharpen,...sections.noise,'neural'],
  effects:[...sections.vignette,...sections.grain,...sections.lens,'PostCropVignetteStyle']
};
export class Inspector {
  constructor(app) {
    this.app=app;this.root=$('#inspector');this.urls=disposableURLs();
    this.mode='edit';this.hist=null;this.opened=new Set(['tone','wb','presence']);
    this.mixerIndex=0;this.thumbKey=null;this.thumbs=new Map();this.warn=0;
    this.activeStyle=null;
  }
  get photo(){return this.app.active;}
  get s(){return this.photo.state;}
  get crop(){return this.cropDraft?.value||this.s.crop;}
  hide(){
    this.cropDraft=null;
    clearTimeout(this.styleTimer);
    this.root.hidden=true;this.root.replaceChildren();
    this.urls.clear();this.thumbs.clear();this.hist=null;this.thumbKey=null;this.mode='edit';
  }
  show(fresh=false) {
    const photo=this.photo;
    if(!photo?.meta) return this.hide();
    if(fresh) {
      this.hist=null;this.activeStyle=null;this.app.picking=false;
      this.thumbs.clear();this.urls.clear();this.thumbKey=null;
    }
    this.root.hidden=false;
    const prev=$('.develop-scroll',this.root)?.scrollTop||0;
    const meta=photo.meta, data=cameraData(meta);
    const clip=(side,label,bit)=>'<button data-action="i-clip-'+bit+'" data-clip="'+side+'" aria-label="'+label+'" data-hint="'+label+'" aria-pressed="'+!!(this.warn&bit)+'"><svg viewBox="0 0 12 12"><path d="M6 1.5 11 10H1Z"/></svg></button>';
    const title=this.app.selection.size>1?'Выбрано '+this.app.selection.size+' · '+photo.name:photo.name;
    this.root.innerHTML='<div class="photo-info'+(this.mobileHist?' expanded':'')+'"><div class="row filename"><strong class="cut" data-hint="'+escape(photo.name)+'">'+escape(title)+'</strong><span class="file-type">'+escape(meta.format)+'</span><span class="grow"></span>'+
      button('i-hist','chart-spline','Гистограмма','iconbtn hist-toggle','aria-pressed="'+!!this.mobileHist+'"',16)+button('i-meta','info','Сведения о кадре','iconbtn','',16)+button('hide-inspector','x','Скрыть инспектор','iconbtn','',17)+'</div>'+
      '<div class="histogram"><svg id="hist" role="img" aria-label="Гистограмма RGB и яркости" viewBox="0 0 255 96" preserveAspectRatio="none"></svg>'+
      '<button type="button" data-action="i-hist-scope" hidden></button>'+
      clip('shadows','Отсечка теней',1)+clip('lights','Отсечка светов',2)+'</div>'+
      '<div class="camera-line numeric">'+(data.length?data:[meta.width+' × '+meta.height,meta.bits+' бит',bytes(meta.size)]).map(v=>'<span>'+escape(v)+'</span>').join('')+'</div></div>'+
      '<nav class="ins-nav" aria-label="Инструменты">'+
      [['edit','sliders-horizontal','Проявка'],['styles','swatch-book','Пресеты'],['crop','crop','Кадр'],['noise','sparkles','Шум']].map(([k,g,n])=>button('i-'+k,g,n,'ins-tab','aria-pressed="'+(this.mode===k)+'"',17)).join('')+'</nav>'+
      '<div class="develop-scroll'+(this.mode==='crop'?' crop-scroll':'')+'">'+(this.mode==='edit'?this.editContent():this.mode==='styles'?this.stylesContent(false):this.cropContent())+'</div>'+
      (this.mode==='crop'?'<div class="crop-actions">'+
      button('i-cancel','x','Отменить','secondary','aria-keyshortcuts="Escape" data-hint="Отменить кадрирование · Esc"',16)+
      button('i-done','check','Применить','primary','aria-keyshortcuts="Enter" data-hint="Применить кадрирование · Enter"',16)+'</div>':
      '<div class="ins-footer">'+button('copy','copy','Копировать','quiet','data-hint="Копировать настройки · Ctrl C"',15)+
      button('paste','clipboard-paste','Применить','quiet','data-hint="Применить ко всем выбранным · Ctrl V"',15)+
      button('reset','rotate-ccw','Сбросить проявку','iconbtn','',16)+'</div>');
    this.displayHistogram(this.hist);
    if(this.mode==='edit') this.connectEdit();
    if(this.mode==='crop') this.connectCrop();
    if(this.mode!=='crop') {this.updateStyles();this.scheduleStyles(true);}
    if(!fresh) $('.develop-scroll',this.root).scrollTop=prev;
    this.app.headerState();
  }
  displayHistogram(hist) {
    this.hist=hist;
    drawHistogram($('#hist'),hist);
    const scope=$('[data-action="i-hist-scope"]',this.root);
    if(!scope)return;
    const rect=this.app.detail.visible?.rect,region=!!this.app.prefs.histRegion;
    scope.hidden=this.app.page!=='detail'||!rect||(rect.w>=.999999&&rect.h>=.999999);
    scope.setAttribute('aria-pressed',region);
    scope.textContent=region?'Область':'Весь кадр';
    scope.dataset.hint=region?'Показать гистограмму всего кадра':'Показать гистограмму видимой области';
    scope.setAttribute('aria-label',scope.dataset.hint);
  }
  editContent() {
    const s=this.s;
    return this.stylesContent(true)+
      '<div class="color-switch"><span>Режим</span><div class="segmented">'+
      button('i-color','','Цвет','','aria-pressed="'+!s.ConvertToGrayscale+'"')+
      button('i-mono','','Ч/Б','','aria-pressed="'+s.ConvertToGrayscale+'"')+'</div></div>'+
      groups.map(([id,label])=>{
        const name=id==='mixer'&&s.ConvertToGrayscale?'Ч/Б микшер':label;
        return '<details class="adjust-group" data-section="'+id+'" '+(this.opened.has(id)?'open':'')+'>'+
          '<summary>'+icon('chevron-right',15,'fold')+'<span>'+name+'</span><i class="dirty" hidden></i><span class="grow"></span>'+
          button('i-reset-'+id,'rotate-ccw','Сбросить · '+name,'iconbtn','',14)+'</summary>'+
          '<div class="group-content">'+this.groupContent(id)+'</div></details>';
      }).join('');
  }
  groupContent(id) {
    const s=this.s, group=k=>slidersHTML(sections[k],s);
    switch(id) {
      case 'tone':return group(id);
      case 'wb':return '<div class="wb-row">'+button('i-wb','rotate-ccw','Как снято','quiet','',14)+button('i-pick','pipette','Пипетка','quiet','aria-pressed="'+this.app.picking+'"',15)+'</div>'+group(id);
      case 'presence':return group(id);
      case 'curve':return '<div class="curve-editor"></div>';
      case 'mixer':return '<div class="mixer"></div>';
      case 'grade':return '<div class="grading"></div>';
      case 'detail':return group('sharpen')+'<hr><div class="sub-head">Шумоподавление</div>'+
        button('i-noise','sparkles','AI Denoise · лупа 1:1','secondary wide','',16)+group('noise');
      case 'effects':return group('vignette')+'<label class="format-row">Стиль<select id="vignetteStyle">'+
        ['С приоритетом светов','С приоритетом цвета','Наложение краски'].map((name,i)=>'<option value="'+(i+1)+'" '+(s.PostCropVignetteStyle===i+1?'selected':'')+'>'+name+'</option>').join('')+
        '</select></label><hr>'+group('grain')+'<hr>'+group('lens');
      case 'calibration':return sections.calibration.map((key,i)=>(i%2===1?'<div class="sub-head">'+['Красный','Зелёный','Синий'][(i-1)/2]+' канал</div>':'')+sliderHTML(key,s,i?['#f1837d','#85c58d','#79a7e0'][Math.floor((i-1)/2)]:'')).join('');
    }
  }
  connectEdit() {
    const read=()=>this.s;
    const write=(changes,final)=>this.write(changes,final);
    this.curve=new Curve($('.curve-editor',this.root),read,write);
    this.wheels=new Wheels($('.grading',this.root),read,write);
    this.mix();
    this.bindSliders();
    $('#vignetteStyle').onchange=e=>write({PostCropVignetteStyle:+e.target.value},true);
    for(const el of $$('.adjust-group',this.root)) {
      el.ontoggle=()=>{
        if(!el.isConnected)return;
        if(el.open) this.opened.add(el.dataset.section);
        else this.opened.delete(el.dataset.section);
      };
      $('summary button',el).onclick=e=>e.preventDefault();
    }
    this.dirtyState();
    this.dependents();
  }
  bindSliders(){
    connectSliders(this.root,()=>this.s,(k,v,end)=>this.write({[k]:v},end),k=>k==='Temperature'?this.photo.meta.kelvin:ranges[k].initial);
  }
  mix(){
    const s=this.s,i=s.ConvertToGrayscale?3:this.mixerIndex;
    const el=$('.mixer',this.root);
    el.innerHTML=(i===3?'':'<div class="mixer-tabs segmented">'+['Тон','Насыщенность','Яркость'].map((n,j)=>
      button('i-mix-'+j,'',n,'','aria-pressed="'+(j===i)+'"')).join('')+'</div>')+mixer[i].map((k,j)=>sliderHTML(k,s,colorStops[j])).join('');
    this.bindSliders();
  }
  dependents(){
    const s=this.s;
    for(const k of ['Saturation','Vibrance']) {
      const node=$('[data-bind="'+k+'"]',this.root);
      if(node) node.hidden=s.ConvertToGrayscale;
    }
    for(const [master,keys] of [[s.Sharpness,sections.sharpen.slice(1)],[s.GrainAmount,sections.grain.slice(1)],
        [s.PostCropVignetteAmount,sections.vignette.slice(1)],[s.VignetteAmount,sections.lens.slice(1)]]){
      for(const k of keys) {
        const block=$('[data-bind="'+k+'"]',this.root);
        if(!block)continue;
        block.classList.toggle('subordinate',!master);
        for(const input of $$('input',block)) input.disabled=!master;
      }
    }
    const style=$('#vignetteStyle');if(style)style.disabled=!s.PostCropVignetteAmount;
  }
  dirtyState() {
    const initial=defaults(this.photo.meta);
    for(const el of $$('.adjust-group',this.root)){
      const changed=sectionKeys[el.dataset.section].some(k=>JSON.stringify(this.s[k])!==JSON.stringify(initial[k]));
      $('.dirty',el).hidden=!changed;
      $('summary button',el).disabled=!changed;
    }
  }
  write(changes,finish) {
    const patch={...changes};
    for(const k of Object.keys(patch)){
      if(sections.splits.includes(k)) {
        const temp={...this.s};setNumber(temp,k,patch[k]);patch[k]=temp[k];
      }
    }
    this.app.adjust(patch,finish,ranges[Object.keys(patch)[0]]?.name||'Цветокоррекция');
    this.dirtyState();this.dependents();
  }
  resetSection(id){
    const initial=defaults(this.photo.meta);
    const updates=Object.fromEntries(sectionKeys[id].map(k=>[k,initial[k]]));
    this.app.adjust(updates,true,'Сброс раздела');this.show();
  }
  stylesContent(compact) {
    const presets=this.app.presets;
    const heading=compact?'<button class="style-heading" data-action="i-styles">Пресеты '+icon('chevron-right',14)+'</button>':'<strong>Библиотека</strong>';
    const arrows=compact?button('i-styles-prev','chevron-left','Предыдущие пресеты','iconbtn','',15)+button('i-styles-next','chevron-right','Следующие пресеты','iconbtn','',15):
      button('import-xmp','file-up','Импорт XMP','quiet','',15);
    return '<section class="looks '+(compact?'compact':'all')+'"><div class="looks-head">'+heading+'<span class="grow"></span>'+arrows+'</div>'+
      '<div class="styles-list">'+presets.map(p=>{
        const short=compact?p.name.replace(/^Mono Magic /,''):p.name;
        return '<button class="thumb-style" data-action="i-apply" data-style="'+escape(p.id)+'" aria-pressed="'+(this.activeStyle===p.id)+'" aria-label="'+escape(p.name)+'" data-hint="'+escape(p.name)+'">'+
          '<span class="preview-bg">'+icon('loader-circle',15,'spinner')+'</span><span class="cut">'+escape(short)+'</span></button>';
      }).join('')+'</div></section>';
  }
  updateStyles() {
    for(const el of $$('.thumb-style',this.root)){
      const id=el.dataset.style,url=this.thumbs.get(id);
      if(url) $('.preview-bg',el).innerHTML='<img alt="" src="'+url+'">';
      el.setAttribute('aria-pressed',this.activeStyle===id);
    }
    const list=$('.styles-list',this.root);
    if(this.mode==='edit'&&list) {
      const update=()=>{
        const a=$('[data-action="i-styles-prev"]',this.root),b=$('[data-action="i-styles-next"]',this.root);
        if(a&&b) {
          a.disabled=list.scrollLeft<2;b.disabled=list.scrollLeft+list.clientWidth>=list.scrollWidth-2;
        }
      };
      list.onscroll=update;update();
      if(this.activeStyle){
        const t=$$('.thumb-style',list).find(el=>el.dataset.style===this.activeStyle);
        if(t) list.scrollLeft=t.offsetLeft-list.offsetLeft-Math.max(0,list.clientWidth-t.clientWidth)/2;
      }
    }
  }
  scheduleStyles(now=false){
    clearTimeout(this.styleTimer);
    if(!this.photo || this.root.hidden || this.mode==='crop')return;
    // Give the active frame first use of the GPU, then refresh preset previews.
    this.styleTimer=setTimeout(()=>this.loadStyles(),now?54:320);
  }
  loadStyles(force=false){
    const photo=this.photo;
    if(!photo?.meta||this.mode==='crop') return;
    // A partial XMP inherits the current sliders it does not set.
    const key=JSON.stringify([photo.id,...this.app.presets.map(p=>[p.id,applyXMP(photo.state,p,photo.meta)])]);
    if(!force&&this.thumbKey===key)return;
    this.thumbKey=key;
    const payload={...photoInput(photo),presets:this.app.presets};
    preview.run('presets',payload,{key:'presets',priority:-1}).then(results=>{
      if(this.thumbKey!==key) return;
      this.urls.clear();this.thumbs.clear();
      for(const {id,blob} of results) this.thumbs.set(id,this.urls.add(blob));
      this.updateStyles();
    }).catch(err=>{
      if(err.name==='AbortError')return;
      if(this.thumbKey===key) {
        this.thumbKey=null;
        for(const el of $$('.preview-bg',this.root))el.innerHTML=icon('image-off',15);
        report(err);
      }
    }).finally(()=>{if(photo!==this.app.active||!this.app.activeInView)this.app.trimPreview();});
  }
  apply(id) {
    const p=this.app.presets.find(k=>k.id===id);if(!p)return;
    const settings=applyXMP(this.s,p,this.photo.meta);
    this.app.adjust(settings,true,p.name);
    this.activeStyle=id;
    this.show();
  }
  cropContent(){
    return '<section class="crop-controls column"><div class="row"><h3>Кадрирование</h3><span class="grow"></span>'+button('i-reset-crop','rotate-ccw','Сбросить кадрирование','iconbtn','',15)+'</div>'+
      '<label class="field">Пропорции<select id="aspect">'+['free','original','1:1','4:5','3:2','16:9','9:16','5:4','2:3'].map(v=>
        '<option value="'+v+'" '+(v===this.crop.aspect?'selected':'')+'>'+(v==='free'?'Свободные':v==='original'?'Исходные':v)+'</option>').join('')+'</select></label>'+
      '<div class="transform-row">'+button('i-left','rotate-ccw','Повернуть на 90° влево')+button('i-right','rotate-cw','Повернуть на 90° вправо')+
      separator+button('i-flipX','flip-horizontal-2','Отразить по горизонтали','iconbtn','aria-pressed="'+this.crop.flipX+'"')+
      button('i-flipY','flip-vertical-2','Отразить по вертикали','iconbtn','aria-pressed="'+this.crop.flipY+'"')+'</div>'+
      '<div class="angle-field"><label for="angle">Горизонт</label><input type="number" id="angleNum" aria-label="Горизонт в градусах" min="-45" max="45" step="0.1">'+
      '<input type="range" min="-45" max="45" step=".1" id="angle"></div>'+
      '<div class="row crop-dimensions">'+icon('scan',16)+'<span id="cropSize"></span></div>'+
      '<p class="muted">Перемещайте рамку за центр. Потяните за край или угол, чтобы изменить размер.</p></section>';
  }
  connectCrop() {
    const angle=$('#angle'),num=$('#angleNum'),draft=this.cropDraft;
    const update=(a,final)=>{
      if(!draft||this.cropDraft!==draft)return;
      const value=Math.round(Math.min(45,Math.max(-45,Number(a)||0))*10)/10;
      angle.value=num.value=value;
      draft.set({...draft.value,angle:value},final);
      if(final)this.app.headerState();
      this.app.render(!final);
    };
    angle.value=num.value=this.crop.angle;
    angle.oninput=()=>update(angle.value,false);angle.onchange=()=>update(angle.value,true);
    angle.ondblclick=()=>update(0,true);num.onchange=()=>update(num.value,true);
    $('#aspect').onchange=e=>this.setCrop(setAspect(this.crop,this.photo.meta,e.target.value));
    this.cropInfo();
  }
  cropInfo(){
    const el=$('#cropSize');
    if(el) {const {w,h}=sizeOf(this.photo.meta,this.crop);el.textContent=w+' × '+h+' px';}
  }
  setCrop(crop) {
    if(!this.cropDraft)return;
    this.cropDraft.set(crop);
    this.show();this.app.detail.layout();
  }
  cropStep(redo){
    if(!this.cropDraft?.step(redo))return;
    this.show();this.app.detail.layout();
  }
  finishCrop(apply=true){
    const draft=this.cropDraft;
    if(!draft)return;
    this.cropDraft=null;this.mode='edit';
    this.app.invalidate();
    if(apply&&draft.changed&&draft.id===this.photo?.id)
      this.app.adjust({crop:draft.value},true,'Кадрирование');
  }
  changeMode(mode) {
    const app=this.app,wasCrop=this.mode==='crop';
    if(wasCrop&&mode==='crop')return;
    if(mode==='noise'&&!wasCrop)return app.denoise.open();
    app.commit();
    if(wasCrop)this.finishCrop(mode!=='cancel');
    this.mode=['done','cancel','noise'].includes(mode)?'edit':mode;
    if(mode==='crop') {
      this.cropDraft=new CropDraft(this.photo);
      app.setPicking(false);
      if(app.page!=='detail')return app.openDetail();
      app.invalidate();
    }
    if(mode==='crop'||wasCrop)app.detail.setup();
    this.show();
    $('.develop-scroll',this.root).scrollTop=0;
    if(mode==='noise')return app.denoise.open();
  }
  metadata() {
    const p=this.photo,m=p.meta;
    const fields=[['Имя',p.name],['Размер',m.width+' × '+m.height+' · '+bytes(m.size)],['Камера',[m.make,m.model].filter(Boolean).join(' ')],['Объектив',m.lens],
      ['Съёмка',cameraData(m).join('   ·   ')],['Дата',m.date?new Date(m.date).toLocaleString('ru'):null],['Ориентация',m.orientation],
      ['Формат',m.format+' · '+m.bits+' бит'],['Декодер',m.codec],['Сенсор',m.sensorW&&m.sensorW+' × '+m.sensorH],
      ['Сжатие RAW',m.rawLoader==='sony_arw6_load_raw()'?'Sony ARW 6':m.rawLoader==='sony_ljpeg_load_raw()'?'Sony Lossless JPEG':null],
      ['Уровни сенсора',m.white?m.black+' – '+m.white:null],['Баланс камеры',m.raw?'≈ '+m.kelvin+' K':null],
      ['Профиль ICC',m.iccMode==='chrm'?'PNG · первичные цвета cHRM':m.iccMode==='unreadable'?'Профиль не читается · принят sRGB':m.icc?(m.profile||'Встроенный')+
        (m.iccMode==='matrix'?' · матрица и TRC':m.iccMode==='browser'?' · браузер':' · Little CMS'):null],['Рабочее пространство','Линейное Rec.709 · D65 · RGBA32F']];
    modal({title:'Сведения о кадре',glyph:'info',body:'<dl class="metadata">'+fields.filter(([,v])=>!!v).map(([k,v])=>'<dt>'+k+'</dt><dd>'+escape(v)+'</dd>').join('')+'</dl>',footer:button('close-dialog','','Закрыть','secondary')});
  }
  action(key,target) {
    if(['edit','crop','styles','noise','done','cancel'].includes(key)) return this.changeMode(key);
    if(key.startsWith('clip-')) {
      this.warn^=Number(key.slice(5));target.setAttribute('aria-pressed',!!(this.warn&Number(key.slice(5))));
      return this.app.render();
    }
    if(key==='hist-scope'){
      this.app.prefs.histRegion=!this.app.prefs.histRegion;
      this.app.persistPrefs();
      this.displayHistogram(this.hist);
      return this.app.render();
    }
    if(key==='hist') {
      this.mobileHist=!this.mobileHist;
      $('.photo-info',this.root).classList.toggle('expanded',this.mobileHist);
      target.setAttribute('aria-pressed',this.mobileHist);
      return;
    }
    if(key==='meta')return this.metadata();
    if(key==='styles-prev'||key==='styles-next') {
      const list=$('.styles-list',this.root);
      list.scrollBy({left:(list.clientWidth+6)*(key==='styles-next'?1:-1),behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'});
      return;
    }
    if(key==='apply') return this.apply(target.dataset.style);
    if(key==='pick')return this.app.setPicking(!this.app.picking);
    if(key==='wb')return this.resetSection('wb');
    if(key==='mono'||key==='color') {
      this.app.adjust({ConvertToGrayscale:key==='mono'},true,'Цветовой режим');
      this.show();return;
    }
    if(key.startsWith('mix-')) {this.mixerIndex=+key.slice(4);this.mix();return;}
    if(key==='reset-crop')return this.setCrop(defaultCrop());
    if(key.startsWith('reset-'))return this.resetSection(key.slice(6));
    if(key==='left'||key==='right')return this.setCrop(rotateCrop(this.crop,key==='left'?-1:1));
    if(key==='flipX'||key==='flipY')return this.setCrop({...this.crop,[key]:!this.crop[key]});
  }
}
