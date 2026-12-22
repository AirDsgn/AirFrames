"""Measure indexing on an existing overview. Only incoming DNGs are files on disk."""
import argparse
from bridgeqa import editor, picker
from field_workflow import load,fixtures
from linked_scale import template
from pathlib import Path
from tempfile import TemporaryDirectory
import json


def case(p,root,total,count,sort):
    load(p,fixtures(root/'charts'))
    picker(p,[template(root,0)])
    stats=p.evaluate("""async ([total,n,sort])=>{
      const scope=af.board.window;
      const {photos,board}=af, frame=()=>new Promise(requestAnimationFrame);
      await af.saves.flush();
      const examples=photos.slice();
      if(examples.some(p=>!p.tile||!p.thumb))throw Error('tile missing');
      for(let i=0;i<total-n;i++){
        const p=i<6?photos[i]:{...examples[i%6],name:'Picture '+i+'.jpg',id:crypto.randomUUID(),order:i};
        p.x=i%200*403;p.y=Math.floor(i/200)*340;
        if(i>=6){af.photos.push(p);af.index.set(p.id,p);board.add(p)}
      }
      af.project.count=photos.length;
      af.survey.change({sort});
      board.fit(false);
      await frame();await frame();
      const card=await(await navigator.storage.getDirectory()).getDirectoryHandle('Profiling',{create:true});
      const sample=await cardFiles.files[0].arrayBuffer();
      for(let i=0;i<n;i++){
        const out=await(await card.getFileHandle('Loaded '+i+'.dng',{create:true})).createWritable();
        await out.write(sample);await out.close();
      }
      // Count complete draws separately from small rectangular updates.
      const metrics={total,n,sort,frames:0,count:0,paint:0,paintMs:0,headerMs:0,markers:[],rectangles:0};
      const repaint=scope.repaint;
      if(repaint)scope.repaint=function(...args){
        metrics.rectangles++;return repaint.apply(this,args);
      };
      const paint=scope.paint,header=af.headerState;
      scope.paint=function(...args){
        const t=performance.now();
        const r=paint.apply(this,args);
        metrics.count++;metrics.paint+=args[0].length;metrics.paintMs+=performance.now()-t;
        return r;
      };
      af.headerState=function(...args){
        const t=performance.now();
        const r=header.apply(this,args);
        metrics.headerMs+=performance.now()-t;
        return r;
      };
      let initial=performance.now(),observer=0,intervals=[],prev=initial,lastTick=initial;
      const observe=t=>{
        observer=requestAnimationFrame(observe);
        if(t<=prev)return;
        intervals.push(t-prev);prev=t;
        const job=Array.from(af.imports.values())[0];
        if(job?.done&&t>lastTick+2500){metrics.markers.push([job.done,Math.round(t-initial)]);lastTick=t}
      }
      observer=requestAnimationFrame(observe);
      await af.linked.pick(card);
      await frame();await frame();
      cancelAnimationFrame(observer);
      metrics.ms=performance.now()-initial;
      metrics.frames=intervals.length;
      metrics.p95=intervals.sort((a,b)=>a-b)[Math.floor(intervals.length*.95)];
      if(af.errorLog.length)throw Error(af.errorLog[0]);
      if(af.photos.filter(p=>p.sourceHandle&&p.tile?.length&&!p.pending).length!==n)throw Error('ingest incomplete');
      return metrics;
    }""",[total,count,sort])
    print(json.dumps(stats),flush=True)
    return stats


if __name__=='__main__':
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--total',type=int,default=50000,help='Number of cards including the incoming batch')
    ap.add_argument('--add',type=int,default=512,help='Number of small DNG files to index')
    ap.add_argument('--sort',choices=['import','time'],default='time')
    args=ap.parse_args()
    if not 512<=args.total<=50000 or not 1<=args.add<=args.total-6:
        ap.error('Select 512 to 50000 cards including at least six existing cards.')
    with TemporaryDirectory() as temp,editor(profile=temp+'/browser') as page:
        case(page,Path(temp),args.total,args.add,args.sort)
