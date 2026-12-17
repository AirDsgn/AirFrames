"""Shared driver. All controls operate on the real application and its project store."""
import json,time
from pathlib import Path
from browser import browser

def ready(page):
    page.wait_for_selector('#app[data-ready=true]')
    page.evaluate("async()=>{window.af=(await import('/src/main.js')).app;await document.fonts.ready}")
    return page.evaluate("""()=>({browser:navigator.userAgent,isolated:crossOriginIsolated,sab:typeof SharedArrayBuffer,
        threads:navigator.hardwareConcurrency,deviceMemory:navigator.deviceMemory,opfs:!!navigator.storage.getDirectory,
        picker:typeof showDirectoryPicker==='function'})""")

def action(p,key,root=''):
    p.locator(root+' [data-action="'+key+'"]:visible').first.click(timeout=9000)

def wait_render(p,styles=False,timeout=100000):
    try:
        p.wait_for_function("""()=>af.active && af.drawn===af.renderId &&
        document.querySelector(af.page==='detail'?'#liveDetail':'.primary-selection .live-frame')?.dataset.photo===af.activeId""",timeout=timeout)
        if styles:
            p.wait_for_function("()=>document.querySelectorAll('.thumb-style img').length===af.presets.length && [...document.querySelectorAll('.thumb-style img')].every(t=>t.complete&&t.naturalWidth)",timeout=timeout)
    except Exception:
        diagnose(p)
        raise

def diagnose(p):
    print(p.evaluate("""()=>({page:af.page,photo:af.active?.name,size:af.photos.length,mode:af.inspector.mode,style:af.inspector.thumbs.size,drawn:af.drawn,rev:af.renderId,errors:af.errorLog,
      toast:document.querySelector('#toast').innerText,modal:document.querySelector('#dialog').innerText})"""),flush=True)

def import_files(p,paths,timeout=200000):
    paths=[str(Path(f).resolve()) for f in paths]
    start=time.monotonic()
    before=p.evaluate("af.photos.length")
    p.locator('#files').set_input_files(paths)
    p.wait_for_function("n=>af.project&&af.imports.size===0&&(af.photos.length===n||af.errorLog.length>0)",arg=before+len(paths),timeout=timeout)
    assert p.evaluate("af.photos.length") == before+len(paths),p.evaluate('af.errorLog')
    p.wait_for_function("()=>!af.saves.writes&&!af.saves.pending.size")
    elapsed=time.monotonic()-start
    print('Imported',len(paths),'in',round(elapsed,2),'s',flush=True)
    return elapsed

def clean(p,errors):
    app=p.evaluate("af.errorLog")
    assert not app,app
    assert not errors,errors

def saved(p,thumbs=True):
    p.wait_for_function("""()=> !af.saves.pending.size&&!af.saves.writes&&af.status==='saved'"""+
        ("""&&!af.dirtyThumbs.size&&!af.pendingThumbs.size""" if thumbs else ''),timeout=200000)

def write_measurement(name,result):
    root=Path("measurements")
    root.mkdir(exist_ok=True)
    (root/(name+'.json')).write_text(json.dumps(result,indent=2,ensure_ascii=False,default=str)+'\n')

def slider(p,key,value,root='#inspector'):
    node=p.locator(root+' [data-bind="'+key+'"] input[type=range]')
    assert not node.is_disabled(),key
    node.evaluate("""(el,val)=>{el.value=val;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))}""",value)

