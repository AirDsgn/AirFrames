// Registered by WebView2 before the editor runs. The capability is kept
// in this closure. Nothing is written to the URL, browser storage or logs.
((origin,key,app,check)=>{
  'use strict';
  if(window!==window.top||location.origin!==origin||location.protocol!=='http:') return;
  const post=window.fetch.bind(window);
  const call=(op,id,body,signal)=>post(origin+'/__desktop/'+op,{
    method:'POST',headers:{'X-Air-Session':key,'X-Air-Job':id},mode:'same-origin',
    credentials:'omit',cache:'no-store',redirect:'error',body,signal
  });
  async function encode(job,source,lut,signal,progress){
    signal?.throwIfAborted();
    if(!(source instanceof Blob)||source.size>16*1024**3)throw Error('Размер файла превышает 16 ГиБ');
    const form=new FormData(),id=crypto.randomUUID();
    form.set('job',JSON.stringify(job));
    if(lut)form.set('lut',new Blob([lut]),'rgb.f32');
    form.set('source',source,'source.bin');
    let waiting=false,finished=false;
    const timer=progress&&setInterval(async()=>{
      if(waiting||finished||signal?.aborted)return;
      waiting=true;
      try{
        const r=await call('progress',id,null,signal);
        if(r.ok){
          const value=Number(await r.text());
          if(!finished&&Number.isFinite(value))progress(value);
        }
      }catch{}finally{waiting=false;}
    },400);
    try{
      const response=await call('encode',id,form,signal);
      if(!response.ok)throw Error(await response.text());
      const blob=await response.blob(),encoder=response.headers.get('X-Air-Encoder');
      if(!encoder||blob.type!=='video/mp4'||blob.size<128)throw Error('Ошибка проверки MP4');
      signal?.throwIfAborted();
      finished=true;
      progress?.(1);
      return {blob,encoder};
    }finally{finished=true;clearInterval(timer);}
  }
  Object.defineProperty(window,'airDesktop',{value:Object.freeze({encode})});
  const ready=setInterval(()=>{
    let loaded=false;
    try{
      loaded=app==='AirFrames'?document.querySelector('#app')?.dataset.ready==='true'&&crossOriginIsolated:
        typeof booting!=='undefined'&&!booting&&libraryReady;
    }catch{}
    if(!loaded)return;
    clearInterval(ready);
    if(check&&(!isSecureContext||!indexedDB||!document.title.includes(app)||!window.airDesktop?.encode))return;
    void call('ready','window-ready').catch(()=>{});
  },150);
})(__ORIGIN__,__KEY__,__APP__,__CHECK__);
