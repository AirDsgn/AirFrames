import {$,$$,escape,button,bindDrag} from './common.js';
import {clamp,curveKeys,sections,ranges,numberInRange,displayNumber,identityCurve,grades} from '../core/settings.js';
import {spline,parametricCurve} from '../engine/math.js';

// A reciprocal square-root scale puts 5556 K at the midpoint and gives
// common camera illuminants most of the track. The input stays in kelvin.
const cool=1/Math.sqrt(ranges.Temperature.lo),warm=1/Math.sqrt(ranges.Temperature.hi);
const temperaturePosition=k=>(1/Math.sqrt(k)-cool)/(warm-cool);
const fromPosition=u=>1/(cool+(warm-cool)*u)**2;

export const sliderHTML=(key,s,accent='',prefix='')=>{
  const r=ranges[key];
  return '<div class="slider" data-bind="'+key+'" '+(accent?'style="--slider-color:'+accent+'"':'')+'>'+
    '<div class="slider-line"><label for="'+prefix+'range-'+key+'">'+escape(r.name)+'</label><span class="num-field">'+
    '<input type="text" inputmode="decimal" aria-label="'+escape(r.name)+' · значение" data-value="'+key+'" value="'+displayNumber(key,s[key],false)+'">'+(r.unit?'<span>'+r.unit+'</span>':'')+
    '</span></div><input aria-label="'+escape(r.name)+'" id="'+prefix+'range-'+key+'" data-param="'+key+'" type="range" min="'+r.lo+'" max="'+r.hi+'" step="'+r.step+'" value="'+s[key]+'"></div>';
};
export const slidersHTML=(keys,state,prefix='')=>keys.map(k=>sliderHTML(k,state,'',prefix)).join('');
export function refreshSlider(base,s) {
  const key=base.dataset.bind,r=ranges[key],v=s[key];
  if(!r) return;
  const range=$('[data-param]',base),field=$('[data-value]',base);
  const pos=(v-r.lo)/(r.hi-r.lo),zero=clamp(-r.lo/(r.hi-r.lo),0,1);
  if(key==='Temperature')base.style.setProperty('--shift',temperaturePosition(v)-pos);
  base.style.setProperty('--at',pos*100+'%');
  base.style.setProperty('--min',Math.min(zero,pos)*100+'%');
  base.style.setProperty('--max',Math.max(zero,pos)*100+'%');
  base.classList.toggle('bipolar',zero>0&&zero<1);
  if(+range.value!==v) range.value=v;
  if(document.activeElement!==field) field.value=displayNumber(key,v,false);
  range.setAttribute('aria-valuetext',displayNumber(key,v));
}
export function connectSliders(root,read,write,reset) {
  for(const base of $$('.slider',root)) {
    const key=base.dataset.bind;
    if(base.connectedSlider) continue;
    base.connectedSlider=true;
    const input=$('[data-param]',base),number=$('[data-value]',base),label=$('label',base);
    const update=(v,final)=>{
      write(key,numberInRange(v,key),final);
      refreshSlider(base,read());
    };
    input.oninput=()=>update(+input.value,false);
    input.onchange=()=>update(+input.value,true);
    input.onpointercancel=()=>update(+input.value,true);
    input.onpointerdown=e=>{
      if(e.button!==0||(!e.shiftKey&&key!=='Temperature'))return;
      input.focus({preventScroll:true});
      const r=ranges[key],value=read()[key],temp=key==='Temperature';
      const initial=temp?temperaturePosition(value):(value-r.lo)/(r.hi-r.lo);
      const box=input.getBoundingClientRect(),length=Math.max(1,box.width-11);
      const drag=event=>{
        const x=e.shiftKey?initial+(event.clientX-e.clientX)/(length*8):(event.clientX-box.left-5.5)/length;
        const t=clamp(x,0,1);
        update(temp?fromPosition(t):r.lo+(r.hi-r.lo)*t,false);
      };
      bindDrag(e,drag,()=>update(read()[key],true));
      drag(e);
    };
    number.onfocus=()=>{number.select();number.dataset.was=number.value;};
    number.onkeydown=e=>{
      if(e.key==='Enter') {e.preventDefault();number.blur();}
      if(e.key==='Escape'){e.stopPropagation();number.value=number.dataset.was;number.blur();}
      if(e.key==='ArrowUp'||e.key==='ArrowDown') {
        e.preventDefault();
        const step=ranges[key].step*(e.shiftKey?10:1);
        update(read()[key]+(e.key==='ArrowUp'?step:-step),true);
        number.value=displayNumber(key,read()[key],false);
      }
    };
    number.onblur=()=>{
      const v=number.value.trim().replace(',','.').replace('−','-');
      if(v.length&&Number.isFinite(+v)&&+v!==read()[key]) update(+v,true);
      number.value=displayNumber(key,read()[key],false);
    };
    const defaults=e=>{e.preventDefault();update(reset?.(key)??ranges[key].initial,true);};
    label.ondblclick=defaults;input.ondblclick=defaults;
    refreshSlider(base,read());
  }
}
export function drawHistogram(svg,bins) {
  if(!svg||!bins) return;
  const sorted=Array.from(bins.slice(1,255)).concat(Array.from(bins.slice(257,511)),Array.from(bins.slice(513,767)),Array.from(bins.slice(769,1023))).sort((a,b)=>b-a);
  const max=Math.max(1,sorted[4]);
  const gray=bins.slice(0,256).every((v,i)=>v===bins[i+256]&&v===bins[i+512]);
  const lines=(i)=>Array.from({length:256},(_,j)=>{
    const count=bins[i*256+j];
    const h=Math.min(95,93*Math.pow(count/max,.53));
    return 'L'+j+' '+(96-h).toFixed(1);
  }).join('');
  const channels=gray?[[3,'#dfdfdf',.59]]:[[0,'#ff5249',.56],[1,'#5ad67c',.52],[2,'#598eff',.66],[3,'#dedede',.16]];
  svg.innerHTML='<path stroke="#ffffff17" stroke-width=".75" d="M64 0V96M128 0V96M192 0V96M0 32H255M0 64H255"/>'+
    channels.map(([i,color,a])=>'<path d="M0 96'+lines(i)+'L255 96Z" fill="'+color+'" fill-opacity="'+a+'" stroke="'+color+'" stroke-opacity=".76" stroke-width=".62" style="mix-blend-mode:screen"/>').join('');
  for(const [side,index] of [['shadows',0],['lights',255]]) {
    const btn=$('[data-clip="'+side+'"]',svg.parentElement);
    if(btn) btn.classList.toggle('clipped',[0,256,512].some(offset=>bins[offset+index]>0));
  }
  svg.dataset.samples=bins.slice(768).reduce((a,b)=>a+b,0);
}
const curveColors=['#eaeaea','#ff8484','#83d6a3','#85b4ff'];
export class Curve {
  constructor(root,read,write) {
    this.root=root;this.read=read;this.write=write;
    this.channel=0;this.index=-1;this.param=false;
    this.build();
  }
  build(){
    const s=this.read();
    this.root.innerHTML='<div class="curve-nav">'+curveKeys.map((k,i)=>
      '<button type="button" data-channel="'+i+'" aria-pressed="'+(this.channel===i&&!this.param)+'" style="--channel:'+curveColors[i]+'" aria-label="Кривая '+['RGB','R','G','B'][i]+'"><span></span>'+['RGB','R','G','B'][i]+'</button>').join('')+
      '<div class="grow"></div>'+button('parametric','sliders-horizontal','Параметрическая кривая','iconbtn','aria-pressed="'+this.param+'"',16)+
      button('curve-reset','rotate-ccw','Сбросить кривую','iconbtn','',14)+'</div>'+
      '<div class="curve-box"><svg class="curve-graph" tabindex="0" role="application" aria-label="Тоновая кривая" viewBox="0 0 255 255" preserveAspectRatio="none"></svg></div>'+
      '<div class="curve-foot">'+(this.param?'Параметрическая':'Точечная')+'<output></output></div>'+
      '<div class="curve-bands" '+(this.param?'':'hidden')+'>'+slidersHTML([...sections.parametric,...sections.splits],s)+'</div>';
    this.svg=$('.curve-graph',this.root);
    for(const b of $$('[data-channel]',this.root)) b.onclick=()=>{
      this.channel=+b.dataset.channel;this.index=-1;this.param=false;this.build();
    };
    $('[data-action="parametric"]',this.root).onclick=()=>{this.param=!this.param;this.index=-1;this.build();};
    $('[data-action="curve-reset"]',this.root).onclick=()=>{
      const patch=this.param?Object.fromEntries([...sections.parametric,...sections.splits].map(k=>[k,ranges[k].initial])):{[this.key]:identityCurve()};
      this.index=-1;this.write(patch,true);this.draw();
    };
    this.svg.onpointerdown=e=>this.pointer(e);
    this.svg.ondblclick=e=>{e.preventDefault();this.remove(this.nearest(e));};
    this.svg.oncontextmenu=e=>{e.preventDefault();this.remove(this.nearest(e));};
    this.svg.onkeydown=e=>{
      if(this.param||this.index===-1) return;
      e.stopPropagation();
      if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();this.remove(this.index);return;}
      if(!e.key.startsWith('Arrow')) return;
      e.preventDefault();
      const [x,y]=this.read()[this.key][this.index],n=e.shiftKey?10:1;
      this.move([x+n*((e.key==='ArrowRight')-(e.key==='ArrowLeft')),y+n*((e.key==='ArrowUp')-(e.key==='ArrowDown'))],true);
    };
    connectSliders(this.root,this.read,(k,v,final)=>{this.write({[k]:v},final);this.draw();});
    this.draw();
  }
  get key(){return curveKeys[this.channel];}
  coords(e) {
    const r=this.svg.getBoundingClientRect();
    return [clamp(Math.round((e.clientX-r.left)/r.width*255),0,255),clamp(Math.round((r.bottom-e.clientY)/r.height*255),0,255)];
  }
  nearest(e) {
    const [x,y]=this.coords(e);
    let distance=11,index=-1;
    this.read()[this.key].forEach((p,i)=>{
      const d=Math.hypot(p[0]-x,p[1]-y);
      if(d<distance){distance=d;index=i;}
    });
    return index;
  }
  pointer(e) {
    if(this.param||e.button!==0)return;
    const pts=structuredClone(this.read()[this.key]);
    const xy=this.coords(e);
    let i=this.nearest(e);
    if(e.altKey) return this.remove(i);
    if(i===-1) {
      if(pts.some(p=>p[0]===xy[0])) return;
      i=pts.findIndex(p=>p[0]>xy[0]);if(i<0)i=pts.length;
      pts.splice(i,0,xy);this.write({[this.key]:pts},false);
    }
    this.index=i;this.svg.focus();this.draw();
    bindDrag(e,q=>this.move(this.coords(q),false),()=>{this.write({[this.key]:this.read()[this.key]},true);this.draw();});
  }
  move([x,y],final) {
    const pts=structuredClone(this.read()[this.key]),i=this.index;
    if(!pts[i]) return;
    pts[i]=[clamp(x,i>0?pts[i-1][0]+1:0,i<pts.length-1?pts[i+1][0]-1:255),clamp(y,0,255)];
    this.write({[this.key]:pts},final);this.draw();
  }
  remove(i) {
    if(this.param||i<0) return;
    const pts=structuredClone(this.read()[this.key]);
    if(pts.length<=2) return;
    pts.splice(i,1);this.index=-1;this.write({[this.key]:pts},true);this.draw();
  }
  draw(){
    const s=this.read(),pts=s[this.key],color=this.param?curveColors[0]:curveColors[this.channel];
    const fn=this.param?parametricCurve(s):spline(pts);
    const path=Array.from({length:256},(_,i)=>(i?'L':'M')+i+' '+(255-(this.param?fn(i/255)*255:fn(i))).toFixed(2)).join('');
    const channelPoints=this.param?sections.splits.map(k=>'<path stroke="#b6cfe562" d="M'+s[k]*2.55+' 0v255"/>').join(''):
      pts.map(([x,y],i)=>'<ellipse data-point="'+i+'" cx="'+x+'" cy="'+(255-y)+'" rx="'+(i===this.index?4:3.15)+'" ry="'+(i===this.index?5.4:4.3)+'" stroke="'+color+'" stroke-width="1.6" fill="'+(i===this.index?color:'#232323')+'"/>').join('');
    this.svg.dataset.points=JSON.stringify(pts);
    this.svg.dataset.curve=this.key;
    this.svg.innerHTML='<path stroke="#ffffff1e" d="M0 63.75H255M0 127.5H255M0 191.25H255M63.75 0V255M127.5 0V255M191.25 0V255"/><path d="M0 255L255 0" stroke-dasharray="4 5" stroke="#ffffff39"/>'+
      '<path fill="none" d="'+path+'" stroke="'+color+'" stroke-width="1.65" vector-effect="non-scaling-stroke"/>'+channelPoints;
    $('.curve-foot output',this.root).textContent=this.param?'':pts[this.index]?'Вход '+pts[this.index][0]+'  ·  Выход '+pts[this.index][1]:pts.length+' узл'+(pts.length<5?'а':'ов');
  }
}
export class Wheels {
  constructor(root,read,write) {
    this.read=read;this.write=write;this.root=root;this.index=1;this.build();
  }
  build(){
    this.root.innerHTML='<div class="wheels">'+['Тени','Средние','Света'].map((name,i)=>
      '<div class="wheel-wrap"><div role="slider" aria-label="'+name+'" tabindex="0" class="wheel" data-wheel="'+i+'"><i></i></div><button type="button" data-zone="'+i+'">'+name+'</button></div>').join('')+
      '</div><div class="zone-line"><span id="zoneTitle"></span><button type="button" data-zone="3">Глобально</button></div>'+
      '<div class="wheel-sliders"></div>'+slidersHTML(sections.gradeMix,this.read());
    for(const el of $$('[data-zone]',this.root)) el.onclick=()=>{this.index=+el.dataset.zone;this.fields();};
    for(const wheel of $$('.wheel',this.root)) {
      const i=+wheel.dataset.wheel,[h,s]=grades[i];
      wheel.onpointerdown=e=>{
        this.index=i;this.fields();
        const b=wheel.getBoundingClientRect();
        const drag=q=>{
          const x=2*(q.clientX-b.left)/b.width-1,y=1-2*(q.clientY-b.top)/b.height;
          const hue=Math.round((Math.atan2(y,x)*180/Math.PI+360)%360);
          this.write({[h]:hue,[s]:Math.round(Math.min(1,Math.hypot(x,y))*100)},false);this.refresh();
        };
        drag(e);bindDrag(e,drag,()=>this.write({[h]:this.read()[h],[s]:this.read()[s]},true));
      };
      wheel.ondblclick=()=>{this.write({[h]:0,[s]:0},true);this.refresh();};
      wheel.onkeydown=e=>{
        if(!e.key.startsWith('Arrow')) return;
        this.index=i;this.fields();e.preventDefault();e.stopPropagation();
        const dh=(e.key==='ArrowRight')-(e.key==='ArrowLeft'),ds=(e.key==='ArrowUp')-(e.key==='ArrowDown');
        this.write({[h]:(this.read()[h]+dh*3+360)%360,[s]:clamp(this.read()[s]+ds*2,0,100)},true);
        this.refresh();
      };
    }
    this.fields();
  }
  fields(){
    $('#zoneTitle',this.root).textContent=['Тени','Средние тона','Света','Общий тон'][this.index];
    $('.wheel-sliders',this.root).innerHTML=slidersHTML(grades[this.index],this.read());
    connectSliders(this.root,this.read,(key,v,final)=>{this.write({[key]:v},final);this.refresh();});
    this.refresh();
  }
  refresh(){
    const s=this.read();
    for(const wheel of $$('.wheel',this.root)) {
      const i=+wheel.dataset.wheel,[h,k]=grades[i];
      const t=s[h]*Math.PI/180;
      wheel.style.setProperty('--x',50+.48*s[k]*Math.cos(t)+'%');
      wheel.style.setProperty('--y',50-.48*s[k]*Math.sin(t)+'%');
      wheel.setAttribute('aria-valuenow',s[k]);
      wheel.setAttribute('aria-valuetext',s[h]+'°, '+s[k]+'%');
    }
    for(const el of $$('[data-zone]',this.root)) el.setAttribute('aria-pressed',+el.dataset.zone===this.index);
    for(const el of $$('.slider',this.root)) refreshSlider(el,s);
  }
}
