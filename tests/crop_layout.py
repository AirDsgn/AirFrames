"""Exercise the card toolbar and sticky crop actions at mobile and desktop sizes."""
from session import *
import sys
import numpy as np,tifffile

screens=Path('screens/crop-layout')
screens.mkdir(exist_ok=True,parents=True)
folder=Path(sys.argv[1])
folder.mkdir(exist_ok=True,parents=True)
sources=[folder/'portrait.tif']
for w,h in [(720,1280),(306,918),(784,1470),(1260,1080),(1200,800)]:
    name=folder/('Frame '+str(w)+' × '+str(h)+'.tiff')
    samples=np.empty((h,w,3),np.uint16)
    samples[:,:,0]=np.linspace(5000,61000,w,dtype=np.uint16)
    samples[:,:,1]=np.linspace(24000,46000,h,dtype=np.uint16)[:,None]
    samples[:,:,2]=33000
    tifffile.imwrite(name,samples,photometric='rgb',metadata=None)
    sources.append(name)
views=[(1536,900),(1920,1080),(1366,768),(1240,680),(1189,768),(1024,650),(945,540),(790,420),
       (820,550),(768,1024),(701,506),(700,560),(667,375),(568,320),(430,932),(390,844),(375,667),(360,640),(320,568)]
data={}
def shot(name):
    p.mouse.move(2,2)
    p.screenshot(path=screens/(name+'.png'),animations='disabled',scale='css')

def settle():
    p.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))')

def check_card(mode):
    settle()
    info=p.evaluate("""()=>[...document.querySelectorAll('.photo-card')].map(el=>{
        const c=el.querySelector('.frame-controls'),b=c.getBoundingClientRect(),photo=el.getBoundingClientRect();
        const buttons=[...c.querySelectorAll('button')];
        const bad=buttons.filter(e=>{
          const box=e.getBoundingClientRect();
          return box.left<photo.left-.4||box.right>photo.right+.4||box.bottom>photo.bottom+.4||box.top<b.top-.4||box.width<.5;
        }).map(e=>e.dataset.action);
        return {name:el.getAttribute('aria-label'),size:c.dataset.size,w:photo.width,h:b.height,count:buttons.length,bad};
    })""")
    data[mode]=info
    shot(mode)
    print(mode,[(i['size'],i['bad']) for i in info],flush=True)

with browser(size=(1590,924),dpr=1.25) as (p,errors):
    ready(p)
    import_files(p,sources)
    p.wait_for_function("()=>af.board.visible.size===6")
    check_card('card-widths')
    el=p.locator('[data-size=tiny] button').first
    el.click()
    shot('compact-menu')
    action(p,'frame-rate-5','#popover')
    assert p.evaluate('af.photos[2].rating===5&&!af.active')
    p.evaluate("af.board.zoom(.34)")
    p.wait_for_function("()=>document.querySelectorAll('.photo-card [data-action=frame-more]').length===6")
    check_card('mini')
    p.locator('button[data-action=frame-more]').nth(3).click()
    action(p,'frame-reject','#popover')
    assert p.evaluate('af.photos[3].flag===-1&&!af.active')
    action(p,'board-controls')
    assert not p.locator('.frame-actions:visible,.frame-controls:visible').count()
    action(p,'board-controls');action(p,'board-center')
    settle()
    p.locator('.card-image').first.click()
    action(p,'i-crop')
    wait_render(p)
    data['layouts']=[]
    for w,h in views:
        p.set_viewport_size({'width':w,'height':h})
        settle()
        record=p.evaluate("""()=>{const q=s=>document.querySelector(s),buttons=[...document.querySelectorAll('.crop-actions button')];
           const bad=[];
           for(const b of buttons){
             const r=b.getBoundingClientRect();
             const held=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button');
             if(r.left<0||r.bottom>innerHeight+.1||r.right>innerWidth+.1||r.height<30||held!==b||b.scrollWidth>b.clientWidth+1)
                 bad.push([b.dataset.action,r.left,r.right,r.bottom,held?.dataset.action]);
           }
           const panel=q('.crop-scroll'),grid=q('#cropLayer').getBoundingClientRect(),vp=q('#viewport').getBoundingClientRect();
           if(panel.clientHeight<45)bad.push(['panel',panel.clientHeight]);
           if(grid.width<=0||grid.height<=0||grid.left<vp.left||grid.right>vp.right||grid.bottom>vp.bottom)bad.push(['grid',grid.toJSON()]);
           return {w:innerWidth,h:innerHeight,bad,scroll:panel.clientHeight,frame:[grid.width,grid.height]};
        }""")
        data['layouts'].append(record)
        if (w,h) in [(1536,900),(1366,768),(1189,768),(790,420),(667,375),(568,320),(390,844),(320,568)] or record['bad']:
            wait_render(p)
            shot('crop-'+str(w)+'x'+str(h))
        print('crop',w,h,record['bad'],flush=True)
    action(p,'i-cancel')
    assert p.evaluate("af.inspector.mode==='edit'")
    write_measurement('crop-layout',data)
    clean(p,errors)
    assert not any(i['bad'] for i in data['layouts'])
    for mode in ('mini','card-widths'):
        assert all(i['count'] in (8,1) and i['h']>0 and not i['bad'] for i in data[mode]),data[mode]
    print('PASS',len(views),'layouts and compact menus')
