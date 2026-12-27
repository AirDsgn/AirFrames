// Scheduling decisions use *available* system RAM. An integrated Arc shares
// this budget with WebView2. Its dedicated 128 MB field is not a VRAM limit.
export const isSoftware=name=>/swiftshader|llvmpipe|software|microsoft basic render|\bwarp\b/i.test(name||'');
export const isArc=name=>/intel.*\barc\b/i.test(name||'');
export const exclusive=()=>globalThis.airDesktop?.edition==='intel155h';
export const modes=['auto','webgpu','compatible'];

export function profileOf({renderer='',hardware={},mode,threads,ram,available,exclusiveEdition=false}){
  const software=isSoftware(renderer);
  const arc=isArc(renderer);
  const cores=Math.max(1,hardware.threads||threads||4);
  // Chromium can mask the adapter string or report only 8 GiB of memory.
  const ultra=!!hardware.ultra155h;
  const tuned=!software&&(ultra||arc&&cores>=12||exclusiveEdition&&arc);
  const physical=hardware.physicalMiB||0;
  // An omitted zero from the Windows bridge means actual pressure.
  const free=hardware.freeMiB??(physical?0:null);
  const choice=modes.includes(mode)?mode:'auto';
  const compute=!!available&&!software&&choice!=='compatible'&&(free===null||free>=3000);
  return {renderer,arc,software,ultra,tuned,cores,physical,free,ram,choice,compute,available,exclusiveEdition};
}
export async function refreshHardware(app){
  // The authenticated, local Desktop bridge only reports coarse numbers.
  const bridge=globalThis.airDesktop;
  const hardware=await bridge?.hardware?.().catch(()=>null);
  return app.deviceHints=profileOf({
    renderer:app.glRenderer||app.gpuStats?.renderer,hardware:hardware||{},
    mode:app.prefs?.dngEngine,threads:navigator.hardwareConcurrency,
    ram:navigator.deviceMemory||4,available:!!navigator.gpu,exclusiveEdition:exclusive()
  });
}

export function planBatch(profile,kind,total,standard,maxMP,compact,otherBusy=false){
  const {free,cores,tuned,physical,ram,choice,exclusiveEdition}=profile;
  // The uncached light meter uses the 640 px indexing pipeline. It
  // never retains full colour planes for a supported camera DNG.
  const importing=kind==='import'||kind==='meter';
  // A full 24 MP export has the packed CFA, two upload rings, an
  // RGBA16UI target, float mip levels and JPEG output live at once.
  const cost=importing?600:Math.ceil(380+Math.max(12,maxMP)*33);
  const ceiling=free===null?Infinity:Math.max(1,Math.floor((free-2048)/cost));
  const roomy=physical?physical>=12*1024:ram>=8;
  let count=standard;
  if(tuned&&roomy&&choice!=='compatible'&&compact&&cores>=10){
    if(importing)count=exclusiveEdition&&cores>=16&&free>=5300?5:4;
    else if(maxMP<=30)count=exclusiveEdition&&cores>=16&&free>=7300?4:3;
    else if(maxMP<=45)count=2;
  }
  if(!importing&&maxMP>50)count=Math.min(count,2);
  if(otherBusy)count=Math.min(count,importing?2:1);
  count=Math.max(1,Math.min(count,total,ceiling));
  return {count,cost,free,kind,compute:profile.compute&&!importing&&maxMP<=48,
    tune:exclusiveEdition&&tuned&&compact&&!importing&&total>=12&&count>=2&&choice==='auto',
    gpuIndexEnabled:importing&&tuned&&choice!=='compatible'&&(free===null||free>=2400),
    choice,limited:ceiling<standard||otherBusy};
}

// A linked DNG with a header-only preview needs a first light reading.
// Avoid treating a large or unknown camera file like a compact raw.
export function meterPlan(profile,items,standard,otherBusy=false){
  const compact=items.every(({meta:m})=>m?.format==='DNG'&&m.raw&&m.size>0&&m.size<=52*1024**2&&
    m.width>0&&m.height>0&&m.width*m.height<=36_000_000);
  const plan=planBatch(profile,'meter',items.length,standard,0,compact,otherBusy);
  if(!compact)plan.gpuIndexEnabled=false;
  return plan;
}

// Even under external memory pressure do not kill an accepted file or
// interrupt its journal. Retire idle slots before starting the next one.
export async function checkPressure(report,pool){
  if(!globalThis.airDesktop?.hardware||pool.count<2||
     performance.now()-report.checked<2600)return;
  report.checked=performance.now();
  const now=await globalThis.airDesktop.hardware().catch(()=>null);
  // Windows omits a zero-valued freeMiB, including at peak pressure.
  const free=now?.freeMiB??(now?.physicalMiB?0:null);
  if(!Number.isFinite(free)||free>1800)return;
  const target=free<1024?1:pool.count-1;
  if(pool.count>target){
    pool.limit(target);
    report.minimum=target;
    report.compute=false;report.gpuIndexEnabled=false;
    report.limited=true;
  }
}

export function startStats(plan){
  return {...plan,minimum:plan.count,checked:performance.now(),frames:0,gpu:0,cpu:0,mono:0,
    web:0,fastIndex:0,gpuIndex:0,linked:0,direct:0,start:performance.now(),read:0,raw:0,
    develop:0,store:0,encode:0,write:0,checks:0,peak:0,aborted:false};
}
export function addStats(stats,record){
  if(!record)return;
  stats.frames++;
  for(const key of ['read','raw','develop','store','encode','write'])stats[key]+=record[key]||0;
  stats.peak=Math.max(stats.peak,record.peak||0);
  if(record.renderer)stats.renderer=record.renderer;
  if(record.web)stats.web++;
  if(record.gpu){
    stats.gpu++;stats.adapter=record.gpu.adapter;
    if(record.gpu.verified)stats.checks++;
  }else if(record.mono)stats.mono++;
  else if(record.cpu)stats.cpu++;
  if(record.fastIndex)stats.fastIndex++;
  if(record.gpuIndex)stats.gpuIndex++;
  if(record.linked)stats.linked++;
  if(record.direct)stats.direct++;
  if(record.reason)stats.reason=record.reason;
}
export function finishStats(stats,seconds,aborted){
  return {...stats,seconds,aborted:!!aborted,fps:stats.frames/Math.max(.001,seconds)};
}

// Calibration is specific to a camera resolution and adapter. No filename,
// image, hardware identifier, location or other metadata is saved here.
export function calibrationKey(profile,meta){
  const a=Math.min(meta.width,meta.height),b=Math.max(meta.width,meta.height);
  return ['1.4',profile.renderer,a,b,meta.rawChannels||0,meta.rawLoader||''].join('|');
}
export function computeFor(plan,profile,meta,calibration){
  if(!plan.compute||meta?.format!=='DNG'||meta.rawChannels===1)return false;
  if(meta.width*meta.height>48_000_000)return false;
  const sample=calibration?.find?.(s=>s.key===calibrationKey(profile,meta));
  if(sample?.equal===false)return false;
  if(plan.choice==='webgpu')return true;
  return sample?sample.engine==='webgpu':profile.tuned;
}

// Long batches on the 155H provide real timing samples. Compare different
// photographs of the same geometry, never decode a user frame twice.
// Ignore adapter / shader warm-up, use the median of three measurements,
// and avoid oscillation when a laptop changes its power budget.
export function batchRouter(stats,profile,calibration){
  const trials=new Map();
  const median=a=>[...a].sort((x,y)=>x-y)[1];
  return {
    request(meta){
      if(!computeFor(stats,profile,meta,calibration))return false;
      const key=calibrationKey(profile,meta);
      if(stats.failedDevice)return false;
      if(!stats.tune||calibration?.some?.(s=>s.key===key))return true;
      if(!trials.has(key))trials.set(key,{sent:0,cpu:[],gpu:[]});
      const t=trials.get(key);
      if(t.choice!==undefined)return t.choice;
      // Spread the CPU references over separate groups of in-flight shots.
      const i=t.sent++;
      return !(i===1||i===1+stats.count||i===1+2*stats.count);
    },
    observe(meta,requested,timing){
      if(!timing)return;
      if(requested&&timing.reason){
        // Never pay a second driver timeout on the same batch.
        stats.failedDevice=true;
        return;
      }
      if(!stats.tune||timing.gpu?.verified||!(timing.cpu||timing.gpu))return;
      const t=trials.get(calibrationKey(profile,meta));
      if(!t||t.choice!==undefined)return;
      const elapsed=timing.prepare-(timing.read||0);
      if(!(elapsed>0))return;
      const samples=timing.gpu?t.gpu:t.cpu;
      if(samples.length<3)samples.push(elapsed);
      if(t.cpu.length===3&&t.gpu.length===3){
        t.choice=median(t.gpu)<=median(t.cpu)*1.10;
        if(!t.choice)stats.switched=true;
      }
    }
  };
}
