"""Exercise the real descriptor store and virtual UI, without copying thousands of camera originals."""
import argparse
from pathlib import Path
import json
import time
from tempfile import TemporaryDirectory
from bridgeqa import editor
from field_workflow import load,fixtures,attach,ready

def exercise(p,root,out,count,operations=False):
    load(p,root)
    p.evaluate("""async()=>{await af.saves.flush();await af.goHome()}""")
    print('Storage at start',p.evaluate('navigator.storage.estimate()'),flush=True)
    report=p.evaluate("""async count=>{
      const project=af.projects[0];
      const examples=(await af.db.list(project.id)).sort((a,b)=>a.order-b.order);
      const start=performance.now();
      for(let i=examples.length;i<count;){
        const batch=[];
        while(i<count&&batch.length<160){
          const sample=examples[i%examples.length];
          batch.push({...sample,id:crypto.randomUUID(),name:'Test '+i+'.jpg',order:i,
            x:(i%100)*403,y:Math.floor(i/100)*340});
          i++;
        }
        try{await af.db.write({photos:batch})}
        catch(e){throw Error(e.name+' at '+i+' descriptors. '+JSON.stringify(await navigator.storage.estimate()))}
      }
      const original=examples[0];
      original.x=0;original.y=0;
      await af.db.write({photos:[original],projects:[{...project,count}]});
      const saved=performance.now();
      await af.openProject({...project,count});
      return {count,storeMs:saved-start,firstOpenMs:performance.now()-saved,storage:await navigator.storage.estimate()};
    }""",count)
    ready(p,'!!af.board.window.painted||!!af.board.nodes.size',60)
    pid=p.evaluate('af.project.id')
    p.evaluate("()=>af.saves.flush()")
    start=time.monotonic()
    p.reload(wait_until='domcontentloaded')
    attach(p)
    ready(p,"!!af.project&&af.photos.length==="+str(count),90)
    assert p.evaluate('af.project.id')==pid
    p.evaluate("af.board.fit(false)")
    ready(p,"af.board.window.painted>="+str(count),60)
    report['reloadMs']=round(1000*(time.monotonic()-start))
    p.wait_for_timeout(180)
    p.screenshot(path=out/'catalog.png')
    report['initial']=p.evaluate("""()=>({nodes:document.querySelectorAll('*').length,
        cards:af.board.nodes.size,list:af.rail.rows.size,drawn:af.board.window.painted,scale:af.project.view.z})""")
    assert report['initial']['cards']<=180 and 0<report['initial']['list']<80
    # Pan the overview and inspect the resulting frame intervals.
    report['pan']=p.evaluate("""async()=>{
      const v=af.project.view,start=v.x,ts=[];
      for(let i=0;i<45;i++){
        await new Promise(r=>requestAnimationFrame(t=>{ts.push(t);r()}));
        v.x=start+Math.sin(2*i/45*Math.PI)*45;af.board.draw();
      }
      v.x=start;af.board.draw();
      return {frames:ts.length-1,fps:Math.round(1000*(ts.length-1)/(ts.at(-1)-ts[0]))};
    }""")
    p.evaluate('document.querySelector("#catList").scrollTop=1e8')
    ready(p,"af.rail.rows.has(af.photos.at(-1).id)")
    p.evaluate("af.select([af.photos[0].id],af.photos[0].id);af.board.fit()")
    ready(p,"af.board.visible.has(af.activeId)&&!!af.board.nodes.get(af.activeId).querySelector('img')")
    assert p.evaluate("af.board.nodes.size")<=180
    p.screenshot(path=out/'zoom.png')
    p.evaluate("af.openDetail()")
    ready(p,"af.page==='detail'&&document.querySelectorAll('#filmstrip button').length>0")
    report['film']=p.evaluate("document.querySelectorAll('#filmstrip button').length")
    assert report['film']<100
    p.evaluate("document.querySelector('#filmstrip').scrollLeft=1e8")
    ready(p,"!!document.querySelector('#filmstrip [data-id=\\\"'+af.photos.at(-1).id+'\\\"]')")
    p.evaluate("af.exitDetail();af.select([])")
    report['sortUI_ms']=p.evaluate("""()=>{const t=performance.now();af.survey.change({sort:'time'});return performance.now()-t}""")
    ready(p,'!af.imports.size')
    cdp=p.context.new_cdp_session(p)
    cdp.send('HeapProfiler.collectGarbage')
    report['heapMiB']=round(cdp.send('Runtime.getHeapUsage')['usedSize']/1048576,1)
    report['dom']=cdp.send('Memory.getDOMCounters')
    if operations:
        print('Opened',report,flush=True)
        # These synthetic rows deliberately have no corresponding original
        # files on disk. A successful package must never open/decode them.
        report['package']=p.evaluate("""async()=>{
            const root=await navigator.storage.getDirectory(),start=performance.now();
            const result=await af.exporter.start(af.survey.ordered(),{
                reconstruction:true,title:'Descriptors',jsonOnly:true,mode:'full',format:'jpeg',
                original:true,separate:true,neutral:true,destination:'folder',metadata:{gps:false}
            },true,root);
            const elapsedMs=performance.now()-start;
            const packageRoot=await root.getDirectoryHandle(result.folder);
            const file=await (await packageRoot.getFileHandle('metadata.json')).getFile();
            const entries=new Set(result.results.map(x=>x.path));
            const names=[];
            for await(const name of packageRoot.keys())names.push(name);
            return {names:names.sort(),bytes:file.size,elapsedMs,unique:entries.size};
        }""")
        assert report['package']['names']==['cameras.json','groups.json','metadata.json']
        assert report['package']['unique']==count and report['package']['bytes']>count*1000
        print('JSON export',report['package'],flush=True)
        report['batch']=p.evaluate("""async()=>{
            const start=performance.now(),all=af.photos;
            const put=IDBObjectStore.prototype.put;
            let thumbnailWrites=0;
            IDBObjectStore.prototype.put=function(...args){
                if(this.name==='photos')thumbnailWrites++;
                return put.apply(this,args);
            };
            af.mark('rating',4,all);
            const queued=performance.now();
            await af.saves.flush();
            const committed=performance.now();
            for(const x of [all[0],all[Math.floor(all.length/2)],all.at(-1)]){
                if((await af.db.get('photos',x.id)).rating!==4)throw Error('Missing rating');
            }
            af.historyStep();await af.saves.flush();
            if(all.some(p=>p.rating!==0))throw Error('Undo lost an item');
            IDBObjectStore.prototype.put=put;
            const end=performance.now();
            const rows=await af.db.list(af.project.id);
            if(rows.length!==all.length||rows.some(p=>!p.thumb?.size||p.rating!==0))throw Error('Reopen after undo');
            return {prepareMs:queued-start,commitMs:committed-queued,undoMs:end-committed,thumbnailWrites};
        }""")
        assert report['batch']['thumbnailWrites']==0, report['batch']
        cdp.send('HeapProfiler.collectGarbage')
        report['heapAfterBatchMiB']=round(cdp.send('Runtime.getHeapUsage')['usedSize']/1048576,1)
    assert not p.evaluate('af.errorLog')
    (out/'scale.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps(report,indent=2))

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('output',type=Path)
    parser.add_argument('--count',type=int,default=10000)
    parser.add_argument('--operations',action='store_true',help='Also stream a JSON-only folder, apply and undo a batch rating')
    args=parser.parse_args()
    args.output.mkdir(parents=True,exist_ok=True)
    with TemporaryDirectory(prefix='airframes-scale-') as profile, editor(profile=profile) as p:
        p.on('pageerror',lambda e:print('Page error',str(e)[:260],flush=True))
        try:exercise(p,fixtures(args.output/'fixtures'),args.output,args.count,args.operations)
        except Exception:
            p.screenshot(path=args.output/'failure.png')
            raise
