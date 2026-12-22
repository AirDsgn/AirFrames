"""Exercise failures against real OPFS, IndexedDB, WebGL and a decoder worker."""
import sys,os
from session import *

source=Path(sys.argv[1]).resolve()
result={}
with browser() as (p,errors):
    result['environment']=ready(p)
    p.evaluate("async()=>await af.createProject('Восстановление')")
    saved(p)
    def inventory():
        return p.evaluate("""async()=>{
            await af.saves.flush();
            const dir=async d=>{const files=[];for await(const key of d.keys())files.push(key);return files.sort()};
            return {photos:(await af.db.list(af.project.id)).map(z=>z.id).sort(),originals:await dir(af.db.originals),
                proxies:await dir(af.db.proxies),models:await dir(af.db.models),
                onBoard:af.photos.map(z=>z.id).sort(),count:af.project.count};
        }""")
    def failure():
        p.wait_for_function("()=>!af.imports.size&&af.errorLog.length")
        messages=p.evaluate("af.errorLog.splice(0)")
        print('Expected',messages,flush=True)
        action(p,'close-dialog','#dialog')
        return messages
    empty=inventory()
    # A JPEG renamed to ARW must not be accepted by any 8-bit decoder.
    p.locator('#files').set_input_files([dict(name='cover.ARW',mimeType='image/jpeg',buffer=(source/'gradient.jpg').read_bytes()),
            dict(name='cut.NEF',mimeType='application/octet-stream',buffer=b'II*\x00'+bytes(258))])
    result['rejected']=failure()
    assert len(result['rejected'])==2 and all('LibRaw' in m for m in result['rejected'])
    assert inventory()==empty
    # Real cancellation before a work queue drains, including in-flight writes.
    p.locator('#files').set_input_files([dict(name='roll-%02d.dng'%i,mimeType='application/octet-stream',buffer=(source/'range.dng').read_bytes()) for i in range(7)])
    action(p,'stop-import','#jobs')
    p.wait_for_function("()=>!af.imports.size")
    saved(p)
    after=inventory()
    assert after['originals']==after['proxies']==after['photos']==after['onBoard'] and after['count']<7,after
    result['afterCancel']=after
    print('Cancel',len(after['photos']),flush=True)
    client=p.context.new_cdp_session(p)
    origin=p.evaluate('location.origin')
    def quota(size=None):
        args={'origin':origin}
        if size is not None:args['quotaSize']=size
        client.send('Storage.overrideQuotaForOrigin',args)
        return client.send('Storage.getUsageAndQuota',{'origin':origin})
    previous=quota()
    # Make room for a proxy but not the whole DNG. The other worker can finish its write.
    result['quota']=quota(previous['usage']+12*1024**2)
    print('OPFS quota',result['quota'],flush=True)
    assert result['quota']['overrideActive'] and result['quota']['quota']<20*1024**2
    large=source/'large-6000.dng'
    if large.exists():
        p.locator('#files').set_input_files(str(large))
    else:
        p.locator('#files').set_input_files(dict(name='padded.dng',mimeType='application/octet-stream',
            buffer=(source/'range.dng').read_bytes()+bytes(23*1024**2)))
    # Web Locks grants access asynchronously. There is an idle interval
    # before the first job and another while the final save is flushing.
    # Require an outcome, not just an empty queue. A successful oversize
    # import is still a failure and must not time out unobserved.
    p.wait_for_function("""before=>!af.imports.size && (af.errorLog.length ||
        af.photos.some(p=>!p.pending && !before.includes(p.id)))""",
        arg=after['onBoard'],timeout=180000)
    if not p.evaluate('af.errorLog.length'):
        raise RuntimeError(('CDP did not enforce a quota',inventory(),result['quota']))
    result['quotaMessage']=failure()
    assert inventory()==after
    assert not p.evaluate("async()=> (await af.db.related('ingest', af.project.id)).length")
    quota()
    # A synchronous DataError in a later key cannot commit an earlier key.
    rollback=p.evaluate("""async()=>{
        let err;try{await af.db.write({preferences:[{id:'should-roll-back',n:1},{broken:true}]})}catch(e){err=e.name}
        return [err,(await af.db.get('preferences','should-roll-back'))===undefined];
    }""")
    result['atomic']=rollback
    assert rollback==['DataError',True],rollback
    # Real IDB transaction with an invalid key in a second record, followed by a newer valid gesture.
    # Make the first failure overlap a second queued flush. Discard only the deliberately invalid key.
    result['race']=p.evaluate("""async()=>{
        const {SaveQueue}=await import('/src/core/storage.js');
        const events=[],q=new SaveQueue(af.db,state=>events.push(state));
        q.put('preferences',{id:'recover',ev:.25},{invalid:true});
        const first=q.flush().catch(e=>e.name);
        q.put('preferences',{id:'recover',ev:1.25});
        const second=q.flush();
        const err=await first;
        await second;
        const pending=q.pending.get('preferences');
        const stale=pending?.has('recover')||false;
        pending?.delete(undefined);
        await q.flush();
        return {err,stale,ev:(await af.db.get('preferences','recover')).ev,events,tracked:q.latest.size};
    }""")
    race=result['race']
    assert race['err']=='DataError' and not race['stale'] and race['ev']==1.25 and not race['tracked'],race
    print('Atomic IDB',rollback,race,flush=True)
    # Re-import a verified model under a second name. The existing OPFS file remains intact.
    result['models']=p.evaluate("""async()=>{
        const {preview}=await import('/src/core/pool.js');
        const verify=(id,file)=>preview.run('model',{id,file});
        const bytes=await(await fetch('/wasm/airframes-s.onnx')).arrayBuffer();
        const a=await af.db.cacheModel(new File([bytes],'A.onnx'),verify);
        const f=await af.db.models.getFileHandle(a.id),first=await f.getFile();
        const b=await af.db.cacheModel(new File([bytes],'B.onnx'),verify);
        const last=await f.getFile();
        let failure=null;
        try{await af.db.cacheModel(new File([new Uint8Array(25)],'broken.onnx'),verify)}
        catch(e){failure=e.message}
        return {id:a.id,same:a.id===b.id,bytes:last.size,unchanged:first.lastModified===last.lastModified,
            db:(await af.db.all('models')).length,failure};
    }""")
    models=result['models']
    assert models['failure'] and models['same'] and models['unchanged'] and models['db']==1 and len(inventory()['models'])==1,models
    print('Models',models,flush=True)
    # A rejected upload must release its bitmap. Then completely replace a lost context.
    result['gpu']=p.evaluate("""async()=>{
        const {createRenderer}=await import('/src/engine/render.js');
        let r=await createRenderer({lazy:true});
        const g=r.gpu;
        const image=await createImageBitmap(new ImageData(64,64));
        let failure=null;
        try {g.texture(g.maxSize+1,16,'byte',image)} catch(e){failure=e.message}
        const closed=image.width===0;
        const ext=g.gl.getExtension('WEBGL_lose_context');
        ext.loseContext();
        const lost=g.gl.isContextLost();
        r.dispose();
        r=await createRenderer({lazy:true});
        const q=r.gpu;
        const t=q.texture(1,1,'float',new Float32Array([.125,1.5,.625,1]));
        const sample=Array.from(q.read(t));
        r.dispose();
        return {closed,lost,failure,freed:g.bytes===0&&q.bytes===0,sample};
    }""")
    gpu=result['gpu']
    assert gpu['failure'] and gpu['closed'] and gpu['lost'] and gpu['freed'] and gpu['sample']==[.125,1.5,.625,1],gpu
    print('WebGL',gpu,flush=True)
    # A normal import must still work in this same browser and survive a reload.
    import_files(p,[source/'range.dng'])
    saved(p)
    expected=inventory()
    p.reload()
    ready(p)
    p.wait_for_function("()=>af.page==='board'")
    assert inventory()==expected
    p.evaluate('()=>af.select([af.photos.at(-1).id])')
    wait_render(p,True)
    assert p.evaluate("af.active.meta.linearBits") == 16
    result['final']=expected
    clean(p,errors)
    result['errors']=errors
    write_measurement('recovery',result)
    print('PASS recovery',flush=True)
