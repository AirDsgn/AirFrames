"""Measure the bounds and hit targets of real controls at desktop and mobile widths."""
from session import *
import sys

inputs=Path(sys.argv[1]).resolve()
tag=sys.argv[2] if len(sys.argv)>2 else 'responsive'
root=Path('screens')/tag
root.mkdir(exist_ok=True,parents=True)
views=[(320,568),(360,640),(375,667),(390,844),(568,320),(667,375),(700,560),(701,506),(768,1024),(820,550),(945,540),(1024,650),(1189,768),(1190,720),(1241,768),(1280,720),(1366,768),(1440,900),(1920,1080)]
result={}

measure="""()=>{
  const b=s=>document.querySelector(s)?.getBoundingClientRect();
  const label=e=>[e.id||e.dataset.action||e.className,e.textContent.trim().slice(0,22)];
  const controls=Array.from(document.querySelectorAll('#top button,#saved,#app #dock button,#boardZoom button,#inspector .filename button,.ins-nav button,.ins-footer button,#boardTools button,#detailTools button,#popover button,dialog button'));
  const problems=[];
  for(const el of controls){
    const sc=el.closest('.modal-content,#popover');
    const prev=sc?.scrollTop;
    if(sc&&el.clientWidth)el.scrollIntoView({block:'nearest',behavior:'instant'});
    const r=el.getBoundingClientRect();
    if(!el.clientWidth||!r.width||!r.height||getComputedStyle(el).visibility==='hidden')continue;
    const x=r.left+r.width/2,y=r.top+r.height/2;
    if(r.left<-.5||r.right>innerWidth+.5||r.top<-.5||r.bottom>innerHeight+.5)problems.push(['outside',...label(el),Math.round(r.left),Math.round(r.right),Math.round(r.bottom)]);
    if(el.scrollWidth>el.clientWidth+2&&!el.querySelector('.cut'))problems.push(['overflow',...label(el),el.scrollWidth,el.clientWidth]);
    const t=document.elementFromPoint(x,y);
    if(!el.contains(t)&&(!document.querySelector('dialog[open],#popover:popover-open')||el.closest('dialog,#popover')))problems.push(['covered',...label(el),t?.tagName,t?.className]);
    if(sc)sc.scrollTop=prev;
  }
  const scroller=b('.develop-scroll'),area=b(af.page==='board'?'#board':'#viewport');
  if(scroller && scroller.height && scroller.height<63)problems.push(['controls-too-small',scroller.height]);
  if(af.page!=='home' && area && area.height<132)problems.push(['photo-too-small',area.height]);
  if(document.body.scrollWidth>innerWidth)problems.push(['page width',document.body.scrollWidth,innerWidth]);
  return {problems,area:area&&[area.width,area.height],scroll:scroller?.height};
}"""

def audit(name,sizes,draw=False):
    for w,h in sizes:
        p.set_viewport_size({'width':w,'height':h})
        p.mouse.move(1,1)
        if name in ('web','copy'):p.wait_for_timeout(200)
        p.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
        if draw:wait_render(p)
        key=name+'-'+str(w)
        row=p.evaluate(measure)
        result[key]=row
        print(key,row['problems'],flush=True)
        if row['problems'] or w in (320,568,667,701,1190,1366,1920):
            p.screenshot(path=root/(key+'.png'))

with browser() as (p,errors):
    try:
        data=ready(p)
        audit('home',views)
        p.set_viewport_size({'width':1440,'height':900})
        action(p,'new')
        p.locator('#nameField').fill('Долгий летний день — выставка архивных фотографий на набережной, Санкт-Петербург 2025')
        p.locator('#nameField').press('Enter')
        p.wait_for_selector('#boardEmpty')
        import_files(p,[inputs/'gradient.jpg',inputs/'gradient.webp',inputs/'noisy.dng'])
        p.locator('.photo-card').first.click()
        p.keyboard.press('Control+a');wait_render(p,True)
        audit('board',views,True)
        p.keyboard.press('Space');wait_render(p,True)
        audit('detail',views[::-1],True)
        for w,h in [(320,568),(568,320),(375,667),(701,450),(1366,768)]:
            p.set_viewport_size({'width':w,'height':h})
            action(p,'web-export')
            audit('web',[(w,h)])
            p.keyboard.press('Escape')
            p.keyboard.press('Control+c')
            p.wait_for_selector('#dialog[open]')
            audit('copy',[(w,h)])
            action(p,'close-dialog')
        clean(p,errors)
    finally:
        write_measurement(tag,{'sizes':result,'errors':errors})
    failures=[k for k,r in result.items() if r['problems']]
    print('measured',len(result),'problems',len(failures))
    assert not failures,failures

