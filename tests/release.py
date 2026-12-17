"""Repeated stream / worker lifecycle in one tab. Keep at most one temporary export on disk."""
from session import *
import statistics,sys
from meter import Meter

folder=Path(sys.argv[1]).resolve()
cycles=int(sys.argv[2]) if len(sys.argv)>2 else 32
assert cycles>=16 and cycles%2==0
with browser() as (p,errors):
    report={'environment':ready(p),'cycles':cycles,'outputs':[]}
    import_files(p,[folder/'precision.tif'])
    saved(p)
    p.evaluate("""async()=>{
        const {indexing,preview}=await import('/src/core/pool.js');
        const directory=await (await navigator.storage.getDirectory()).getDirectoryHandle('lifetimes',{create:true});
        // Keep weak references only. The export removes the card synchronously,
        // but the compositor can still retain it until the next frame is painted.
        const jobs=[];
        let observed=0;
        new MutationObserver(changes=>{
            for(const record of changes)for(const el of record.addedNodes){
                if(!el.matches?.('[data-job="export"]'))continue;
                const tree=document.createTreeWalker(el,NodeFilter.SHOW_ALL);
                const refs=[new WeakRef(el)];
                while(tree.nextNode())refs.push(new WeakRef(tree.currentNode));
                jobs.push(refs);
                observed++;
            }
        }).observe(document.querySelector('#jobs'),{childList:true});
        window.jobNodes=(settled=false)=>{
            const mounted=document.querySelectorAll('#jobs [data-job="export"]').length;
            const alive=jobs.flatMap(record=>record.map(ref=>ref.deref()?.nodeName).filter(Boolean));
            if(settled)jobs.length=0; // The test itself must not accumulate WeakRefs.
            return {observed,mounted,alive};
        };
        let i=0;
        window.exportCycle=async()=>{
            const f=af.photos[0],ev=++i%2?.36:-.7;
            const photo={...f,state:{...f.state,Exposure2012:ev}};
            const output=await af.exporter.start([photo],{mode:'full',format:'jpeg',quality:.88,sharp:false},true,directory);
            const job=output.results[0],handle=await directory.getFileHandle(job.name);
            const file=await handle.getFile();
            const hash=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
            await directory.removeEntry(job.name);
            const dirs=await directory.keys().next();
            return {ev,bytes:file.size,time:output.time,empty:dirs.done,workers:af.exporter.pool?.workers.length??0,
              busy:af.exporter.busy,preview:preview.workers.length,index:indexing.workers.length,
              sha256:Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')};
        };
    }""")
    meter=Meter(p)
    try:
        def capture(phase):
            meter.client.send('HeapProfiler.collectGarbage')
            before=meter.client.send('Memory.getDOMCounters')
            jobs=p.evaluate('jobNodes()')
            assert not jobs['mounted'] and jobs['observed']==len(report['outputs']),jobs
            p.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))")
            meter.client.send('HeapProfiler.collectGarbage')
            dom=meter.client.send('Memory.getDOMCounters')
            after=p.evaluate('jobNodes(true)')
            assert not after['alive'] and not after['mounted'],after
            return meter.heap(phase,dom=dom,immediateDOM=before,immediateJobs=jobs,settledJobs=after)
        capture('start')
        stamps={}
        for i in range(cycles):
            meter.phase='output '+str(i+1)
            item=p.evaluate('window.exportCycle()')
            assert not item['busy'] and item['workers']==0 and item['empty'] and item['bytes']>1024,item
            assert item['sha256']==stamps.setdefault(item['ev'],item['sha256'])
            report['outputs'].append(item)
            point=capture(meter.phase)
            if i%4==3:
                print(i+1,'exports, used KiB',round(point['usedSize']/1024,1),'nodes',point['Nodes'],'listeners',point['JSEventListeners'],flush=True)
        assert len(set(stamps.values()))==2
        meter.phase='idle'
        p.wait_for_function("async()=>!(await import('/src/core/pool.js')).indexing.workers.length",timeout=80000,polling=500)
        p.wait_for_selector('#toast',state='hidden',timeout=12000)
        capture('idle')
        clean(p,errors)
    finally:
        report['memory']=meter.finish()
    sample=report['memory']['samples']
    view=sample[1:-1]
    report['earlyMedian']=statistics.median(row['usedSize'] for row in view[4:10])
    report['lateMedian']=statistics.median(row['usedSize'] for row in view[-6:])
    report['change']=report['lateMedian']-report['earlyMedian']
    report['errors']=errors
    # Some scripts are lazily compiled. Compare warm runs, not startup.
    print('Heap interval median change, bytes',report['change'],'records',len(view),flush=True)
    write_measurement('release',report)
    assert max(v['Nodes'] for v in view[4:])-min(v['Nodes'] for v in view[4:])<20
    assert max(v['JSEventListeners'] for v in view[4:])-min(v['JSEventListeners'] for v in view[4:])<8
    assert report['change']<1024**2
    print('PASS repeated worker creation, stream close, two exposure hashes, collection and resource counts')
