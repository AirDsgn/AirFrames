"""Start rating during a real import. Neither the inspector nor final indexing can move the photo."""
import sys
from session import action, browser, clean, import_files, Path, ready, saved, wait_render, write_measurement

files=sorted(Path(sys.argv[1]).resolve().glob('*.jpg'))[:18]
assert len(files)==18
screens=Path('screens/progressive')
screens.mkdir(parents=True,exist_ok=True)
log={}
def settle():
    p.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))')
def snapshot():
    settle()
    return p.evaluate("""()=>{
        const r=document.querySelector('.photo-card .card-image').getBoundingClientRect();
        const area=document.querySelector('#board').getBoundingClientRect();
        return {zoom:af.board.view.z, left:r.left-area.left,top:r.top-area.top,w:r.width,h:r.height}
    }""")
def caption(shown):
    action(p,'project-options')
    action(p,'settings','#popover')
    p.locator('#dialog [data-pref=names]').set_checked(shown)
    action(p,'close-dialog','#dialog')
    p.wait_for_selector('#dialog',state='hidden')
    settle()
    assert p.evaluate('af.prefs.names')==shown
def geometry(label):
    settle()
    state=p.evaluate("""()=>af.photos.map(f=>{
        const b=af.board.dimensions(f);
        return [f.x,f.y,b.w,b.h];
    })""")
    log[label]=state
    for i,(x,y,w,h) in enumerate(state):
        for x2,y2,w2,h2 in state[i+1:]:
            assert not (min(x+w,x2+w2)>max(x,x2) and min(y+h,y2+h2)>max(y,y2)),(i,label,state)
    return [row[:3] for row in state]
with browser(size=(1600,940),dpr=1.25) as (p,errors):
    log['environment']=ready(p)
    p.locator('#files').set_input_files([str(f) for f in files[:12]])
    p.wait_for_function("()=>af.photos.length===12&&!af.photos[0].pending&&af.imports.size>0",timeout=90000)
    cards=p.locator('.photo-card')
    start=snapshot()
    log['first']=start
    log['remaining']=p.evaluate("af.photos.filter(x=>x.pending).length")
    assert log['remaining']>0
    cards.first.locator('.card-image').click()
    assert p.evaluate('af.active===af.photos[0]&&af.imports.size>0')
    log['selected']=snapshot()
    cards.first.locator('[data-action=frame-rate-5]').click(timeout=9000)
    assert p.evaluate("af.photos[0].rating===5&&af.active===af.photos[0]")
    p.wait_for_function("()=>af.imports.size===0",timeout=400000)
    saved(p)
    wait_render(p)
    log['completed']=snapshot()
    assert log['first']==log['selected']==log['completed'],log
    print('PASS active first card locked before selection, during and after indexing',log['remaining'],'remaining')
    geometry('firstGroup')
    p.screenshot(path=screens/'while-rating.png',scale='css')
    p.keyboard.press('Escape')
    action(p,'board-controls')
    caption(False)
    assert p.locator('.frame-actions:visible,.card-title:visible').count()==0
    import_files(p,files[12:])
    saved(p)
    hidden=geometry('withoutControls')
    caption(True)
    action(p,'board-controls')
    assert geometry('withControls')==hidden
    assert p.evaluate('af.photos[0].rating===5')
    assert p.locator('.photo-card:visible').count()==18
    p.screenshot(path=screens/'second-group.png',scale='css')
    print('PASS additional batch with hidden captions and controls, all 18 cards separated on restore')
    saved(p)
    p.reload()
    ready(p)
    p.wait_for_function("()=>af.page==='board'&&af.photos.length===18")
    assert p.evaluate('af.photos[0].rating===5&&af.prefs.cardTools&&af.prefs.names')
    assert geometry('reloaded')==hidden
    print('PASS grid, tools and rating restored after reopening')
    clean(p,errors)
    log['errors']=errors
    write_measurement('import-selection',log)

