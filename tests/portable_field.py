"""Run a single offline page. Use --document for Chromium policies that forbid file://."""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import hashlib
import os
import shutil
from playwright.sync_api import sync_playwright
from field_workflow import attach, fixtures, ready
from metadata_export import check
from camera_level import raw_target


def offline_context(browser):
    # navigator.onLine reports the host network in some file:// renderers.
    # Deny network access in the context (including workers) and fail if
    # the editor even attempts to use HTTP(S) or a WebSocket. Only the
    # higher-priority page route for --document can serve the HTML file.
    ctx=browser.new_context(offline=True,service_workers='block',locale='ru-RU',
                            accept_downloads=True,viewport={'width':1366,'height':768})
    def prevent(route):
        errors.append(route.request.url[:85])
        route.abort('internetdisconnected')
    def prevent_socket(ws):
        errors.append(ws.url[:85])
        ws.close()
    ctx.route('http://**',prevent)
    ctx.route('https://**',prevent)
    ctx.route_web_socket('**/*',prevent_socket)
    return ctx


def launch(ctx, html, document=False):
    page=ctx.new_page()
    page.on('pageerror',lambda e:errors.append(str(e)))
    url='http://127.0.0.1:48237/AirFrames.html' if document else html.as_uri()
    if document:
        page.route(url,lambda route:route.fulfill(status=200,content_type='text/html; charset=utf-8',path=html))
    page.on('request',lambda r:errors.append(r.url[:85]) if r.url!=url and r.url.startswith(('http:','https:')) else None)
    page.set_default_timeout(60000)
    page.goto(url,wait_until='domcontentloaded')
    assert page.url==url and (document or page.evaluate("location.protocol==='file:'"))
    print('Offline browser context, network routes blocked, navigator.onLine =',page.evaluate('navigator.onLine'))
    attach(page)
    return page


def product_version(page):
    # The app can change without an IndexedDB upgrade. Read the release
    # from the running document so a stale HTML file cannot pass the test.
    version=page.locator('#productAboutCard .air-version')
    return tuple(map(int,version.text_content().strip().split('.'))) if version.count() else ()


def migration(browser, html, previous, root, folder, document):
    ctx=offline_context(browser)
    test=folder/'AirFrames.html'
    shutil.copyfile(previous,test)
    page=launch(ctx,test,document)
    before=product_version(page)
    page.evaluate("af.createProject('Проверка HTML')")
    mono=raw_target(root/'tele-level.dng',False)
    page.locator('#files').set_input_files([root/'W-001.jpg',mono])
    ready(page,"af.photos.length===2&&!af.imports.size")
    old=page.evaluate("""async()=>{
        af.mark('rating',4,af.photos);await af.saves.flush();
        return {id:shot('W-001').id,monoId:shot('tele-level').id,pid:af.project.id,version:af.db.db.version};
    }""")
    page.close()
    shutil.copyfile(html,test)
    page=launch(ctx,test,document)
    after=product_version(page)
    page.evaluate("id=>af.openProject(af.projects.find(p=>p.id===id))",old['pid'])
    ready(page,"af.photos.length===2&&!af.imports.size&&shot('tele-level').meta.sources?.pitch")
    now=page.evaluate("""async()=>{
        const p=shot('W-001'),file=await af.db.original(p.id);
        const mono=shot('tele-level'),data=await (await af.db.original(mono.id)).arrayBuffer();
        const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',data));
        return {id:p.id,pid:af.project.id,version:af.db.db.version,rating:p.rating,thumb:p.thumb?.size,
            monoId:mono.id,pitch:mono.meta.pitch,roll:mono.meta.roll,lens:mono.meta.lens,
            monoSHA:Array.from(digest,v=>v.toString(16).padStart(2,'0')).join(''),
            original:file.size,model:p.meta.model,gps:p.meta.gps?.latitude};
    }""")
    assert 1<=old['version']<=now['version']==3,(old,now)
    if before or old['version']==now['version']:
        assert before and before<after,(before,after)
    assert old['id']==now['id'] and old['pid']==now['pid']
    assert page.evaluate("""async()=>{
        const file=await af.db.original(shot('W-001').id);
        const bytes=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
        return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
    }""")==hashlib.sha256((root/'W-001.jpg').read_bytes()).hexdigest()
    assert now['rating']==4 and now['thumb'] and now['original']==(root/'W-001.jpg').stat().st_size,now
    assert now['model']=='RICOH GR IV Monochrome' and now['gps']==50.25,now
    assert now['monoId']==old['monoId'] and now['monoSHA']==hashlib.sha256(mono.read_bytes()).hexdigest()
    assert now['pitch']==-1.5 and now['roll']==.5 and now['lens']=='smc PENTAX-FA 77mm F1.8 Limited'
    page.evaluate("async()=>{af.historyStep();await af.saves.flush()}")
    assert page.evaluate("af.photos.every(p=>p.rating===0)")
    ctx.close()
    print('PASS offline catalog, JPEG and DNG originals, preview, rating, GPS, level, lens and undo',
          before, '→', after, 'IndexedDB',old['version'], '→', now['version'])


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('html',type=Path)
    parser.add_argument('out',type=Path)
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--document',action='store_true')
    opts=parser.parse_args()
    errors=[]
    samples=fixtures(opts.out/'fixtures')
    with sync_playwright() as pw, TemporaryDirectory(prefix='airframes-portable-') as folder:
        browser=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM'),
            args=['--enable-unsafe-swiftshader','--disable-background-networking','--disable-dev-shm-usage'])
        try:
            if opts.previous:
                migration(browser,opts.html,opts.previous,samples,Path(folder),opts.document)
            ctx=offline_context(browser)
            page=launch(ctx,opts.html.resolve(),opts.document)
            check(page,samples,opts.out)
            ctx.close()
        finally:
            browser.close()
    assert not errors,errors
    print('PASS offline', 'single document' if opts.document else 'file://', 'no network requests')
