"""Inspect Chrome frame timing, worker startup and main-thread activity during real import."""
from session import *
from pathlib import Path
import sys,os
folder=Path(sys.argv[1])
n=int(sys.argv[2]) if len(sys.argv)>2 else 50
paths=sorted(folder.glob('*.jpg'))[:n]
assert len(paths)==n
with browser() as (p,errors):
    env=ready(p)
    p.evaluate("""()=>{
      const trace=window.trace={animations:[],tasks:[],frames:[],events:[],layout:[],marks:[],gaps:[],workerMessages:[]};
      document.getElementById('files').addEventListener('change',()=>{
        const start=trace.t0=performance.now();
        const observed=new Set();
        setInterval(async()=>{
          if(trace.duration)return;
          const {preview,indexing}=await import('/src/core/pool.js');
          for(const pool of [preview,indexing]) for(const {worker} of pool.workers){
            if(observed.has(worker))continue;
            observed.add(worker);
            trace.workerMessages.push({ms:performance.now()-start,worker:pool.label,stage:'created'});
            worker.addEventListener('message',({data})=>{
              const stage=data.info?.phase||Object.keys(data.value||{}).join(',');
              trace.workerMessages.push({ms:performance.now()-start,worker:pool.label,id:data.seq,stage});
            });
          }
        },40);
        for(const type of ['longtask','long-animation-frame','event','layout-shift']){
          if(!PerformanceObserver.supportedEntryTypes.includes(type))continue;
          new PerformanceObserver(list=>{
            for(const entry of list.getEntries()) {
              if(entry.startTime<start) continue;
              const record=entry.toJSON();
              record.startTime-=start;
              if(type==='longtask')trace.tasks.push(record);
              if(type==='long-animation-frame')trace.animations.push(record);
              if(type==='layout-shift')trace.layout.push({startTime:record.startTime,value:record.value});
              if(type==='event')trace.events.push(record);
            }
          }).observe({type});
        }
        let last=start,complete=-1,first=false;
        function measure(t){
          if(t>last)trace.frames.push(t-last);
          if(t-last>49)trace.gaps.push([last-start,t-last,performance.now()-t]);
          last=t;
          const pending=af.imports.size>0||af.photos.length===0;
          const ready=af.photos.filter(p=>!p.pending).length;
          if(ready!==complete){
            complete=ready;
            trace.marks.push({ms:t-start,ready});
          }
          if(af.photos.length&&af.photos.every(p=>p.thumb))trace.all??=t-start;
          trace.maxDrafts=Math.max(trace.maxDrafts||0,af.photos.filter(p=>p.pending&&p.thumb).length);
          if(!first&&document.querySelector('.photo-card img')?.naturalWidth) {
            first=true;trace.first=t-start;
          }
          if(pending)requestAnimationFrame(measure);
          else trace.duration=t-start;
        }
        requestAnimationFrame(measure);
      },{once:true,capture:true})
    }""")
    elapsed=import_files(p,paths,timeout=1200000)
    p.wait_for_function("()=>!!trace.duration")
    report=p.evaluate("""()=>{
      const {frames,...record}=trace;
      frames.sort((a,b)=>a-b);
      record.frames={n:frames.length,fps:frames.length*1000/trace.duration,median:frames[frames.length>>1],
        p95:frames[Math.floor(frames.length*.95)],p99:frames[Math.floor(frames.length*.99)],
        over50:frames.filter(t=>t>50).length,max:frames.at(-1)};
      return record;
    }""")
    report.update(environment=env,errors=errors)
    print('FPS',report['frames'],'first image',report.get('first'),flush=True)
    print('Long tasks',[(round(t['startTime']),t['duration']) for t in report['tasks'][:40]],flush=True)
    print('Long animation frames',len(report['animations']),flush=True)
    for a in sorted(report['animations'],key=lambda v:-v['duration'])[:12]:
        print(round(a['startTime']),round(a['duration']),[(k.get('sourceFunctionName',''),k.get('invoker',''),round(k['duration'])) for k in a.get('scripts',[])][:5])
    clean(p,errors)
    write_measurement(os.getenv('AF_LABEL','profile'),report)
