"""Control bar rectangles, including narrow windows while the inspector is visible."""
from session import *
import sys

fixtures=Path(sys.argv[1]).resolve()
root=Path('screens/board-layout')
root.mkdir(parents=True,exist_ok=True)
rectangles={}
limits=[320,336,350,355,356,359,360,375,390,414,430,440,445,465,480,481,500,512,520,543,549,550,551,560,565,566,580,599,600,620,650,680,700,701,725,768,800,810,811,820,850,880,900,928,935,940,941,945,954,960,972,982,990,999,1000,1024,1070,1071,1090,1120,1150,1189,1190,1191,1200,1220,1234,1240,1241,1260,1279,1280,1310,1366,1390,1440,1536,1600,1920]
views=[(w,800 if w>=700 else 668) for w in limits]+[(w,393) for w in (480,500,568,667,700,701,748,800,812,900,939,960,1071,1190,1220,1280)]
measure="""()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
     const r=id=>document.getElementById(id).getBoundingClientRect();
     const zoom=r('boardZoom'),dock=r('dock'),board=r('board'),bad=[];
     const overlap=(a,b)=>[Math.min(a.right,b.right)-Math.max(a.left,b.left),Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)];
     const separated=(a,b,gap,name)=>{const d=overlap(a,b);if(Math.max(-d[0],-d[1])<gap)bad.push([name,...d]);};
     separated(zoom,dock,8,'dock');
     const auto=document.querySelector('#inspector [data-action=auto-light]');
     if(auto?.clientWidth && auto.scrollWidth>auto.clientWidth+2)bad.push(['auto-light',auto.scrollWidth,auto.clientWidth]);
     for(const el of document.querySelectorAll('#boardTools .filterbar,#boardTools .batch-apply'))if(el.clientWidth){
        separated(zoom,el.getBoundingClientRect(),6,el.className);}
     for(const b of document.querySelectorAll('#dock button,#boardZoom button,#boardTools button')){
         if(!b.clientWidth||b.disabled)continue;
         const a=b.getBoundingClientRect();
         for(const u of [.1,.5,.9]){
             const at=document.elementFromPoint(a.x+a.width*u,a.y+a.height*.5);
             if(!b.contains(at)){bad.push([b.dataset.action,'hit',u,at?.id||at?.dataset?.action||at?.nodeName]);break;}
         }
     }
     for(const card of document.querySelectorAll('.photo-card')){
       if(!af.board.view.fit)break;
       const ro=card.getBoundingClientRect();
       if(!ro.width)continue;
       separated(zoom,ro,0,'card/zoom');
       separated(dock,ro,0,'card/dock');
     }
     const num=document.getElementById('zoomValue');
     if(num.scrollWidth>num.clientWidth+1)bad.push(['text',num.textContent]);
     for(const r of [zoom,dock])if(r.right>board.right+.5||r.bottom>board.bottom+.5||r.left<board.left-.5||r.top<board.top-.5)
        bad.push(['bounds',r.x,r.y]);
     const clip=el=>[el.x,el.y,el.width,el.height].map(Math.round);
     resolve({board:clip(board),zoom:clip(zoom),dock:clip(dock),bad})
})))"""
def measure_views(name,views):
    count=0
    for w,h in views:
        p.set_viewport_size({'width':w,'height':h})
        key=name+'-'+str(w)+'x'+str(h)
        # ResizeObserver runs after callbacks for the current frame. Wait for
        # both the new board dimensions and the transform of the next paint.
        p.wait_for_function("""()=>{const b=af.board,d=b.oldSize;return !b.raf&&d&&
            d.w===b.root.clientWidth&&d.h===b.root.clientHeight}""",timeout=9000)
        m=p.evaluate(measure)
        rectangles[key]=m
        if m['bad']:
            print(key,m['bad'],flush=True)
            count+=1
        if name=='multiple' and ((w,h) in [(320,668),(375,668),(481,668),(500,393),(701,800),(941,800),(1190,800),(1241,800),(1536,800)] or (m['bad'] and count<=2)):
            p.screenshot(path=root/(key+'.png'),animations='disabled',scale='css')
    print(name,len(views),'cases,',count,'problems',flush=True)
with browser(size=(1440,900)) as (p,errors):
    ready(p)
    import_files(p,[fixtures/'gradient.jpg',fixtures/'portrait.tif'])
    p.locator('.card-image').first.click()
    wait_render(p)
    p.keyboard.press('Control+c')
    p.wait_for_selector('#dialog[open]')
    p.locator('#dialog .primary').last.click()
    p.keyboard.press('Control+a')
    p.wait_for_function("""()=>af.selection.size===2 && document.querySelector('#boardTools [data-action=batch-light]:enabled')
        && document.querySelector('#boardTools [data-action=paste]:enabled')""")
    p.wait_for_selector('#toast',state='hidden')
    measure_views('multiple',views)
    action(p,'hide-inspector')
    measure_views('hidden',views[::3])
    saved(p)
    clean(p,errors)
    write_measurement('board-layout',rectangles)
    assert all(not m['bad'] for m in rectangles.values())
    print('PASS',len(rectangles),'layouts',flush=True)
