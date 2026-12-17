// Keep the editor at the label's viewport coordinates. Layer rows may be
// buttons and the canvas may be scaled, so never nest an input inside them.
let activeRename=null;
export function inlineName(anchor,value,commit,preview=()=>{}){
  if(!anchor?.isConnected)return;
  if(activeRename?.anchor===anchor){activeRename.field.focus();return;}
  activeRename?.finish(true);
  const scope=new AbortController(),{signal}=scope;
  const field=document.createElement('input');
  field.className='air-name-edit';
  field.type='text';field.autocomplete='off';field.spellcheck=false;
  field.maxLength=240;
  field.setAttribute('aria-label','Переименовать');
  field.value=value;
  field.dir='auto';
  const position=()=>{
    if(!anchor.isConnected||!anchor.getClientRects().length){finish(false);return;}
    const r=anchor.getBoundingClientRect();
    const f=getComputedStyle(anchor);
    const scale=anchor.offsetHeight?r.height/anchor.offsetHeight:1;
    const px=Math.min(19,Math.max(13,parseFloat(f.fontSize)*scale||14));
    const height=Math.round(px+13);
    const width=Math.min(innerWidth-16,Math.max(Math.min(r.width+14,540),Math.min(390,(field.value.length+4)*px*.61),124));
    field.style.cssText='font-size:'+px+'px;font-weight:'+f.fontWeight+';height:'+height+'px;width:'+width+
      'px;left:'+Math.max(8,Math.min(innerWidth-width-8,r.left-6))+'px;top:'+
      Math.max(5,Math.min(innerHeight-height-5,r.top+(r.height-height)/2))+'px';
  };
  function finish(save){
    if(signal.aborted)return;
    scope.abort();activeRename=null;
    const next=field.value.trim();
    preview(value);
    field.remove();
    if(save&&next&&next!==value)commit(next);
  }
  activeRename={anchor,field,finish};
  const guard=e=>{
    if(e.target!==field)return;
    e.stopImmediatePropagation();
    if(e.isComposing||e.keyCode===229||e.type!=='keydown')return;
    if(e.key==='Escape'||e.key==='Enter'){e.preventDefault();finish(e.key==='Enter');}
  };
  for(const name of ['keydown','keyup','keypress'])window.addEventListener(name,guard,{capture:true,signal});
  for(const name of ['pointerdown','mousedown','dblclick','click'])field.addEventListener(name,e=>e.stopPropagation(),{signal});
  field.addEventListener('blur',()=>finish(true),{signal});
  field.addEventListener('input',()=>{preview(field.value);position();},{signal});
  window.addEventListener('pointerdown',e=>{if(e.target!==field)finish(true);},{capture:true,signal});
  window.addEventListener('resize',position,{signal});
  window.addEventListener('scroll',position,{capture:true,signal});
  window.addEventListener('pagehide',()=>finish(true),{signal});
  document.body.append(field);
  position();
  field.focus({preventScroll:true});field.select();
}
