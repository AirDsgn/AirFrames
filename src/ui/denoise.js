import {$,$$,button,icon,escape,modal,closeDialog,paint,bindDrag,disposableURLs,report,positionBitmap} from './common.js';
import {connectSliders,slidersHTML} from './widgets.js';
import {noise,clamp} from '../core/settings.js';
import {sizeOf} from '../engine/geometry.js';
import {bundledModels} from '../engine/onnx.js';
import {preview,photoInput} from '../core/pool.js';

export class Denoise {
  constructor(app) {this.app=app;this.urls=disposableURLs();this.token=0;}
  open() {
    this.photo=this.app.active;
    if(!this.photo) return;
    const s=structuredClone(this.photo.state);
    if(!s.LuminanceSmoothing&&!s.ColorNoiseReduction) {s.LuminanceSmoothing=60;s.ColorNoiseReduction=40;}
    this.state=s;this.x=.5;this.y=.5;this.split=.5;
    const body='<div class="noise-body"><div class="loupe-col"><div class="loupe" id="loupe"><canvas hidden></canvas>'+
      '<span class="before">До</span><span class="after">После</span>'+
      '<div id="noiseSplit"><span>'+icon('move-horizontal',17)+'</span></div><output id="inference"></output></div>'+
      '<div class="loupe-foot">'+icon('scan-search',16)+'<span>1:1</span><span class="cut">'+escape(this.photo.name)+'</span><span class="grow"></span><span class="cut" id="provider"></span></div></div>'+
      '<div class="noise-options"><div class="segmented">'+button('gpu-mode','sliders-horizontal','GPU','','',15)+button('neural-mode','brain-circuit','ONNX','','',16)+'</div>'+
      '<div class="noise-model"></div><div class="noise-sliders">'+slidersHTML(noise,s,'noise-')+'</div>'+
      '<div class="navigator"><div id="noiseMap" aria-busy="true">'+icon('loader-circle',16,'spinner')+'<img hidden alt=""><span></span></div>'+
      '<p>Перетащите рамку на миниатюре или двигайте кадр в лупе.</p></div></div></div>';
    this.el=modal({title:'AI Denoise',glyph:'sparkles',size:'noise-modal',body,
      footer:button('close-dialog','','Отмена','secondary')+button('noise-apply','check','Применить','primary','disabled'),
      onclose:()=>{
        this.token++;this.urls.clear();this.resize?.disconnect();
        preview.cancelPending('loupe');preview.cancelPending('noise-map');
        if(this.canvas)this.canvas.width=this.canvas.height=1;
        this.el=this.resize=this.canvas=this.loupe=this.photo=this.state=null;
        this.app.trimPreview();
      }});
    this.loupe=$('#loupe');
    this.canvas=$('canvas',this.loupe);
    this.navigator($('#noiseMap'));
    $('[data-action="noise-apply"]',this.el).onclick=()=>{
      this.app.adjust(Object.fromEntries([...noise,'neural'].map(k=>[k,this.state[k]])),true,'AI Denoise');
      closeDialog();this.app.inspector.show();
    };
    for(const [key,id] of [['gpu','gpu-mode'],['onnx','neural-mode']]) $('[data-action="'+id+'"]',this.el).onclick=()=>{
      this.state.neural.engine=key;this.settings();this.redraw();
    };
    connectSliders(this.el,()=>s,(k,v)=>{s[k]=v;this.redraw();});
    $('#noiseMap').onpointerdown=e=>{
      const box=$('#noiseMap').getBoundingClientRect();
      const drag=q=>{this.x=(q.clientX-box.left)/box.width;this.y=(q.clientY-box.top)/box.height;this.redraw();};
      drag(e);bindDrag(e,drag);
    };
    this.loupe.onpointerdown=e=>{
      const b=this.canvas.getBoundingClientRect();
      if(e.target.closest('#noiseSplit')){
        bindDrag(e,q=>{this.split=clamp((q.clientX-b.left)/b.width,.01,.99);this.redraw(true);});return;
      }
      const {w,h}=sizeOf(this.photo.meta,s.crop),x=this.x,y=this.y;
      bindDrag(e,q=>{this.x=x-(q.clientX-e.clientX)*devicePixelRatio/w;this.y=y-(q.clientY-e.clientY)*devicePixelRatio/h;this.redraw();});
    };
    this.settings();
    const pane=$('.modal-content',this.el);
    this.resize=new ResizeObserver(()=>{
      // Scrolling layers can receive a final fractional translation in Blink.
      // Only create the scroll surface when the controls actually overflow.
      pane.classList.toggle('fits',pane.scrollHeight<=pane.clientHeight&&pane.scrollWidth<=pane.clientWidth);
      this.redraw();
    });
    this.resize.observe(this.loupe,{box:'device-pixel-content-box'});
    for(const el of [pane,$('.noise-body',this.el)])this.resize.observe(el);
  }
  async navigator(map) {
    const photo=this.photo,revision=photo.revision;
    const {w,h}=sizeOf(photo.meta,photo.state.crop);
    const scale=Math.min(135/w,98/h);
    map.style.width=Math.max(1,Math.round(w*scale))+'px';
    map.style.height=Math.max(1,Math.round(h*scale))+'px';
    try {
      // The gallery cover may still represent the previous edit during
      // the debounce interval. A different crop would also misplace the box.
      const thumb=photo.thumb&&photo.thumbRevision===revision?photo.thumb:
        (await preview.run('cover',photoInput(photo),{key:'noise-map',priority:7})).thumb;
      if(!map.isConnected)return;
      const img=$('img',map);
      img.src=this.urls.add(thumb);
      await img.decode();
      if(!map.isConnected)return;
      img.hidden=false;
      map.dataset.revision=String(revision);
    } catch(error) {
      if(map.isConnected&&error.name!=='AbortError')report(error);
    } finally {
      map.setAttribute('aria-busy','false');
      $('.spinner',map)?.remove();
    }
  }
  settings() {
    const config=this.state.neural;
    const onnx=config.engine==='onnx';
    for(const [id,on] of [['gpu-mode',!onnx],['neural-mode',onnx]]) $('[data-action="'+id+'"]',this.el).setAttribute('aria-pressed',on);
    const holder=$('.noise-model',this.el);
    if(!onnx) {
      holder.innerHTML='<h3>Многомасштабный фильтр</h3><p>Раздельная обработка яркости и цвета с защитой границ.</p>';return;
    }
    const models=[...bundledModels,...this.app.models];
    const option=([k,v],val)=>'<option value="'+escape(k)+'" '+(String(k)===String(val)?'selected':'')+'>'+escape(v)+'</option>';
    const select=(key,text,items)=>'<label class="field">'+text+'<select data-opt="'+key+'">'+items.map(i=>option(i,config[key])).join('')+'</select></label>';
    const model=models.find(m=>m.id===config.model);
    const external=!bundledModels.some(m=>m.id===config.model);
    holder.innerHTML='<div class="row">'+select('model','Модель',models.map(m=>[m.id,m.name]))+button('import-onnx','file-up','Загрузить локальную модель ONNX','iconbtn')+'</div>'+
      '<small class="schema">'+(model?.schema?escape(model.schema.input.order+' · '+model.schema.input.shape.join(' × ')):'NCHW · RGB · float32 · '+(config.model==='airframes-d'?'Для RAW':'Быстрый режим'))+'</small>'+
      '<details class="model-advanced"><summary>Параметры модели</summary>'+
      select('provider','Вычисления',[['auto','Автоматически'],['webgpu','WebGPU'],['wasm','WASM']])+
      (external?select('domain','Данные на входе',[['linear','Линейный RGB · 0…1'],['srgb','sRGB · 0…1'],['srgb255','sRGB · 0…255'],['linear255','Линейный RGB · 0…255']])+
      select('output','Выход',[['image','Чистое изображение'],['noise','Предсказанный шум']]):'')+
      (!model?.schema?.input.w||!model?.schema?.input.h?select('tile','Сторона тайла',[[128,128],[256,256],[512,512]]):'')+
      select('overlap','Перекрытие с каждой стороны',[[16,'16 px'],[32,'32 px'],[48,'48 px'],[64,'64 px']])+
      (model?.schema?.extra||model?.schema?.input.c===4?'<label class="field">Уровень шума σ<input data-opt="sigma" type="number" min="0" max="255" value="'+config.sigma+'"></label>':'')+'</details>';
    for(const el of $$('[data-opt]',holder))el.onchange=()=>{
      const k=el.dataset.opt;config[k]=['tile','overlap','sigma'].includes(k)?+el.value:el.value;
      if(k==='sigma'){config.sigma=clamp(config.sigma,0,255);el.value=config.sigma;}
      if(k==='model') {
        config.output='image';config.domain='linear';this.settings();
      }
      this.redraw();
    };
    $('[data-action="import-onnx"]',this.el).onclick=()=>$('#weightsInput').click();
  }
  async importWeights(file) {
    if(!file||!this.el) return;
    const status=$('#inference');
    status.hidden=false;status.textContent='Проверяем тензоры…';
    try {
      const model=await this.app.db.cacheModel(file,(id,file)=>preview.run('model',{id,file},{priority:10}));
      this.app.models=await this.app.db.all('models');
      if(!this.el)return;
      Object.assign(this.state.neural,{model:model.id,domain:'linear',output:'image'});
      this.settings();this.redraw();
    } finally { if(status.isConnected) status.hidden=true; }
  }
  redraw(splitOnly=false) {
    if(!this.el||!this.loupe.clientWidth)return;
    const token=++this.token;
    const size=sizeOf(this.photo.meta,this.state.crop),dpr=devicePixelRatio||1;
    const box=this.loupe.getBoundingClientRect();
    const ox=Math.round(box.left*dpr),oy=Math.round(box.top*dpr);
    const width=Math.round(box.right*dpr)-ox,height=Math.round(box.bottom*dpr)-oy;
    const w=Math.max(1,Math.min(size.w,width)),h=Math.max(1,Math.min(size.h,height));
    const sx=w/size.w,sy=h/size.h;
    const left=clamp(Math.round(this.x*size.w-w*.5),0,size.w-w),top=clamp(Math.round(this.y*size.h-h*.5),0,size.h-h);
    const rect={x:left/size.w,y:top/size.h,w:sx,h:sy};
    this.x=rect.x+sx*.5;this.y=rect.y+sy*.5;
    $('#noiseMap span').style.cssText='left:'+rect.x*100+'%;top:'+rect.y*100+'%;width:'+sx*100+'%;height:'+sy*100+'%';
    const x=ox+Math.round((width-w)/2),y=oy+Math.round((height-h)/2);
    positionBitmap(this.canvas,box.left,box.top,x,y,w,h,dpr);
    $('#noiseSplit').style.left=((x+this.split*w)/dpr-box.left)+'px';
    const status=$('#inference');
    const apply=$('[data-action="noise-apply"]',this.el);
    if(!splitOnly||apply.disabled){
      status.textContent='Обработка…';status.hidden=false;apply.disabled=true;
    }
    $('.form-error',this.el)?.remove();
    const payload={...photoInput(this.photo),state:this.state,w,h,rect,native:true,split:this.split,noiseBefore:true,histogram:false};
    preview.run('render',payload,{key:'loupe',priority:8,oninfo:i=>{
      if(token===this.token&&i.phase==='inference')status.textContent='Тайл '+i.index+' из '+i.total;
    }}).then(result=>{
      if(this.token!==token) {result.bitmap.close();return;}
      paint(this.canvas,result.bitmap);this.canvas.hidden=false;status.hidden=true;
      const engine=this.state.neural.engine;
      $('#provider').textContent=engine==='onnx'?(result.provider==='webgpu'?'ONNX · WebGPU':'ONNX · WASM'):'WebGL 2';
      apply.disabled=false;
    }).catch(err=>{if(this.token===token&&err.name!=='AbortError'){status.hidden=true;apply.disabled=true;report(err);}});
  }
}
