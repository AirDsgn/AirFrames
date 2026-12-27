import {paths} from './icons.js';
export const $=(q,node=document)=>node.querySelector(q);
export const $$=(q,node=document)=>Array.from(node.querySelectorAll(q));
export const escape=text=>String(text??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function icon(name,size=18,extra='') {
  if(!paths[name]) throw new Error('Не найден значок '+name);
  return '<svg class="icon '+extra+'" viewBox="0 0 24 24" width="'+size+'" height="'+size+'" aria-hidden="true">'+paths[name]+'</svg>';
}
export function button(action,glyph,label,style='iconbtn',attrs='',size=18) {
  const text=escape(label);
  const iconOnly=style.split(' ').includes('iconbtn');
  return '<button type="button" class="'+style+'" data-action="'+action+'" aria-label="'+text+'" '+(iconOnly?'data-hint="'+text+'" ':'')+attrs+'>'+
    (glyph?icon(glyph,size):'')+(iconOnly?'':'<span>'+text+'</span>')+'</button>';
}
export const separator='<span class="separator"></span>';
export function item(action,glyph,label,hotkey='',attrs='') {
  return '<button type="button" class="menu-item" data-action="'+action+'" '+attrs+'>'+icon(glyph,16)+'<span>'+escape(label)+'</span>'+(hotkey?'<kbd>'+escape(hotkey)+'</kbd>':'')+'</button>';
}
export const brand='<span class="brand"><img src="./assets/mark.svg" width="35" height="35" alt="">AirFrames</span>';
export const plural=(n,one='кадр',few='кадра',many='кадров')=>n+' '+(n%100>=11&&n%100<=14?many:n%10===1?one:n%10>=2&&n%10<=4?few:many);
export const bytes=n=>n>1048576?(n/1048576).toFixed(1)+' МБ':Math.max(1,Math.round(n/1024))+' КБ';
export const fmtDate=x=>new Intl.DateTimeFormat('ru',{day:'numeric',month:'short',year:'numeric'}).format(new Date(x));
export const duration=t=>t>=3600?Math.floor(t/3600)+' ч '+Math.floor(t%3600/60)+' мин':t>=60?Math.floor(t/60)+' мин '+Math.floor(t%60)+' с':Math.ceil(t)+' с';
export function readableExposure(t){
  return !t?'':t<.5?'1/'+Math.round(1/t)+' с':Number(t.toFixed(2))+' с';
}
export function cameraData(m) {
  return [m.focal&&Number(m.focal.toFixed(1))+' мм',m.aperture&&'ƒ/'+Number(m.aperture.toFixed(1)),readableExposure(m.exposure),m.iso&&'ISO '+m.iso].filter(Boolean);
}
export function show(node,visible){node.hidden=!visible;}
// Chromium may round both edges of a replaced element in CSS pixels.
// Give it an integer layout box and position the final bitmap on the
// physical-pixel grid, including when the display scale is fractional.
export function positionBitmap(canvas,parentX,parentY,x,y,w,h,dpr) {
  const tx=x/dpr,ty=y/dpr,l=Math.round(tx),t=Math.round(ty);
  Object.assign(canvas.style,{left:(l-parentX)+'px',top:(t-parentY)+'px',
    width:w+'px',height:h+'px',transformOrigin:'0 0',
    transform:'translate('+(tx-l)+'px,'+(ty-t)+'px) scale('+(1/dpr)+')'});
}
export function paint(canvas,bitmap) {
  if(!canvas?.isConnected){bitmap.close();return;}
  if(canvas.width!==bitmap.width)canvas.width=bitmap.width;
  if(canvas.height!==bitmap.height)canvas.height=bitmap.height;
  const ctx=canvas.getContext('bitmaprenderer');
  if(!ctx){bitmap.close();throw new Error('Браузер не поддерживает перенос текстуры на экран');}
  ctx.transferFromImageBitmap(bitmap);
  bitmap.close();
  canvas.hidden=false;
}
export function disposableURLs() {
  const urls=new Set();
  return {
    add(blob){const url=URL.createObjectURL(blob);urls.add(url);return url;},
    drop(url){if(urls.delete(url)) URL.revokeObjectURL(url);},
    clear(){for(const url of urls) URL.revokeObjectURL(url);urls.clear();}
  };
}
let toastTimer;
export function notify(message,type='info',ms=3200) {
  const toast=$('#toast');
  toast.className=type;
  toast.innerHTML=icon(type==='error'?'circle-alert':type==='success'?'circle-check':'info',17)+'<span>'+escape(message)+'</span>';
  show(toast,true);
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>show(toast,false),ms);
}
export function explain(error){
  const text=error?.message||String(error);
  if(error?.name==='QuotaExceededError'||/quota exceeded|exceed its storage quota/i.test(text))
    return 'Не хватает места в локальном хранилище браузера. Освободите место на диске и повторите операцию.';
  if(error?.name==='NotReadableError'||/could not be read/i.test(text))
    return 'Не удалось прочитать файл. Проверьте доступ к исходнику и свободное место на диске.';
  if(error?.name==='NotAllowedError')return 'Нет разрешения на доступ к файлу или папке.';
  if(/LibRaw.*Unsupported file format or not RAW/i.test(text))
    return 'LibRaw не распознал RAW. Проверьте формат, целостность файла и поддержку камеры.';
  if(/LibRaw.*(data error|corrupt|end of file|truncated)/i.test(text))
    return 'LibRaw обнаружил повреждённые данные. Попробуйте другую копию исходника.';
  if(/protobuf parsing failed|invalid protobuf/i.test(text))
    return 'Не удалось прочитать граф ONNX. Выберите целый файл .onnx со встроенными весами.';
  return text;
}
export function report(err) {
  if(err?.name==='AbortError')return;
  const message=explain(err);
  if($('#dialog').open) {
    let box=$('.form-error',$('#dialog'));
    if(!box) {
      box=document.createElement('p');box.className='form-error';box.setAttribute('role','alert');
      $('#dialog .modal-content').append(box);
    }
    box.textContent=message;
    box.scrollIntoView({block:'nearest'});
  } else notify(message,'error',6800);
}
export const run=fn=>Promise.resolve().then(fn).catch(report);
const dialog=$('#dialog'),pop=$('#popover');
export const dialogOpen=()=>dialog.open;
export function closePopup(){
  if(pop.matches(':popover-open')) pop.hidePopover();
  pop.replaceChildren();
  pop.onchange=null;
  popupAnchor=null;
}
let popupAnchor;
export function popup(anchor,html,type='menu',bind=null) {
  const opened=pop.matches(':popover-open')&&anchor===popupAnchor;
  closePopup(); if(opened) return false;
  popupAnchor=anchor;
  pop.className=type;
  pop.innerHTML=html;
  pop.style.visibility='hidden';
  pop.showPopover();
  bind?.(pop);
  const rect=anchor.getBoundingClientRect?.()||anchor;
  const width=pop.offsetWidth,height=pop.offsetHeight;
  const intended=type==='quick-pop'?rect.right-width:(rect.left+rect.right-width)/2;
  const left=Math.min(innerWidth-width-10,Math.max(10,intended));
  const y=rect.bottom+9;
  pop.style.left=left+'px';
  pop.style.top=Math.max(8,Math.min(innerHeight-height-8,y+height>innerHeight-10&&rect.top>height+8?rect.top-height-8:y))+'px';
  pop.style.visibility='visible';
  return true;
}
let cleanup;
export function closeDialog() {
  closePopup();
  if(!dialog.open||dialog.getAttribute('aria-busy')==='true') return;
  hideTip();document.body.append($("#tip"));dialog.close();
  cleanup?.();cleanup=null;
  dialog.replaceChildren();
}
export function modal({title,body,footer='',size='',onclose,glyph}) {
  closeDialog();
  closePopup();
  cleanup=onclose;
  dialog.className=size;
  dialog.innerHTML='<header class="modal-head">'+(glyph?icon(glyph,20):'')+'<h2 id="dialogTitle">'+escape(title)+'</h2>'+
    button('close-dialog','x','Закрыть')+'</header><div class="modal-content">'+body+'</div>'+
    (footer?'<footer class="modal-footer">'+footer+'</footer>':'');
  dialog.showModal();
  return dialog;
}
dialog.addEventListener('cancel',e=>{e.preventDefault();closeDialog();});
dialog.addEventListener('click',ev=>{
  if(ev.target!==dialog) return;
  const r=dialog.getBoundingClientRect();
  if(ev.clientX<r.left||ev.clientX>r.right||ev.clientY<r.top||ev.clientY>r.bottom) closeDialog();
});
export function askName({title,label='Название',value='',cta='Создать',onSubmit}) {
  const el=modal({title,body:'<form id="nameForm"><label class="field">'+escape(label)+'<input type="text" maxlength="100" id="nameField" required autocomplete="off" value="'+escape(value)+'"></label></form>',
    footer:button('close-dialog','','Отмена','secondary')+'<button class="primary" form="nameForm">'+escape(cta)+'</button>'});
  const input=$('#nameField');
  input.focus();input.select();
  $('#nameForm').onsubmit=event=>{
    event.preventDefault();
    const name=input.value.trim();
    if(!name) return input.focus();
    closeDialog();run(()=>onSubmit(name));
  };
  return el;
}
export function confirmAction(title,description,action,onConfirm,subject='') {
  const name=subject?'<p class="confirm-name" dir="auto">'+escape(subject)+'</p>':'';
  const d=modal({title,body:name+'<p class="modal-copy">'+escape(description)+'</p>',
    footer:button('close-dialog','','Отмена','secondary')+'<button type="button" class="destructive">'+escape(action)+'</button>'});
  const confirm=$('.destructive',d);
  confirm.onclick=async()=>{
    if(confirm.disabled)return;
    d.setAttribute('aria-busy','true');
    for(const el of $$('button',d))el.disabled=true;
    confirm.textContent='Удаление…';
    let success=false;
    try{await onConfirm();success=true;}
    catch(error){report(error);}
    finally{
      d.removeAttribute('aria-busy');
      if(confirm.isConnected){
        if(success)closeDialog();
        else {
          for(const el of $$('button',d))el.disabled=false;
          confirm.textContent=action;
          confirm.focus();
        }
      }
    }
  };
}
let tipTimer,owner;
function hideTip(){clearTimeout(tipTimer);owner=null;$('#tip').hidden=true;}
document.addEventListener('pointerover',e=>{
  const el=e.target.closest?.('[data-hint]');
  if(!el||el===owner||e.pointerType==='touch') return;
  hideTip();owner=el;
  tipTimer=setTimeout(()=>{
    if(!el.isConnected||!el.matches(':hover')||!el.dataset.hint) return;
    const tip=$('#tip');
    (dialog.open?dialog:document.body).append(tip);
    tip.textContent=el.dataset.hint;tip.hidden=false;
    const r=el.getBoundingClientRect();
    tip.style.left=Math.max(8,Math.min(innerWidth-tip.offsetWidth-8,r.left+(r.width-tip.offsetWidth)/2))+'px';
    const above=r.bottom+10+tip.offsetHeight>innerHeight||
      (el.hasAttribute('data-hint-above')&&r.top>tip.offsetHeight+8);
    tip.style.top=(above?r.top-tip.offsetHeight-8:r.bottom+8)+'px';
  },440);
});
document.addEventListener('pointerout',e=>{if(owner&&!owner.contains(e.relatedTarget)) hideTip();});
document.addEventListener('pointerdown',e=>{
  hideTip();
  if(!pop.contains(e.target)&&!popupAnchor?.contains?.(e.target)) closePopup();
},true);
window.addEventListener('resize',()=>{closePopup();hideTip();});
document.addEventListener('click',e=>{
  const btn=e.target.closest?.('[data-action]');
  if(btn?.dataset.action==='close-dialog') closeDialog();
  if(btn?.classList.contains('menu-item')) closePopup();
});
export function bindDrag(start,move,end) {
  start.preventDefault();
  const target=start.currentTarget || start.target;
  const id=start.pointerId;
  const drag=ev=>{if(ev.pointerId===id) move(ev);};
  const stop=ev=>{
    if(ev.pointerId!==id) return;
    window.removeEventListener('pointermove',drag);
    window.removeEventListener('pointerup',stop);
    window.removeEventListener('pointercancel',stop);
    if(target.hasPointerCapture?.(id)) target.releasePointerCapture(id);
    end?.(ev);
  };
  if(target.setPointerCapture && start.type==='pointerdown') target.setPointerCapture(id);
  window.addEventListener('pointermove',drag);
  window.addEventListener('pointerup',stop);
  window.addEventListener('pointercancel',stop);
}
