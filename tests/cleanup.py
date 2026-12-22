"""Verify version-one migration and deferred OPFS cleanup with a real exclusive access handle."""
from session import *
import hashlib,sys
chart=Path(sys.argv[1]).resolve()
sources=[chart/'precision.tif',chart/'gradient.jpg']
legacy="""if (location.protocol==='http:'&&!sessionStorage.getItem('createdV1')) {
    sessionStorage.setItem('createdV1','yes');
    window.legacy=(async()=>{
        const open=indexedDB.open('airframes-local',1);
        const project={id:crypto.randomUUID(),name:'Поездка',count:0,pinned:true,created:1,modified:1,cover:null,
            collections:[{id:crypto.randomUUID(),name:'Отбор'}],view:{x:0,y:0,z:1,fit:true}};
        open.onupgradeneeded=()=>{
            for(const table of ['projects','photos','history','presets','models','preferences']) {
                const store=open.result.createObjectStore(table,{keyPath:'id'});
                if(table==='photos')store.createIndex('project','project');
                if(table==='projects')store.put(project);
            }
        };
        await new Promise((ok,fail)=>{open.onsuccess=ok;open.onerror=fail});
        const version=open.result.version;
        open.result.close();
        return {version,project};
    })();
}"""
with browser(init=legacy) as (p,errors):
    result={'before':p.evaluate('window.legacy')}
    result['env']=ready(p)
    result['after']=p.evaluate("""async()=>({version:af.db.db.version,project:af.projects[0],stores:[...af.db.db.objectStoreNames]})""")
    assert result['before']['version']==1 and result['after']['version']==4
    assert result['after']['project']==result['before']['project']
    assert {'cleanup','folders','routes','ingest','photoData'}<=set(result['after']['stores'])
    assert p.evaluate("af.db.db.transaction('photos').objectStore('photos').indexNames.contains('projectPage')")
    assert p.evaluate("""async()=>{
        const valid=Array.from({length:301},(_,i)=>({id:'temp'+i,project:'test'}));
        try{
            await af.db.write({photos:[...valid,{id:'bad',project:'test',invalid:()=>1}]});
            return false;
        }catch(e){
            return e.name==='DataCloneError'&&!(await af.db.list('test')).length&&!(await af.db.all('photoData')).length;
        }
    }"""),'A late structured-clone error must roll back all previous batches'
    action(p,'open-project')
    p.wait_for_selector('#board')
    import_files(p,sources)
    p.locator('.photo-card').first.click()
    wait_render(p)
    ids=p.evaluate("af.photos.map(x=>x.id)")
    result['ids']=ids
    result['lockBytes']=p.evaluate("""async id=>{
        const code='let lock; self.onmessage=async ({data})=>{try{'+
           'if(data){const root=await navigator.storage.getDirectory();'+
           'const dir=await root.getDirectoryHandle("originals");'+
           'const file=await dir.getFileHandle(data);'+
           'lock=await file.createSyncAccessHandle();postMessage(lock.getSize());}'+
           'else{lock.close();postMessage("closed");}}catch(e){postMessage(e.message)}}';
        const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
        const locker=window.locker=new Worker(url);
        const size=await new Promise((ok,fail)=>{locker.onmessage=e=>ok(e.data);locker.onerror=fail;locker.postMessage(id)});
        URL.revokeObjectURL(url);
        return size;
    }""",ids[0])
    assert result['lockBytes']==sources[0].stat().st_size,result
    def snapshot():
        return p.evaluate("""async()=>{
            const files=async dir=>{let a=[];for await (const k of dir.keys())a.push(k);return a.sort()};
            return {queue:(await af.db.all('cleanup')).map(x=>x.id),catalog:(await af.db.list(af.project.id)).map(x=>x.id),
                photos:af.photos.map(x=>x.id),copies:await files(af.db.originals),linear:await files(af.db.proxies)};
        }""")
    p.keyboard.press('Delete')
    p.locator('#dialog .destructive').click()
    p.wait_for_selector('#dialog',state='hidden')
    saved(p)
    result['blocked']=blocked=snapshot()
    print('Locked result',blocked,flush=True)
    assert blocked['queue']==[ids[0]] and blocked['catalog']==blocked['photos']==ids[1:]
    assert sorted(blocked['copies'])==sorted(ids)
    assert p.evaluate("""async()=>{const reply=await new Promise(ok=>{locker.onmessage=e=>ok(e.data);locker.postMessage(null)});locker.terminate();return reply}""")=='closed'
    p.reload()
    ready(p)
    p.wait_for_selector('.photo-card')
    assert p.evaluate("af.db.resuming")==0
    result['resumed']=resumed=snapshot()
    assert not resumed['queue'] and all(resumed[k]==ids[1:] for k in ['copies','linear','catalog','photos']),resumed
    result['hash']=p.evaluate("""async()=>{
        const file=await af.db.original(af.photos[0].id);
        return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('');
    }""")
    assert result['hash']==hashlib.sha256(sources[1].read_bytes()).hexdigest()
    p.evaluate('af.goHome()')
    action(p,'project-menu')
    action(p,'delete-project')
    p.locator('#dialog .destructive').click()
    p.wait_for_selector('#dialog',state='hidden')
    result['end']=p.evaluate("""async()=>{
        const n=async dir=>{let count=0;for await(const k of dir.keys())count++;return count};
        return {projects:(await af.db.all('projects')).length,cards:document.querySelectorAll('.project-card').length,
          photos:(await af.db.all('photos')).length,descriptors:(await af.db.all('photoData')).length,
          queued:(await af.db.all('cleanup')).length,
          copies:await n(af.db.originals),linear:await n(af.db.proxies)};
    }""")
    assert not any(result['end'].values()),result['end']
    clean(p,errors)
    result['errors']=errors
    write_measurement('cleanup',result)
    print('PASS version-one migration, exclusive OPFS lock, recovery, surviving hash and project removal')
