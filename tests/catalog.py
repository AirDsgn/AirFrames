"""Keep the board, command history and catalog in sync through real deletion and IDB aborts."""
from session import *
import sys,os
chart=Path(sys.argv[1]).resolve()
sources=[chart/'gradient.jpg',chart/'precision.tif',chart/'portrait.tif']

def status(p):
    return p.evaluate("""async()=>{
        const project=await af.db.get('projects',af.project.id);
        const photos=(await af.db.list(project.id)).sort((a,b)=>a.order-b.order);
        const hist=await af.db.get('history',project.id);
        const keys=async dir=>{const a=[];for await(const name of dir.keys())a.push(name);return a.sort()};
        const hash=async b=>b?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await b.arrayBuffer())),v=>v.toString(16).padStart(2,'0')).join(''):null;
        const commands=h=>[h.past,h.future].map(xs=>xs.map(x=>x.rows.map(row=>row.id)));
        return {board:af.photos.map(x=>x.id),visible:document.querySelectorAll('.photo-card').length,
            disk:photos.map(x=>x.id),catalogCount:project.count,originals:await keys(af.db.originals),
            proxies:await keys(af.db.proxies),selected:[...af.selection],
            history:commands(af.history),storedHistory:commands(hist),
            cover:project.coverId,first:photos[0]?.id??null,
            coverRev:project.coverRevision,firstRev:photos[0]?.revision??0,
            image:await hash(project.cover),thumb:await hash(photos[0]?.thumb),
            rating:photos.map(p=>p.rating)};
    }""")

def consistent(r):
    return (r['board']==r['disk'] and r['visible']==len(r['disk'])==r['catalogCount']
        and r['history']==r['storedHistory'] and r['originals']==r['proxies']==sorted(r['disk'])
        and r['cover']==r['first'] and r['coverRev']==r['firstRev'] and r['image']==r['thumb'])

with browser() as (p,errors):
    result={'env':ready(p)}
    import_files(p,sources)
    p.keyboard.press('Control+a')
    p.keyboard.press('4')
    p.locator('.photo-card').first.click()
    p.wait_for_function("()=>af.selected.length===1&&af.photos.every(x=>x.rating===4)")
    wait_render(p)
    p.keyboard.press('2')
    p.keyboard.press('Control+z')
    saved(p)
    result['initial']=before=status(p)
    assert len(before['disk'])==3 and before['history']==[[before['disk']],[[before['first']]]] and consistent(before),before
    def remove(stop=False):
        p.keyboard.press('Delete')
        button=p.locator('#dialog[open] .destructive')
        button.wait_for()
        if stop:
            p.keyboard.press('Escape')
        else:button.click()
    remove(True)
    assert status(p)==before
    # Stop the actual transaction immediately after the first real IDB deletion
    # request. No return value or alternative catalog is substituted.
    p.evaluate("""()=>{
        window.abortEvent=false;
        const proto=IDBObjectStore.prototype,native=proto.delete;
        proto.delete=function(id){
          const answer=native.call(this,id);
          if(this.name==='photos'){
            proto.delete=native;
            this.transaction.addEventListener('abort',()=>window.abortEvent=true);
            this.transaction.abort();
          }
          return answer;
        };
    }""")
    remove()
    p.wait_for_function("()=>window.abortEvent")
    p.wait_for_function("()=>!!document.querySelector('#dialog .form-error, #toast:not([hidden])')")
    result['aborted']=after=status(p)
    result['retained']=after==before
    print('After aborted deletion, board / IDB / originals',len(after['board']),len(after['disk']),len(after['originals']),'unchanged',result['retained'],flush=True)
    label=os.getenv('AF_LABEL','catalog')
    if not result['retained']:
        write_measurement(label,result)
        raise AssertionError('Aborted transaction changed the board or command history')
    if p.locator('#dialog[open]').count():p.keyboard.press('Escape')
    remove()
    p.wait_for_function("()=>af.photos.length===2&&document.querySelectorAll('.photo-card').length===2")
    p.wait_for_function("""async()=>{let n=0;for await(const k of af.db.proxies.keys())n++;return n===2}""")
    saved(p)
    result['removed']=after=status(p)
    assert consistent(after) and after['disk']==before['disk'][1:] and after['history']==[[after['disk']],[]],after
    p.keyboard.press('Control+z')
    saved(p)
    result['undo']=undo=status(p)
    assert consistent(undo) and undo['rating']==[0,0] and undo['history']==[[],[undo['disk']]],undo
    p.reload()
    ready(p)
    p.wait_for_selector('.photo-card')
    assert status(p)==undo
    p.keyboard.press('Control+Shift+z')
    saved(p)
    assert status(p)==after
    p.keyboard.press('Control+a')
    remove()
    p.wait_for_function("()=>!af.photos.length&&!document.querySelector('#boardEmpty').hidden")
    p.wait_for_function("""async()=>{for await(const k of af.db.proxies.keys())return false;return true}""")
    saved(p)
    result['empty']=last=status(p)
    assert consistent(last) and last['disk']==[] and last['history']==[[],[]],last
    assert all(i.is_file() and i.stat().st_size>0 for i in sources)
    clean(p,errors)
    result['errors']=errors
    write_measurement(label,result)
    print('PASS aborted deletion, new cover, files, history, reload and empty project')
