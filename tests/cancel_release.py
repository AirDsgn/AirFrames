"""Use WeakRef + CDP to test who still owns an interrupted Store archive."""
from session import *
import os,sys
chart=Path(sys.argv[1]).resolve()
with browser() as (p,errors):
    result={'environment':ready(p)}
    import_files(p,[chart/'precision.tif'])
    downloads=[]
    p.on('download',lambda d:downloads.append(d.suggested_filename))
    client=p.context.new_cdp_session(p)
    result['event']=p.evaluate("""async()=>{
        const {StoredArchive}=await import('/src/core/archive.js');
        const add=StoredArchive.prototype.add;
        let triggered=false;
        StoredArchive.prototype.add=function(name,blob,crc,index){
            const result=add.call(this,name,blob,crc,index);
            if(!triggered){
                triggered=true;
                window.parts=[new WeakRef(this),new WeakRef(blob)];
                window.archiveEvent={name,bytes:blob.size,crc,entries:this.entries.filter(Boolean).length};
                document.querySelector('[data-action=stop-export]').click();
            }
            return result;
        };
        const group=Array.from({length:8},(_,i)=>({...af.photos[0],name:'test '+(i+1)+'.tif'}));
        try {
            await af.exporter.start(group,{mode:'full',format:'tiff',quality:1,sharp:false});
        } finally {
            StoredArchive.prototype.add=add;
        }
        return {...archiveEvent,completed:af.exporter.completed,busy:af.exporter.busy,
            released:!af.exporter.controller&&!af.exporter.pool};
    }""")
    assert result['event']['bytes']>4*1024**2 and result['event']['entries']==1
    assert result['event']['released'] and not result['event']['busy'] and not downloads
    result['ownership']=[]
    for _ in range(3):
        p.evaluate("new Promise(resolve=>requestAnimationFrame(()=>resolve()))")
        client.send('HeapProfiler.collectGarbage')
        result['ownership'].append(p.evaluate("parts.map(r=>!!r.deref())"))
    result['downloads']=downloads
    clean(p,errors)
    result['errors']=errors
    print('Archive and partially generated Blob reachable after GC',result['ownership'],flush=True)
    write_measurement(os.getenv('AF_LABEL','cancel-release'),result)
    assert result['ownership'][-1]==[False,False] and not downloads
    print('PASS partially generated ZIP was actually released')

