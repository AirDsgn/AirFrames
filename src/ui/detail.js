import {$,icon,button,separator,escape,bindDrag,disposableURLs,positionBitmap} from './common.js';
import {sizeOf,oriented,aspectValue,fullRect} from '../engine/geometry.js';
import {clamp} from '../core/settings.js';
export const stars=(rating,prefix='rate')=>'<span class="stars">'+Array.from({length:5},(_,i)=>button(prefix+'-'+(i+1),'star',(i+1)+' из 5','iconbtn star '+(i<rating?'lit':''),'aria-pressed="'+(i<rating)+'"',16)).join('')+'</span>';

export class Detail {
  constructor(app) {
    this.app=app;
    this.root=$('#detail');this.viewport=$('#viewport');this.plane=$('#imagePlane');this.view=$('#photoView');
    this.splitLine=$('#compareHandle');this.grid=$('#cropLayer');
    this.urls=disposableURLs();this.scale=1;this.split=.5;this.compare=false;this.before=false;
    this.fitted=true;this.tx=0;this.ty=0;
    this.viewport.addEventListener('wheel',e=>{
      e.preventDefault();if(this.cropping) return;
      if(e.deltaX&&!e.ctrlKey&&!e.metaKey&&Math.abs(e.deltaX)>Math.abs(e.deltaY)){
        this.tx-=e.deltaX;this.ty-=e.deltaY;this.layout();return;
      }
      const b=this.viewport.getBoundingClientRect();
      this.zoom(this.scale*Math.exp(-clamp(e.deltaY*(e.deltaMode?16:1),-180,180)*(e.ctrlKey ? .009 : .0023)),e.clientX-b.left,e.clientY-b.top);
    },{passive:false});
    this.splitLine.innerHTML='<span>'+icon('move-horizontal',17)+'</span>';
    this.viewport.addEventListener('pointerdown',e=>this.down(e));
    this.viewport.addEventListener('dblclick',e=>{
      if(this.cropping||e.target.closest('button,#compareHandle')||this.app.picking) return;
      const b=this.viewport.getBoundingClientRect();
      if(this.fitted) this.zoom(1,e.clientX-b.left,e.clientY-b.top);
      else this.fit();
    });
    this.grid.innerHTML='<div class="thirds"></div>'+['nw','n','ne','w','e','sw','s','se'].map(k=>'<i data-handle="'+k+'"></i>').join('');
    this.ro=new ResizeObserver(()=>{
      if(!this.root.hidden&&this.app.active) this.layout();
    });
    this.ro.observe(this.viewport,{box:'device-pixel-content-box'});
    this.filmObserver=new IntersectionObserver(entries=>{
      for(const {target,isIntersecting} of entries){
        if(!target.isConnected)continue;
        target.inView=isIntersecting;
        this.filmImage(target);
      }
    },{root:$('#filmstrip'),rootMargin:'0px 85px'});
    $('#filmstrip').addEventListener('scroll',()=>{
      if(!this.filmRows||this.stripFrame)return;
      this.stripFrame=requestAnimationFrame(()=>{
        this.stripFrame=null;
        if(this.filmRows)this.film(true);
      });
    });
    $('#filmstrip').addEventListener('wheel',e=>{
      if(Math.abs(e.deltaY)>Math.abs(e.deltaX)) {e.preventDefault();$('#filmstrip').scrollLeft+=e.deltaY;}
    },{passive:false});
  }
  get cropping(){return this.app.inspector.mode==='crop';}
  get dims(){
    const p=this.app.active;
    return this.cropping?oriented(p.meta,this.app.inspector.crop):sizeOf(p.meta,p.state.crop);
  }
  setup(reset=true) {
    const app=this.app,p=app.active;
    if(!p?.meta) return;
    if(reset){this.fitted=true;this.compare=false;this.before=false;this.split=.5;this.tx=this.ty=0;}
    this.urls.clear();
    // A previously cropped thumbnail must not be stretched behind a full
    // sensor view. In crop mode start with the uncropped linear proxy.
    this.plane.innerHTML=(p.thumb&&!this.cropping&&p.thumbRevision===p.revision?'<img class="underlay" alt="" src="'+this.urls.add(p.thumb)+'">':'')+'<canvas id="liveDetail" hidden></canvas>';
    this.tools();
    this.film();this.layout();
  }
  close(){
    this.filmRows=null;cancelAnimationFrame(this.stripFrame);this.stripFrame=null;
    this.filmObserver.disconnect();
    this.urls.clear();
    this.plane.replaceChildren();$('#filmstrip').replaceChildren();this.before=false;
  }
  tools(){
    const p=this.app.active;if(!p) return;
    const dims=this.dims;
    $('#detailHUD').innerHTML='<div class="hud meta"><span>'+escape(p.name)+'</span><small>'+dims.w+' × '+dims.h+'</small></div>'+
      '<div class="comparison-labels" '+(this.before||this.compare?'':'hidden')+'><span>До</span>'+(!this.before?'<span>После</span>':'')+'</div>';
    $('#detailTools').innerHTML='<div class="row detail-left">'+
      button('detail-prev','chevron-left','Предыдущий кадр · ←')+button('detail-next','chevron-right','Следующий кадр · →')+
      separator+button('flag','flag','Отобрать · P','iconbtn','aria-pressed="'+(p.flag===1)+'"',16)+button('reject','flag-off','Отклонить · X','iconbtn','aria-pressed="'+(p.flag===-1)+'"',16)+stars(p.rating)+'</div>'+
      '<div class="row detail-mid">'+button('compare','columns-2','До / После','quiet','aria-pressed="'+this.compare+'" '+(this.cropping?'disabled':''),16)+'</div>'+
      '<div class="row detail-right">'+button('detail-fit','scan','Вписать в окно','iconbtn','aria-pressed="'+this.fitted+'"')+
      button('zoom-100','','100%','textbtn','aria-pressed="'+(!this.fitted&&this.scale===1)+'" '+(this.cropping?'disabled':''))+
      button('zoom-200','','200%','textbtn','aria-pressed="'+(!this.fitted&&this.scale===2)+'" '+(this.cropping?'disabled':''))+
      '<output id="detailScale" class="numeric"></output>'+separator+
      button('filmstrip','gallery-horizontal-end','Лента кадров','iconbtn','aria-pressed="'+this.app.prefs.filmstrip+'"')+'</div>';
    $('#filmstrip').hidden=!this.app.prefs.filmstrip;
    this.hud();
  }
  hud(){
    const hud=$('#detailHUD');
    const labels=$('.comparison-labels',hud);
    if(labels)labels.hidden=!(this.compare||this.before);
    const meta=$('.meta',hud);
    if(meta) meta.hidden=this.compare||this.before||this.cropping;
    const scale=$('#detailScale');
    if(scale){
      scale.textContent=Math.round(this.scale*100)+'%';
      scale.hidden=!this.fitted&&(this.scale===1||this.scale===2);
    }
    for(const [key,on] of [['detail-fit',this.fitted],['zoom-100',!this.fitted&&this.scale===1],['zoom-200',!this.fitted&&this.scale===2]]){
      const el=$('[data-action="'+key+'"]');
      if(el){el.setAttribute('aria-pressed',on);el.disabled=this.cropping&&key!=='detail-fit';}
    }
  }
  filmImage(button) {
    const img=$('img',button);
    const thumb=button.inView&&this.app.byId(button.dataset.id)?.thumb;
    if(thumb===button.thumb)return;
    if(img.hasAttribute('src'))this.urls.drop(img.src);
    button.thumb=thumb;
    if(thumb)img.src=this.urls.add(thumb);
    else img.removeAttribute('src');
  }
  updatePreview(p){
    const el=$('#filmstrip [data-id="'+p.id+'"]');
    if(el) {
      const {w,h}=sizeOf(p.meta,p.state.crop);
      el.style.aspectRatio=w+' / '+h;
      this.filmImage(el);
    }
    if(p!==this.app.active)return;
    const underlay=$('img.underlay',this.plane);
    if(underlay&&p.thumb){
      this.urls.drop(underlay.src);
      underlay.src=this.urls.add(p.thumb);
    }
  }
  film(onScroll=false) {
    const strip=$('#filmstrip');
    const photos=onScroll?this.filmRows:strip.hidden?[]:this.app.board.list().filter(p=>p.thumb&&!p.pending);
    const virtual=photos.length>140;
    const stride=83;
    const center=virtual?(onScroll?strip.scrollLeft+strip.clientWidth/2:
      stride*Math.max(0,photos.findIndex(p=>p.id===this.app.activeId))):0;
    const count=Math.ceil(strip.clientWidth/stride)+28;
    const from=virtual?Math.max(0,Math.min(photos.length-count,Math.floor(center/stride-count/2))):0;
    if(onScroll&&this.stripStart===from)return;
    this.filmRows=virtual?photos:null;this.stripStart=from;
    this.filmObserver.disconnect();
    for(const img of strip.querySelectorAll('img[src]'))this.urls.drop(img.src);
    strip.replaceChildren();
    if(strip.hidden) return;
    const spacer=n=>{
      if(n<=0)return;
      const space=document.createElement('div');
      space.style.flex='none';space.style.width=(n*stride-7)+'px';strip.append(space);
    };
    const visible=virtual?photos.slice(from,from+count):photos;
    spacer(from);
    for(const p of visible) {
      const b=document.createElement('button');
      b.dataset.id=p.id;b.dataset.action='open-strip';b.dataset.hint=p.name;
      b.setAttribute('aria-label',p.name);b.setAttribute('aria-current',String(p.id===this.app.activeId));
      const {w,h}=sizeOf(p.meta,p.state.crop);
      b.style.aspectRatio=w+' / '+h;
      if(virtual)b.style.width=(stride-7)+'px';
      b.innerHTML='<img alt="">'+(p.rating?'<small>★ '+p.rating+'</small>':'');
      strip.appendChild(b);this.filmObserver.observe(b);
    }
    spacer(photos.length-from-visible.length);
    if(!onScroll)$('button[aria-current=true]',strip)?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  fit(){this.fitted=true;this.layout();}
  zoom(z,x=this.viewport.clientWidth/2,y=this.viewport.clientHeight/2) {
    if(this.cropping) return;
    const next=clamp(z,.01,12),factor=next/this.scale;
    const w=this.viewport.clientWidth,h=this.viewport.clientHeight;
    this.tx=(x-w/2)*(1-factor)+this.tx*factor;this.ty=(y-h/2)*(1-factor)+this.ty*factor;
    this.scale=next;this.fitted=false;this.layout();
  }
  layout(render=true) {
    const p=this.app.active;
    if(!p||this.root.hidden) return;
    const {w,h}=this.dims,W=this.viewport.clientWidth,H=this.viewport.clientHeight;
    if(!W||!H) return;
    const dpr=devicePixelRatio||1;
    if(this.fitted||this.cropping) {
      const pad=this.cropping?68:42;
      this.scale=Math.max(.004,Math.min((W-pad)/w,(H-pad)/h)*dpr);
      this.tx=0;this.ty=0;
    }
    // Resolve both edges and all pan offsets on the physical pixel grid.
    // Rounding a 1367 px photo to CSS pixels before dividing the view can
    // blur the entire 1:1 image on 125% / 150% displays.
    const box=this.viewport.getBoundingClientRect();
    const ox=Math.round(box.left*dpr),oy=Math.round(box.top*dpr);
    const Wpx=Math.max(1,Math.round(box.right*dpr)-ox),Hpx=Math.max(1,Math.round(box.bottom*dpr)-oy);
    const pw=Math.max(1,Math.round(w*this.scale)),ph=Math.max(1,Math.round(h*this.scale));
    const width=pw/dpr,height=ph/dpr;
    const overX=Math.max(0,(pw-Wpx)/(2*dpr)),overY=Math.max(0,(ph-Hpx)/(2*dpr));
    this.tx=clamp(this.tx,-overX,overX);this.ty=clamp(this.ty,-overY,overY);
    const l=Math.round((Wpx-pw)/2+this.tx*dpr),t=Math.round((Hpx-ph)/2+this.ty*dpr);
    const left=(l+ox)/dpr-box.left,top=(t+oy)/dpr-box.top;
    const xpx=Math.max(0,-l),ypx=Math.max(0,-t);
    const rwpx=Math.min(pw-xpx,Wpx),rhpx=Math.min(ph-ypx,Hpx);
    const x=xpx/dpr,y=ypx/dpr,rw=rwpx/dpr,rh=rhpx/dpr;
    this.visible={x,y,w:rw,h:rh,rect:{x:xpx/pw,y:ypx/ph,w:rwpx/pw,h:rhpx/ph}};
    this.view.style.cssText='width:'+width+'px;height:'+height+'px;left:'+left+'px;top:'+top+'px';
    this.gridPixels={x:l+ox,y:t+oy,w:pw,h:ph,dpr};
    // Keep the old bitmap attached while the worker develops the next view.
    const canvas=$('#liveDetail',this.plane);
    if(canvas?.imageRect)this.place(canvas,canvas.imageRect);
    this.view.classList.toggle('magnified',!!(overX||overY));
    this.grid.hidden=!this.cropping;
    this.splitLine.hidden=!this.compare||this.before||this.cropping;
    this.splitLine.style.cssText='left:'+(x+rw*this.split)+'px;top:'+y+'px;height:'+rh+'px';
    this.hud();
    if(this.cropping) this.gridLayout();
    if(render) this.app.render();
  }
  request(fast=false) {
    const canvas=$('#liveDetail');
    if(!this.visible||!canvas) return null;
    const {w,h}=this.visible,rect=this.cropping?fullRect():this.visible.rect;
    const limit=fast?880:!this.fitted&&(this.scale===1||this.scale===2)?Math.min(8192,this.app.gpuStats?.maxSize||8192):4096;
    const factor=Math.min(devicePixelRatio||1,limit/Math.max(w,h));
    return {canvas,rect,w:Math.max(1,Math.round(w*factor)),h:Math.max(1,Math.round(h*factor)),
      native:!fast,split:this.cropping?0:this.before?1:this.compare?this.split:0};
  }
  place(canvas,rect) {
    const {x,y,w,h,dpr}=this.gridPixels;
    canvas.imageRect=rect;
    if((this.cropping||this.fitted)&&rect.x===0&&rect.y===0&&rect.w===1&&rect.h===1){
      canvas.style.cssText='inset:0;width:100%;height:100%';
      return;
    }
    canvas.style.right=canvas.style.bottom='';
    positionBitmap(canvas,x/dpr,y/dpr,x+Math.round(rect.x*w),y+Math.round(rect.y*h),
      Math.max(1,Math.round(rect.w*w)),Math.max(1,Math.round(rect.h*h)),dpr);
  }
  gridLayout() {
    const c=this.app.inspector.crop;
    this.grid.style.cssText='left:'+c.x*100+'%;top:'+c.y*100+'%;width:'+c.w*100+'%;height:'+c.h*100+'%';
  }
  cropDrag(e) {
    const app=this.app,draft=app.inspector.cropDraft;
    if(!draft)return;
    const c=draft.value;
    const bounds=this.view.getBoundingClientRect(),{w,h}=this.dims;
    const handle=e.target.dataset.handle;
    const aspect=aspectValue(c.aspect,app.active.meta,c)*h/w;
    const min=Math.max(.015,Math.min(.2,18/Math.min(bounds.width,bounds.height)));
    let changed=false;
    bindDrag(e,q=>{
      if(draft!==app.inspector.cropDraft)return;
      const dx=(q.clientX-e.clientX)/bounds.width,dy=(q.clientY-e.clientY)/bounds.height;
      const n={...c};
      if(!handle) {n.x=clamp(c.x+dx,0,1-c.w);n.y=clamp(c.y+dy,0,1-c.h);}
      else {
        const sx=handle.includes('w')?-1:handle.includes('e')?1:0;
        const sy=handle.includes('n')?-1:handle.includes('s')?1:0;
        const ax=c.x+(1-sx)*.5*c.w,ay=c.y+(1-sy)*.5*c.h;
        const maxW=sx>0?1-ax:sx<0?ax:2*Math.min(ax,1-ax);
        const maxH=sy>0?1-ay:sy<0?ay:2*Math.min(ay,1-ay);
        let width=c.w+sx*dx,height=c.h+sy*dy;
        if(aspect) {
          if(!sx||(sy&&Math.abs(dy*aspect)>Math.abs(dx))) width=height*aspect;
          const limit=Math.min(maxW,maxH*aspect);
          width=clamp(width,Math.min(limit,Math.max(min,min*aspect)),limit);
          height=width/aspect;
        } else {
          width=clamp(width,Math.min(min,maxW),maxW);
          height=clamp(height,Math.min(min,maxH),maxH);
        }
        n.w=width;n.h=height;n.x=ax-(1-sx)*.5*width;n.y=ay-(1-sy)*.5*height;
      }
      changed=true;
      draft.set(n,false);
      this.gridLayout();app.inspector.cropInfo();
    },()=>{
      if(changed&&draft===app.inspector.cropDraft){draft.finish();app.headerState();}
    });
  }
  down(e) {
    if(e.target.closest('button')||e.button===2) return;
    if(e.target.closest('#compareHandle')) {
      const b=this.view.getBoundingClientRect(),v=this.visible;
      bindDrag(e,q=>{this.split=clamp((q.clientX-b.left-v.x)/v.w,.015,.985);this.layout();});
      return;
    }
    if(this.cropping&&e.target.closest('#cropLayer')) return this.cropDrag(e);
    const b=this.view.getBoundingClientRect();
    if(this.app.picking&&e.target.closest('#photoView')) {
      this.app.pick((e.clientX-b.left)/b.width,(e.clientY-b.top)/b.height);return;
    }
    if(this.cropping||this.fitted) return;
    const tx=this.tx,ty=this.ty;
    this.view.classList.add('panning');
    bindDrag(e,q=>{
      this.tx=tx+q.clientX-e.clientX;this.ty=ty+q.clientY-e.clientY;
      this.layout();
    },()=>{this.view.classList.remove('panning');this.layout();});
  }
}
