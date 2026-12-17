"""Exercise real scroll, edit, evict, restore and keyboard/pointer precision paths."""
from session import *
import hashlib,sys
from PIL import Image
from io import BytesIO
root=Path('screens/cache')
root.mkdir(exist_ok=True,parents=True)
source=Path(sys.argv[1]).resolve()
report={}
with browser(size=(1194,820)) as (p,errors):
    report['env']=ready(p)
    import_files(p,[source/'gradient.jpg',source/'precision.tif',source/'range.dng',source/'gradient.webp'])
    p.locator('.photo-card').first.click()
    wait_render(p,True)
    # A nonlinear pointer mapping keeps the accessible range in kelvin.
    t=p.locator('#range-Temperature')
    t.scroll_into_view_if_needed()
    positions=[]
    for u in [0,.10,.28,.50,.72,1.0]:
        b=t.bounding_box()
        p.mouse.click(b['x']+5.5+u*(b['width']-11),b['y']+b['height']/2)
        state=p.evaluate("af.active.state.Temperature")
        current=int(t.input_value())
        mapped=1/(1/2000**.5+u*(1/50000**.5-1/2000**.5))**2
        print('WB',u,state,current,round(mapped))
        positions.append(dict(u=u,K=current))
        assert current==state and abs(current-mapped)<max(20,.025*mapped)
        if u==.5:
            wait_render(p)
            p.screenshot(path=str(root/'temperature.png'))
            draw=Image.open(BytesIO(t.screenshot())).convert('RGB')
            centre=draw.getpixel((draw.width//2,draw.height//2-3))
            assert min(centre)>180,centre
    report['temperatures']=positions
    action(p,'i-wb')
    assert p.evaluate('af.active.state.Temperature===af.active.meta.kelvin')
    ex=p.locator('#range-Exposure2012')
    ex.scroll_into_view_if_needed()
    b=ex.bounding_box()
    p.keyboard.down('Shift')
    x0,y0=b['x']+b['width']/2,b['y']+b['height']/2
    p.mouse.move(x0,y0);p.mouse.down()
    p.mouse.move(x0+.32*(b['width']-11),y0,steps=8)
    p.mouse.up();p.keyboard.up('Shift')
    value=p.evaluate("af.active.state.Exposure2012")
    print('Fine',value,flush=True)
    assert .39<=value<=.41
    report['fineEV']=value
    saved(p)
    wait_render(p,True)
    def digest():
        return p.locator('.primary-selection canvas').evaluate("""async n=>{
            const data=new TextEncoder().encode(n.toDataURL())
            return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),k=>k.toString(16).padStart(2,'0')).join('')
        }""")
    def stats():
        return p.evaluate("async()=>await (await import('/src/core/pool.js')).preview.run('stats',{})")
    before=digest()
    report['loaded']=stats()
    assert report['loaded']['retained']>0
    def wheel(delta):
        p.locator('#board').evaluate("(node,delta)=>node.dispatchEvent(new WheelEvent('wheel',{cancelable:true,bubbles:true,deltaX:delta,deltaY:0}))",delta)
    p.evaluate("async()=>{window.testPool=await import('/src/core/pool.js')}")
    cycles=[]
    for k in range(3):
        wheel(3600)
        p.wait_for_function("()=>!af.board.raf&&!af.board.visible.size&&!testPool.preview.busy")
        state=p.evaluate("""()=>({images:[...document.querySelectorAll('#world canvas,#world img')].map(n=>n.outerHTML.slice(0,160)),view:af.board.view,seen:af.board.visible.size})""")
        print('Offscreen',k,state,flush=True)
        assert not state['images']
        off=stats()
        assert off['retained']==0 and off['active']==16384 and off['pooled']==0,off
        wheel(-3600)
        p.wait_for_function('()=>!af.board.raf&&af.board.visible.has(af.activeId)')
        wait_render(p,True)
        after=digest()
        assert before==after,(before,after)
        cycles.append(dict(off=off,on=stats(),sha256=after))
    report['cycles']=cycles
    print('Image restored',before,flush=True)
    # Change the subset and restore it. The Shift range follows the DOM order.
    action(p,'rail-search','#catalog')
    p.locator('#findPhoto').fill('precision')
    p.wait_for_function('()=>document.querySelectorAll(".cat-photo").length===1')
    p.locator('#findPhoto').press('Escape')
    p.wait_for_function('()=>document.querySelectorAll(".cat-photo").length===4')
    p.locator('.cat-photo').nth(2).click(modifiers=['Shift'])
    assert p.evaluate("af.selected.map(p=>p.name)")==['gradient.jpg','precision.tif','range.dng']
    report['shiftAfterSearch']=True
    p.keyboard.press('Escape')
    # Give the filmstrip enough images to overflow, each a distinct catalog record.
    p.locator('#files').set_input_files([dict(name='Roll %02d.jpg'%i,mimeType='image/jpeg',buffer=(source/'gradient.jpg').read_bytes()) for i in range(25)])
    p.wait_for_function('()=>af.photos.length===29&&af.imports.size===0',timeout=240000)
    saved(p)
    p.locator('.cat-photo').first.dblclick()
    p.wait_for_function('()=>af.page==="detail"')
    wait_render(p,True)
    def film():
        return p.evaluate("""()=>{const all=[...document.querySelectorAll('#filmstrip button')];
            const has=all.map(n=>n.querySelector('img').hasAttribute('src'));
            return {first:has[0],last:has.at(-1),count:has.filter(Boolean).length,total:has.length}}""")
    p.wait_for_selector('#filmstrip button:first-child img[src]')
    report['stripStart']=film()
    p.locator('#filmstrip').evaluate('n=>n.scrollLeft=n.scrollWidth')
    p.wait_for_function('()=>!!document.querySelector("#filmstrip button:last-child img[src]") && !document.querySelector("#filmstrip button:first-child img[src]")')
    report['stripEnd']=film()
    print('Visible filmstrip',report['stripStart'],report['stripEnd'])
    assert report['stripStart']['first'] and report['stripEnd']['last']
    assert report['stripStart']['count']<29 and report['stripEnd']['count']<29
    p.locator('#filmstrip button').last.click()
    wait_render(p)
    assert p.evaluate("af.active.name")== 'Roll 24.jpg'
    p.screenshot(path=str(root/'strip.png'))
    p.keyboard.press('Escape')
    clean(p,errors)
    report['errors']=errors
    write_measurement('cache',report)
    print('PASS visibility')
