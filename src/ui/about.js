import {exclusive} from '../core/acceleration.js';
// An anchored, non-modal disclosure. A click pins it, hover alone never
// moves focus. The same code also runs offline without a server or a bridge.
export function installProductInfo(tools,logo) {
  const box=document.createElement('span');
  box.className='air-about';
  box.innerHTML=`<button type="button" class="iconbtn" id="productAbout"
    aria-label="О продукте" aria-expanded="false" aria-controls="productAboutCard" aria-haspopup="dialog">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.25"/><path d="M10.7 11h1.5v5.2m-1.6 0h3.2"/>
      <circle cx="12" cy="7.6" r="1.15" fill="currentColor" stroke="none"/>
    </svg>
  </button>
  <section id="productAboutCard" role="dialog" aria-label="О продукте" aria-modal="false"
    aria-hidden="true" inert>
    <div class="air-identity">
      <span class="air-logo" aria-hidden="true"></span>
      <span><span class="air-caption">О продукте</span>
      <strong>AirFrames</strong></span>
      <span class="air-version">1.4.0</span>
    </div>
    ${exclusive()?'<p>Intel Core Ultra 7 155H · Exclusive Edition</p>':''}
    <p>Отбор фото, проявка RAW и экспорт серий на одном полотне.</p>
    <div class="air-credit">
      <span>Автор · <b>Айрат</b></span>
      <a href="https://uiairat.ru" target="_blank" rel="noopener noreferrer"
        aria-label="Айрат — открыть uiairat.ru в браузере">uiairat.ru
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"
          stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
          <path d="M4 12l8-8M4.6 4H12v7.4"/>
        </svg>
      </a>
    </div>
    <div class="air-powered">Создано с помощью <b>Astra 6.2–6.3</b></div>
  </section>`;
  tools.append(box);
  if(logo) {
    const mark=logo.cloneNode(true);
    mark.removeAttribute('id');
    box.querySelector('.air-logo').append(mark);
  }
  const button=box.querySelector('button'),card=box.querySelector('section');
  const app=document.getElementById('app');
  let pinned=false,opened=false,timer,watch;
  const cancel=()=>clearTimeout(timer);
  function close(restore=false) {
    cancel();
    opened=pinned=false;
    box.classList.remove('is-open','is-pinned');
    button.setAttribute('aria-expanded','false');
    card.setAttribute('aria-hidden','true');
    card.inert=true;
    watch?.abort();
    watch=null;
    if(restore&&button.isConnected)button.focus({preventScroll:true});
  }
  function position() {
    if(!button.isConnected||!button.getClientRects().length){close();return;}
    const r=button.getBoundingClientRect();
    const top=Math.max(6,Math.min(r.bottom+10,innerHeight-100));
    card.style.top=top+'px';
    card.style.maxHeight=Math.max(76,innerHeight-top-10)+'px';
    card.style.right=Math.max(10,Math.min(innerWidth-r.right,innerWidth-card.offsetWidth-10))+'px';
  }
  function delayedClose() {
    cancel();
    if(!pinned)timer=setTimeout(()=>{if(!pinned)close();},250);
  }
  function show(pin=false) {
    cancel();
    if(pin){pinned=true;box.classList.add('is-pinned');}
    if(opened)return;
    opened=true;
    card.inert=false;
    card.setAttribute('aria-hidden','false');
    button.setAttribute('aria-expanded','true');
    watch=new AbortController();
    const {signal}=watch;
    position();
    if(!opened)return;
    box.classList.add('is-open');
    const outside=e=>{if(!box.contains(e.target))close();};
    document.addEventListener('pointerdown',outside,{capture:true,signal});
    document.addEventListener('click',outside,{capture:true,signal});
    document.addEventListener('focusin',outside,{capture:true,signal});
    window.addEventListener('keydown',e=>{
      if(e.key==='Escape'){
        e.preventDefault();e.stopImmediatePropagation();
        close(box.contains(document.activeElement));
      }
    },{capture:true,signal});
    window.addEventListener('resize',position,{signal});
    const observer=new MutationObserver(()=>{
      if(!box.isConnected||!box.getClientRects().length)close();
    });
    observer.observe(app,{attributes:true,attributeFilter:['class','data-page']});
    if(tools.parentElement)observer.observe(tools.parentElement,{childList:true});
    signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  }
  for(const node of [button,card]){
    node.addEventListener('pointerenter',e=>{if(e.pointerType!=='touch')show();});
    node.addEventListener('pointerleave',e=>{if(e.pointerType!=='touch')delayedClose();});
  }
  button.addEventListener('click',e=>{
    e.stopPropagation();
    if(pinned)close();
    else show(true);
  });
  button.addEventListener('keydown',e=>{
    if(e.key==='ArrowDown'){
      e.preventDefault();show(true);card.querySelector('a').focus();
    }
  });
  card.addEventListener('focusin',()=>show(true));
  card.addEventListener('click',e=>e.stopPropagation());
}
