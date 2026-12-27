import {encodeSequence} from '../engine/sequence.js';
import {refreshHardware,planBatch,startStats,addStats,finishStats,checkPressure,batchRouter} from '../core/acceleration.js';
import {$,$$,button,icon,modal,popup,closeDialog,closePopup,notify,plural,duration,run} from './common.js';
import {WorkerPool,batchParallelism,photoInput} from '../core/pool.js';
import {lightOnly} from '../core/settings.js';
import {StoredArchive,crc32} from '../core/archive.js';
import {titleStem,photoStem,nameKey,uniqueNames} from '../core/names.js';

import {writeNew} from '../core/output.js';
import {completeExportInput} from '../core/package.js';
import {snapshot,atExport,manifest,metadataChunks,jsonBlob} from '../metadata/records.js';
import {policyFor} from '../metadata/exif.js';
import {bindMetadata,metadataOptions,rememberMetadata} from './metadata-options.js';
import {reconstructionDialog,exportReconstruction} from './reconstruction.js';

export function download(name,blob) {
  const url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=name;document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),15000);
}

export class Exporter {
  constructor(app){
    this.app=app;
    this.busy=false;
    this.pool=null;
  }
  optionsForm(quick) {
    const web=this.app.prefs.web;
    const formats=quick?[['jpeg','JPEG · 88%'],['webp','WebP · 88%']]:[['jpeg','JPEG'],['png','PNG'],['tiff','TIFF · 16 бит на канал']];
    if(!quick&&(window.airDesktop||window.VideoEncoder&&window.VideoFrame))formats.push(['mp4','Серия в MP4 · H.264']);
    const choices=formats.map(([id,label])=>'<option value="'+id+'" '+(id===(quick?web.format:this.app.prefs.format)?'selected':'')+'>'+label+'</option>').join('');
    return '<div class="export-options">'+(quick?
      '<fieldset class="mode-choice"><legend>Размер кадра</legend>'+
      [['long','По длинной стороне','1920 px · сохранить пропорции'],['exact','Точный размер','1920 × 1080 или 1080 × 1920 · умный кроп']].map(([id,label,note])=>
        '<label><input type="radio" name="web-size" value="'+id+'" '+(web.mode===id?'checked':'')+'><span>'+label+'<small>'+note+'</small></span></label>').join('')+'</fieldset>':
      '<div class="original-size">'+icon('scan',18)+'<span>Исходное разрешение<small>С учётом кадрирования и поворота</small></span></div>')+
      '<label class="format-row">Формат<select id="outFormat">'+choices+'</select></label>'+
      (quick?'<label class="checkline"><input id="outSharp" type="checkbox" '+(web.sharp?'checked':'')+'>Экранная резкость</label>':
      '<label class="format-row" id="outQualityLine">Качество, %<input id="outQuality" type="number" min="1" max="100" step="1" value="'+this.app.prefs.quality+'"></label>')+
      (quick?'':'<label class="format-row" id="outSpeedLine" hidden>Кадров в секунду<select id="outSpeed">'+
        [1,5,12,24,25,30,50,60].map(n=>'<option '+(n===30?'selected':'')+'>'+n+'</option>').join('')+
        '</select></label>')+'</div>';
  }
  footer(photos){
    return (photos.length===1?button('single','download','Скачать','secondary'):'')+
      (window.showDirectoryPicker?button('zip','file-archive','Скачать ZIP','secondary')+button('folder','folder-open','В папку','primary'):
      button('zip','file-archive','Скачать ZIP · '+plural(photos.length),'primary'));
  }
  show(quick=true,anchor=null) {
    if(this.busy) {this.app.showJobs();return;}
    if(this.app.catalogOnly)return reconstructionDialog(this);
    const photos=this.app.exportable();
    if(!photos.length) return notify('Сначала добавьте фотографии');
    const count=plural(photos.length);
    const slot=quick?'web':'full';
    const body=this.optionsForm(quick)+metadataOptions(this.app,slot);
    const footer=this.footer(photos);
    const setup=host=>{
      const metadata=bindMetadata(host,p=>{
        const single=$('[data-action="single"]',host);
        if(single){
          const label=p.json?'Фото + JSON в ZIP':'Скачать';
          $('span',single).textContent=label;single.setAttribute('aria-label',label);
          $('[data-action="zip"]',host).hidden=p.json;
        }
      });
      if(!quick) {
        const format=$('#outFormat',host);
        const speed=$('#outSpeed',host),size=$('.original-size span',host);
        const zip=$('[data-action="zip"]',host),text=$('span',zip);
        const source=size.innerHTML,original=text.textContent;
        const single=$('[data-action="single"]',host);
        const update=()=>{
          const movie=format.value==='mp4';
          $('#outQualityLine',host).hidden=format.value!=='jpeg';
          $('#outSpeedLine',host).hidden=!movie;
          size.innerHTML=movie?'1920 × 1080 · '+(photos.length/Number(speed.value)).toLocaleString('ru-RU',{maximumFractionDigits:2})+
            ' с<small>Один кадр на фото в порядке каталога. Без звука, с полями по краям при необходимости.</small>':source;
          if(single)single.hidden=movie;
          $('#metaOptions',host).hidden=movie;
          if(single)zip.hidden=!movie&&metadata().json;
          text.textContent=movie?'Скачать MP4':original;
          zip.setAttribute('aria-label',text.textContent);
        };
        speed.onchange=update;
        format.onchange=update;update();
        $('[data-action="switch-quick"]',host).onclick=()=>{closeDialog();this.show(true,$('#quickExport'));};
        $('[data-action="reconstruction"]',host).onclick=()=>reconstructionDialog(this);
      }
      for(const btn of $$('[data-action="zip"],[data-action="folder"],[data-action="single"]',host)) btn.onclick=()=>{
        const settings={
          mode:quick?$('input[name="web-size"]:checked',host).value:'full',
          format:$('#outFormat',host).value,quality:quick ? .88 : Math.max(.01,Math.min(1,+$('#outQuality',host).value/100)),
          sharp:quick&&$('#outSharp',host).checked
        };
        if(settings.format==='mp4')settings.fps=Number($('#outSpeed',host).value);
        else if(quick) this.app.prefs.web={...settings};
        else {this.app.prefs.format=settings.format;this.app.prefs.quality=Math.round(settings.quality*100);}
        if(settings.format!=='mp4'){
          settings.metadata=metadata();
          rememberMetadata(this.app,slot,settings.metadata);
        }
        this.app.persistPrefs();
        const folder=btn.dataset.action==='folder';
        if(btn.dataset.action==='single')settings.single=true;
        closePopup();closeDialog();
        run(()=>this.start(photos,settings,folder));
      };
    };
    if(quick) {
      popup(anchor||$('#quickExport'),'<div class="quick-head">'+icon('zap',19)+'<h3>Быстрый экспорт для веба</h3></div>'+
        '<div class="export-count">'+count+' · sRGB</div>'+body+'<footer>'+footer+'</footer>','quick-pop',setup);
    } else {
      const host=modal({title:'Экспорт · '+count,glyph:'download',body:
        '<div class="export-presets">'+button('switch-quick','zap','Быстрый экспорт для веба','primary switch-quick')+
        button('reconstruction','box','Для 3D-реконструкции','secondary')+'</div>'+
        '<h3 class="small-title">Полный экспорт</h3>'+body,footer,size:'full-export'});
      setup(host);
    }
  }
  cancel(){this.cancelled=true;this.controller?.abort();this.pool?.close();}
  async start(photos,settings,useFolder=false,handle=null) {
    if(this.busy||this.choosing) throw new Error('Экспорт уже выполняется');
    if(settings.reconstruction)return exportReconstruction(this,photos,settings,useFolder,handle,download);
    const context=snapshot(this.app),policy=policyFor(settings.metadata);
    // An edit replaces state, metadata and associations. Retain these immutable
    // references, without duplicating every curve or file handle in the catalog.
    const items=photos.map(p=>({...photoInput(p),sessionId:p.sessionId,association:p.association}));
    if(!items.length)throw new Error('Выберите фотографии для экспорта');
    const title=items.length===1?photoStem(items[0]):this.app.project.name;
    this.choosing=true;
    let folder=handle,profile;
    const existing=new Set();
    try {
      if(useFolder&&!folder) {
        try {folder=await window.showDirectoryPicker({mode:'readwrite',id:'AirFramesExport'});}
        catch(e) {
          if(e.name==='AbortError') return;
          notify(e.name==='NotAllowedError'?'Браузер запретил запись в папку. Будет загружен ZIP.':'Запись в папку недоступна. Будет загружен ZIP.');
        }
      }
      if(folder)for await(const name of folder.keys())existing.add(nameKey(name));
      profile=await refreshHardware(this.app);
    } finally {this.choosing=false;}
    const movie=settings.format==='mp4';
    const frames=movie?new Array(items.length):null;
    const names=uniqueNames(items,settings.format,existing);
    this.busy=true;this.cancelled=false;this.completed=0;this.total=items.length;
    this.controller=new AbortController();
    const {signal}=this.controller;
    // This scope owns the input descriptors and any partial ZIP. Keeping
    // its progress callback on the exporter would pin them after cancel.
    const parts=new Map();
    const web=['exact','long'].includes(settings.mode)&&['jpeg','webp'].includes(settings.format);
    const compact=p=>web&&p.meta?.format==='DNG'&&p.meta.raw&&!p.meta.previewOnly&&lightOnly(p.state,p.meta);
    const normal=batchParallelism(items,p=>compact(p)&&p.meta.width*p.meta.height<=
      (p.meta.rawChannels===1||navigator.deviceMemory>=12?28:18)*1e6);
    const mp=items.reduce((m,p)=>Math.max(m,(p.meta?.width||0)*(p.meta?.height||0)/1e6),0);
    const plan=planBatch(profile,'export',items.length,normal,mp,items.every(compact),this.app.imports.size>0);
    const {count}=plan,stats=startStats(plan);
    this.app.liveExport=stats;
    const router=batchRouter(stats,profile,this.app.prefs.dngCalibration);
    this.pool=new WorkerPool(count,'Экспорт');
    this.app.headerState();
    const start=performance.now();
    const archive=folder||movie||settings.single&&items.length===1&&!policy.json?null:new StoredArchive();
    const results=[];
    const update=()=>{
      const elapsed=(performance.now()-start)/1000;
      const count=this.completed+[...parts.values()].reduce((a,b)=>a+b,0);
      const fps=this.completed/Math.max(.001,elapsed);
      this.job={title:'Экспорт',done:this.completed,total:this.total,progress:(movie ? .85 : policy.json ? .94 : 1)*count/this.total,
        note:fps>0?fps.toFixed(2).replace('.',',')+' фото/с · осталось '+duration((this.total-count)/fps):'Проявка кадров'};
      this.app.showJobs();
    };
    update();
    let next=0;
    const process=async()=>{
      while(!this.cancelled&&next<items.length) {
        await checkPressure(stats,this.pool);
        if(this.cancelled||next>=items.length)break;
        const i=next++,input=items[i];
        if(!movie&&(policy.exif||policy.json))await completeExportInput(input,this.pool,signal);
        signal.throwIfAborted();
        const rendering=movie?{mode:'long',format:'jpeg',quality:.98,sharp:false,metadata:{exif:false}}:
          {...settings,metadata:policy,capture:atExport(input,context,policy)};
        const compute=!movie&&router.request(input.meta);
        const render=sink=>this.pool.run('export',{...input,compute,options:{...rendering,sink,archive:!!archive}},
          {transfer:sink?[sink]:[],oninfo:info=>{
            if(info.phase==='tiles') {parts.set(i,.94*info.fraction);update();}
          }});
        let res,write=0;
        if(folder&&settings.format==='tiff'){
          const stored=await writeNew(folder,names[i],existing,signal,async out=>{
            const {readable,writable}=new TransformStream();
            const pipe=readable.pipeTo(out,{signal});
            try {
              const [result]=await Promise.all([render(writable),pipe]);
              return result;
            } catch(error) {
              this.controller.abort(error);
              await pipe.catch(()=>{});
              throw error;
            }
          });
          res=stored.result;names[i]=stored.name;
        }else{
          res=await render();
          signal.throwIfAborted();
          const saving=performance.now();
          if(movie)frames[i]=res.blob;
          else if(folder){
            const stored=await writeNew(folder,names[i],existing,signal,out=>res.blob.stream().pipeTo(out,{signal}));
            names[i]=stored.name;
          } else if(archive)archive.add(names[i],res.blob,res.crc,i);
          else download(names[i],res.blob);
          write=performance.now()-saving;
        }
        router.observe(input.meta,compute,res.timing);
        if(res.decoded)input.meta=res.decoded;
        addStats(stats,{...res.timing,write});
        results[i]={name:names[i],width:res.w,height:res.h,size:res.size,crop:res.crop,focus:res.focus,
          renderPath:res.renderPath||'tiles',timing:res.timing,gpuPeak:res.stats.peak,strips:res.strips,maxStripBytes:res.maxStripBytes,provider:res.provider};
        this.completed++;parts.delete(i);update();
      }
    };
    const jobs=Array.from({length:Math.min(items.length,this.pool.count)},process);
    try {
      await Promise.all(jobs);
      if(this.cancelled) return;
      let video;
      if(movie){
        const status=p=>{
          this.job={title:'Серия в MP4',done:this.completed,total:this.total,progress:.85+.15*p,note:'Кодирование H.264 · '+settings.fps+' кадр/с'};
          this.app.showJobs();
        };
        status(0);
        const output=await encodeSequence(frames,settings.fps,signal,status);
        frames.length=0;
        signal.throwIfAborted();
        const file=titleStem(title)+'.mp4';
        let name=file;
        if(folder)({name}=await writeNew(folder,file,existing,signal,out=>output.blob.stream().pipeTo(out,{signal})));
        else download(file,output.blob);
        video={name,encoder:output.encoder,size:output.blob.size,fps:settings.fps};
      }
      if(policy.json&&!movie){
        const ctx=manifest(items,context,settings);
        const data=await jsonBlob(metadataChunks(ctx,items,results,signal,part=>{
          this.job.note='Запись метаданных';this.job.progress=.94+.06*part;this.app.showJobs();
        }));
        signal.throwIfAborted();
        if(folder)await writeNew(folder,'metadata.json',existing,signal,out=>data.stream().pipeTo(out,{signal}));
        else archive.add('metadata.json',data,await crc32(data));
      }
      signal.throwIfAborted();
      if(archive) download(titleStem(title)+(items.length===1||settings.mode==='full'?'':' — Web')+'.zip',await archive.finalize());
      const time=(performance.now()-start)/1000;
      this.last={time,fps:this.total/time,results,settings,video};
      this.app.exportReport=finishStats(stats,time,false);
      if(movie)notify('MP4 готов · '+video.encoder+' · '+duration(time),'success',6500);
      else notify('Экспортировано '+plural(this.completed)+' за '+duration(time)+' · '+this.last.fps.toFixed(2)+' фото/с','success',6500);
      return this.last;
    } catch(err) {
      this.controller.abort(err);
      this.pool.close();
      await Promise.allSettled(jobs);
      if(!this.cancelled) throw err;
    } finally {
      if(this.last?.results!==results)this.app.exportReport=finishStats(stats,(performance.now()-start)/1000,true);
      if(this.app.liveExport===stats)this.app.liveExport=null;
      if(this.cancelled) notify('Экспорт остановлен'+(folder?' · записано '+plural(this.completed):''));
      this.cancelled=true;
      this.pool.close();this.pool=null;this.controller=null;this.busy=false;this.job=null;
      this.app.showJobs();this.app.headerState();this.app.runThumbnails();
    }
  }
}
