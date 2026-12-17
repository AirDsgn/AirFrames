"""Project controls and small viewport tests at a 1.25 device pixel ratio."""
from session import *
import sys
path=Path('screens')/(sys.argv[1] if len(sys.argv)>1 else 'shelf')
path.mkdir(parents=True,exist_ok=True)
views=[(1440,900),(1024,640),(390,844),(568,320),(320,568)]
data={'sizes':{},'errors':[]}
selector="""()=>{
  const d=document.querySelector('dialog[open]'),popup=document.querySelector('#popover:popover-open');
  const root=d||popup||document.querySelector('#app');
  const filter='button,nav,.modal-head,.modal-footer,.modal-head h2,.modal-content,kbd,.shortcuts dd,.shortcuts dt,.tag-table>div,.tag-table strong,.preferences,#entries,.shelf-heading,.home-tools,.project-card,.caption';
  const issues=[];
  for(const item of [root,...root.querySelectorAll(filter)]){
    if(item.offsetWidth<1)continue;
    const r=item.getBoundingClientRect();
    const m=e=>Math.round(e*100)/100;
    const error=(name)=>issues.push([name,item.id||item.className||item.tagName,item.textContent.slice(0,40),m(r.left),m(r.right),item.clientWidth,item.scrollWidth]);
    if(r.left<-1||r.right>innerWidth+1)error('bounds');
    if(item.scrollWidth>item.clientWidth+2&&!item.querySelector('.cut'))error('width');
    if(item.tagName==='KBD'&&item.getClientRects().length>1)error('split-key');
    if((item===root||item.closest('.modal-footer'))&&(r.top<-1||r.bottom>innerHeight+1))error('height');
  }
  return {issues,hidden:!document.querySelector('#saved'),dpr:devicePixelRatio,
          sheet:Math.round(root.getBoundingClientRect().width),view:[innerWidth,innerHeight]};
}"""
with browser(dpr=1.25) as (p,errors):
    data['env']=ready(p)
    p.set_default_timeout(30000)
    def act(a):action(p,a)
    def esc():
        p.keyboard.press('Escape')
        p.wait_for_selector('#dialog',state='hidden')
    def size(w,h):
        p.set_viewport_size({'width':w,'height':h})
        p.wait_for_timeout(60)
    def inspect(name):
        p.mouse.move(3,3)
        for w,h in views:
            size(w,h)
            if name=='menu':
                act('project-menu')
                p.wait_for_selector('#popover:popover-open')
                p.mouse.move(3,3)
            p.evaluate('async()=>{await document.fonts.ready;await Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{})))}')
            key=f'{name}-{w}'
            snap=p.evaluate(selector)
            data['sizes'][key]=snap
            assert snap['hidden'] and snap['dpr']==1.25
            if snap['issues']:
                print(key,snap['issues'][:3],flush=True)
            if w in [1440,320] or (w==568 and name in ['help','delete','preset']):
                p.screenshot(path=path/(key+'.png'))
            if name=='menu':
                esc()
                p.wait_for_selector('#popover:popover-open',state='hidden')
        size(*views[0])
    def enter(name):
        p.locator('#nameField').fill(name)
        p.locator('#nameField').press('Enter')
        p.wait_for_selector('#dialog',state='hidden')
    try:
        act('settings')
        p.wait_for_selector('#usage:not(:empty)')
        assert p.locator('#dialog input[data-pref=cardTools]').is_checked()
        inspect('settings')
        esc()
        act('help')
        assert p.locator('.shortcuts dt').count()==25
        assert p.locator('.shortcuts kbd').filter(has_text='Enter').count()==1
        assert 'Применить кадрирование' in p.locator('.shortcuts dt').all_text_contents()
        inspect('help')
        p.locator('.shortcuts kbd').last.scroll_into_view_if_needed()
        esc()
        act('home-favorites')
        inspect('empty-favorites')
        act('home-styles')
        act('search')
        p.fill('#shelfSearch','магия луны')
        inspect('miss')
        action(p,'reset-query','#entries')
        assert p.locator('#shelfSearch').input_value()=='' and p.locator('.style-card').count()==10
        p.keyboard.press('Escape')
        p.wait_for_selector('#shelfSearch',state='hidden')
        p.keyboard.press('Meta+f')
        p.fill('#shelfSearch','MAGIC v7')
        assert p.locator('.style-card').count()==1
        p.keyboard.press('Control+f')
        assert p.evaluate('()=>{const f=document.querySelector("#shelfSearch");return f.selectionEnd-f.selectionStart===f.value.length}')
        inspect('matches')
        act('inspect-style')
        assert p.locator('.tag-table>div').count()>=60
        inspect('preset')
        p.locator('.tag-table strong').last.scroll_into_view_if_needed()
        data['v7Rows']=p.locator('.tag-table>div').count()
        esc()
        action(p,'search','.shelf-heading')
        assert not p.locator('#shelfSearch').count()
        act('home-projects')
        act('new')
        p.fill('#nameField','   ')
        p.locator('#nameField').press('Enter')
        assert p.locator('#dialog').is_visible()
        enter('Зимний лес')
        p.wait_for_selector('#app[data-page="board"]')
        act('home')
        p.wait_for_selector('.project-card')
        inspect('menu')
        act('project-menu')
        act('rename-project')
        inspect('rename')
        title='Семейный альбом · ' + 'Декабрь'*11
        enter(title)
        p.wait_for_function('title=>document.querySelector(".project-card strong")?.textContent===title',arg=title)
        inspect('project')
        act('project-menu')
        act('favorite')
        p.wait_for_selector('.pinned')
        p.reload()
        ready(p)
        act('home-favorites')
        p.wait_for_selector('.project-card')
        assert p.locator('.project-card strong').inner_text()==title
        act('project-menu')
        act('delete-project')
        assert p.locator('.confirm-name').inner_text()==title
        inspect('delete')
        esc()
        assert p.locator('.project-card').count()==1
        act('project-menu')
        act('delete-project')
        p.locator('#dialog .destructive').click()
        p.wait_for_selector('#dialog',state='hidden')
        p.wait_for_selector('.project-card',state='detached')
        p.reload()
        ready(p)
        assert p.evaluate('af.projects.length')==0
        clean(p,errors)
    finally:
        data['errors']=errors
        data['issues']=sum(len(r['issues'])for r in data['sizes'].values())
        write_measurement(path.name,data)
    assert data['issues']==0 and len(data['sizes'])==50
    print('PASS project shelf',len(data['sizes']),'layouts, keyboard search, filters, rename, pin, persistence, cancellation and deletion')

