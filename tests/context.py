"""Evict the actual preview worker's WebGL context between and during 16-bit DNG renders."""
from session import *
import sys

with browser() as (p,errors):
    result={'environment':ready(p)}
    import_files(p,[Path(sys.argv[1])/'range.dng'])
    p.locator('.photo-card').first.dblclick()
    p.wait_for_function("af.page==='detail'")
    wait_render(p,True)
    action(p,'zoom-100')
    wait_render(p)
    def digest():
        return p.locator('#liveDetail').evaluate("""async el=>{
            const bits=await (await new Promise(r=>el.toBlob(r))).arrayBuffer();
            const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bits));
            return Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
        }""")
    def view():
        p.evaluate("af.render()")
        wait_render(p)
        return dict(hash=digest(),stats=p.evaluate("af.gpuStats"),errors=p.evaluate("af.errorLog"))
    result['original']=prev=digest()
    workers={w.evaluate('self.name'):w for w in p.workers}
    worker=next(w for name,w in workers.items() if name.startswith('Просмотр'))
    # Real draw followed by one-shot WEBGL_lose_context. No instrumented
    # behavior is shipped in the program. The handler restores the native call.
    def collect(immediate):
        worker.evaluate("""immediate=>{
            const proto=WebGL2RenderingContext.prototype,fn=proto.drawArrays;
            proto.drawArrays=function(...args){
              proto.drawArrays=fn;
              fn.apply(this,args);
              self.live=this;
              if(immediate)this.getExtension('WEBGL_lose_context').loseContext();
            }
        }""",immediate)
    collect(False)
    assert view()['hash']==prev
    assert worker.evaluate("""()=>{
        live.getExtension('WEBGL_lose_context').loseContext();
        return live.isContextLost();
    }""")
    result['idle']=view()
    collect(True)
    result['midDraw']=view()
    for index,key in enumerate(['idle','midDraw'],1):
        v=result[key]
        print(key,v['hash'],v['stats']['restores'],v['stats']['originalFormat'],flush=True)
        assert v['hash']==prev and not v['errors']
        assert v['stats']['restores']==index and v['stats']['originalFormat']=='uint'
    p.evaluate("af.adjust({Exposure2012:-1},true,'EV')")
    wait_render(p)
    result['changed']=digest()
    assert result['changed']!=prev
    p.keyboard.press('Control+z')
    wait_render(p)
    assert digest()==prev
    saved(p)
    clean(p,errors)
    write_measurement('context',dict(**result,errors=errors))
    print('PASS worker context restoration')

