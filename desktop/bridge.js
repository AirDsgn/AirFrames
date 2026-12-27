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
  async function hardware(){
    const r=await call('hardware','local-hardware',null,AbortSignal.timeout(1500));
    if(!r.ok)throw Error('Профиль процессора недоступен');
    return r.json();
  }
  const edition='__AF_VARIANT__'==='intel155h'?'intel155h':'standard';
  Object.defineProperty(window,'airDesktop',{value:Object.freeze({encode,hardware,edition})});
  // --window-check runs inside the actual WebView2 engine. Never touch a
  // user's catalog or request file permissions in this smoke test.
  async function checkPhoto(){
    const module=name=>import(origin+'/src/metadata/'+name+'.js');
    const [{tagOutput},{readMetadata},{adjustClock,instant},{parseTrack,buildTrackIndex,matchTrack}]=
      await Promise.all(['exif','read','time','gpx'].map(module));
    const canvas=new OffscreenCanvas(24,18);
    canvas.getContext('2d').fillRect(0,0,24,18);
    const base=await canvas.convertToBlob({type:'image/jpeg'});
    const input={model:'AirFrames test',focal:18.3,clock:{wall:'2026-01-01T12:00:37',fraction:'125',offset:180}};
    const corrected=adjustClock(input.clock,{seconds:-37});
    const xml='<gpx version="1.1"><trk><trkseg><trkpt lat="10" lon="20"><time>2026-01-01T09:00:00Z</time></trkpt>'+
      '<trkpt lat="10" lon="20.0001"><time>2026-01-01T09:00:01Z</time></trkpt></trkseg></trk></gpx>';
    const track=await parseTrack(new File([xml],'test.gpx'),'test',new AbortController().signal);
    const gps=matchTrack(buildTrackIndex([track]),instant(corrected));
    const output=async hide=>{
      const metadata={gps:true,public:hide,time:'corrected'};
      const blob=await tagOutput(base,input,24,18,{metadata,capture:{gps,corrected}});
      return readMetadata(new File([blob],'test.jpg',{type:blob.type}));
    };
    const m=await output(false);
    if(m.model!==input.model||m.focal!==18.3||m.width!==24||m.orientation!==1||
       m.date!=='2026-01-01T12:00:00.125+03:00'||m.gps?.source!=='gpx-interpolated'||
       Math.abs(m.gps.longitude-20.0000125)>1e-7||(await output(true)).gps)
      throw Error('WebView2: JPEG metadata self-check failed');
  }
  const ready=setInterval(async()=>{
    let loaded=false;
    try{
      loaded=app==='AirFrames'?document.querySelector('#app')?.dataset.ready==='true'&&crossOriginIsolated:
        typeof booting!=='undefined'&&!booting&&libraryReady;
    }catch{}
    if(!loaded)return;
    clearInterval(ready);
    if(check&&(!isSecureContext||!indexedDB||!document.title.includes(app)||!window.airDesktop?.encode))return;
    if(check&&app==='AirFrames'){
      const hints=await hardware();
      if(!(hints.threads>0)||hints.physicalMiB!==undefined&&
         !(hints.physicalMiB>=hints.freeMiB&&hints.physicalMiB>0))return;
      await checkPhoto();
    }
    void call('ready','window-ready').catch(()=>{});
  },150);
})(__ORIGIN__,__KEY__,__APP__,__CHECK__);
