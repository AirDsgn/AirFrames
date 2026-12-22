"""Run the actual packaged loopback server and WebView2 media bridge in isolated Chromium."""
import contextlib,subprocess,os,sys,platform,json,pathlib
from playwright.sync_api import sync_playwright
ROOT=pathlib.Path(__file__).resolve().parents[1]
APP="AirFrames"
ARCH={'x86_64':'amd64','aarch64':'arm64'}.get(platform.machine().lower(),platform.machine().lower())

def picker(p, paths):
    p.evaluate("""()=>{
        document.getElementById('cardFiles')?.remove();
        const el=document.createElement('input');el.id='cardFiles';
        el.type='file';el.multiple=true;el.hidden=true;document.body.append(el);
    }""")
    p.locator('#cardFiles').set_input_files(paths)


@contextlib.contextmanager
def editor(native=False, *, profile=None, webgl=True):
    target=platform.system().lower()
    exe=ROOT/'dist'/(('desktop-' if native else '')+target+'-'+ARCH)/(APP+('.exe' if target=='windows' else ''))
    if target=='darwin' and not native:exe=ROOT/'dist/macos'/(APP+'.app')/'Contents/MacOS'/APP
    proc=subprocess.Popen([exe,*(['--benchmark-server'] if native else ['--serve','0'])],
                          stdout=subprocess.PIPE,text=True,encoding='utf-8')
    try:
        session=proc.stdout.readline().strip() if native else None
        url=proc.stdout.readline().strip()
        assert url.startswith('http://localhost:') and url.endswith('/'),url
        with sync_playwright() as pw:
            launch=dict(headless=True,executable_path=os.getenv('CHROMIUM'),
                args=['--enable-unsafe-swiftshader','--disable-background-networking','--disable-dev-shm-usage'])
            if not webgl:launch['args'].extend(['--disable-gpu','--disable-software-rasterizer'])
            options=dict(viewport={'width':1366,'height':768},accept_downloads=True,locale='ru-RU')
            # Incognito storage is memory-backed in Chromium. A large database
            # plus OPFS writes must be measured against a fresh on-disk profile.
            browser=(pw.chromium.launch(**launch) if profile is None else
                pw.chromium.launch_persistent_context(user_data_dir=profile,**launch,**options))
            try:
                ctx=browser.new_context(**options) if profile is None else browser
                if native:
                    js=(ROOT/'desktop/bridge.js').read_text(encoding='utf-8')
                    for key,v in [('ORIGIN',url[:-1]),('KEY',session),('APP',APP),('CHECK',True)]:js=js.replace('__'+key+'__',json.dumps(v))
                    ctx.add_init_script(script=js)
                p=ctx.new_page()
                errors=[]
                p.on('pageerror',lambda e:errors.append(str(e)))
                p.set_default_timeout(60000)
                if native:
                    with p.expect_response(url+'__desktop/ready',timeout=30000) as started:
                        p.goto(url,wait_until='domcontentloaded')
                    assert started.value.status == 204
                else:
                    p.goto(url,wait_until='domcontentloaded')
                if APP=='AirFrames':p.locator('#app[data-ready="true"]').wait_for(state='attached')
                else:p.wait_for_function("typeof booting!=='undefined'&&!booting&&libraryReady")
                assert p.evaluate("!!window.airDesktop") is native
                assert p.evaluate("isSecureContext && !!indexedDB")
                yield p
                assert not errors,errors
            finally:browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=10)
        proc.stdout.close()

@contextlib.contextmanager
def portable(path, *, webgl=True):
    """Serve exactly one document from memory. No other HTTP request may succeed."""
    origin='http://127.0.0.1:48237/'
    with sync_playwright() as pw:
        args=['--enable-unsafe-swiftshader','--disable-background-networking','--disable-dev-shm-usage']
        if not webgl:args.extend(['--disable-gpu','--disable-software-rasterizer'])
        browser=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM'),args=args)
        try:
            ctx=browser.new_context(viewport={'width':1366,'height':768},accept_downloads=True,locale='ru-RU')
            errors=[]
            def serve(route):
                if route.request.url==origin:
                    route.fulfill(status=200,content_type='text/html; charset=utf-8',path=path)
                elif route.request.url.startswith(('http://','https://')):
                    errors.append(route.request.url[:124]);route.abort()
                else:route.continue_()
            ctx.route('**/*',serve)
            p=ctx.new_page()
            p.on('pageerror',lambda e:errors.append(str(e)))
            p.set_default_timeout(12000)
            p.goto(origin,wait_until='domcontentloaded')
            if APP=='AirFrames':p.locator('#app[data-ready=true]').wait_for(state='attached')
            else:p.wait_for_function('!booting&&libraryReady')
            yield p
            assert not errors,errors
        finally:browser.close()

