import {WorkerPool,parallelism,photoInput} from '../core/pool.js';
import {refreshHardware,meterPlan,startStats,checkPressure} from '../core/acceleration.js';
import {autoKeys,autoLight,meterKey,validMeter} from '../engine/light.js';
import {notify,plural,duration,explain} from './common.js';

const label='Автокорректировка';
const elapsed=ms=>ms<1000?Math.round(ms)+' мс':duration(ms/1000);

// Keep a fixed selection while workers read missing measurements. All edits
// are committed together, so cancel and Undo work for the entire series.
export async function correctLight(app){
  if(app.autoJob||app.catalogOnly||app.inspector.cropDraft)return;
  if(app.exporter.busy)return notify('Дождитесь завершения экспорта.');
  app.commit();
  const start=performance.now(),project=app.project;
  const items=app.selected.map(photo=>({photo,state:photo.state,meta:photo.meta,key:meterKey(photo.state,photo.meta)}));
  if(!items.length)return notify('Выберите кадры для автокорректировки.');
  const pending=items.filter(({photo,key})=>!validMeter(photo.lightMeter,key));
  const cached=items.length-pending.length;
  const job={id:crypto.randomUUID(),title:label,total:items.length,done:cached,progress:cached/items.length,
    note:'Измерение яркости',cancelled:false};
  const errors=[];
  let measuredOnGPU=0;
  if(pending.length){
    // Claim the job synchronously, including during the native RAM probe.
    // A fully metered selection never starts a worker or probes hardware.
    let pool,stats;
    app.autoJob=job;
    app.imports.set(job.id,job);
    job.cancel=()=>{job.cancelled=true;pool?.close();};
    app.headerState();app.showJobs();
    let next=0;
    const measure=async()=>{
      while(!job.cancelled&&next<pending.length){
        await checkPressure(stats,pool);
        if(job.cancelled||next>=pending.length)break;
        const item=pending[next++];
        try{
          const input={...photoInput(item.photo),state:item.state,meta:item.meta,gpuIndex:stats.gpuIndexEnabled};
          const m=await pool.run('meter',input,{oninfo:info=>{
            if(info.phase!=='meter')return;
            if(info.gpuIndex)measuredOnGPU++;
            if(info.failed)stats.gpuIndexEnabled=false;
          }});
          if(job.cancelled)return;
          if(!validMeter(m,item.key))throw Error('Изменилась геометрия или калибровка кадра');
          item.reading=m;
        }catch(error){
          if(job.cancelled)return;
          errors.push(item.photo.name+' · '+explain(error));
        }
        job.progress=++job.done/job.total;
        app.showJobs();
      }
    };
    try{
      const profile=await refreshHardware(app);
      if(!job.cancelled){
        stats=startStats(meterPlan(profile,pending,Math.min(parallelism,2),app.imports.size>1));
        pool=new WorkerPool(stats.count,'Измерение света');
        await Promise.all(Array.from({length:pool.count},measure));
      }
    }finally{
      pool?.close();
      app.imports.delete(job.id);app.autoJob=null;
      app.headerState();app.showJobs();app.runThumbnails();
    }
    if(job.cancelled||app.project!==project)return notify('Автокорректировка отменена.');
  }
  const changes=[],readings=[];
  let skipped=0;
  for(const {photo:p,state,key,reading} of items){
    // Never overwrite a manual correction made while a slow original opened.
    const currentKey=meterKey(p.state,p.meta);
    if(app.byId(p.id)!==p||app.removing?.has(p.id)||app.inspector.cropDraft||
       (key!==currentKey&&!validMeter(reading,currentKey))||autoKeys.some(k=>p.state[k]!==state[k])){
      skipped++;continue;
    }
    if(reading){p.lightMeter=reading;readings.push(p);}
    if(!validMeter(p.lightMeter,currentKey)){skipped++;continue;}
    const patch=autoLight(p.lightMeter,p.state.Contrast2012);
    if(!patch){skipped++;continue;}
    if(autoKeys.some(k=>patch[k]!==p.state[k])){
      changes.push({id:p.id,before:{state:p.state},after:{state:{...p.state,...patch}}});
    }
  }
  if(readings.length)app.storePhotos(readings);
  if(changes.length)app.applyChanges(changes,label);
  const time=performance.now()-start;
  app.lastAutoLight={count:items.length,cached,changed:changes.length,skipped,time,measuredOnGPU};
  const result=changes.length?label+' · '+plural(changes.length)+' · '+elapsed(time):
    skipped===items.length?'Не удалось скорректировать выбранные кадры':'Свет уже настроен';
  const gpu=measuredOnGPU?' · замер на GPU ('+measuredOnGPU+')':'';
  notify(result+gpu+(skipped?' · пропущено '+skipped:'')+(errors.length?' · '+errors[0]:''),
    skipped?'info':'success',skipped?6400:3000);
  return app.lastAutoLight;
}
