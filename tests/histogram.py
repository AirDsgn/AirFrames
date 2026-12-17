"""Test frame-wide vs visible area scope, clipping and cached split controls through the UI."""
from session import *
import sys,hashlib
folder=Path(sys.argv[1]).resolve()
out=Path('screens/histogram')
out.mkdir(exist_ok=True,parents=True)
report={}
with browser(size=(1220,800)) as (p,errors):
    report['env']=ready(p)
    import_files(p,[folder/'range.dng'])
    p.locator('.photo-card').first.dblclick()
    p.wait_for_function("af.page==='detail'")
    wait_render(p,True)
    scope=p.locator('[data-action=i-hist-scope]')
    assert not scope.is_visible()
    def hist():
        return p.evaluate("()=>Array.from(af.inspector.hist)")
    def record(name,a):
        assert len(a)==1024
        parts=[sum(a[j*256:j*256+256]) for j in range(4)]
        assert len(set(parts))==1 and parts[0]>0,parts
        report[name]={'hash':hashlib.sha256(bytes(str(a),'ascii')).hexdigest(),'samples':parts[0],'clips':[a[0],a[255]]}
    start=hist()
    record('fit',start)
    action(p,'zoom-200')
    wait_render(p)
    assert scope.is_visible()
    assert hist()==start
    p.locator('#hist').hover()
    scope.click()
    wait_render(p)
    region=hist()
    record('centre',region)
    assert start!=region and scope.get_attribute('aria-pressed')=='true'
    p.screenshot(path=str(out/'region.png'))
    view=p.locator('#viewport').bounding_box()
    x=view['x']+view['width']/2
    y=view['y']+view['height']/2
    p.mouse.move(x,y);p.mouse.down();p.mouse.move(x+35,y+185,steps=4);p.mouse.up()
    wait_render(p)
    after=hist()
    record('panned',after)
    assert after!=region
    scope.click()
    wait_render(p)
    assert hist()==start and scope.get_attribute('aria-pressed')=='false'
    action(p,'i-clip-1');action(p,'i-clip-2');wait_render(p)
    assert hist()==start
    slider(p,'Exposure2012',-1.5)
    wait_render(p)
    changed=hist()
    record('changed',changed)
    assert start!=changed
    action(p,'compare')
    wait_render(p)
    assert hist()==changed
    scope.click();wait_render(p)
    assert hist()!=changed
    scope.click();wait_render(p)
    assert hist()==changed
    p.screenshot(path=str(out/'clipping.png'))
    clean(p,errors)
    report['errors']=errors
    write_measurement('histogram',report)
    print(report,flush=True)
    print('PASS histogram')

