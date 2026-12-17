import os,shutil
from contextlib import contextmanager
from playwright.sync_api import sync_playwright

url=os.getenv('AIRFRAMES_URL','http://localhost:3000/')
@contextmanager
def browser(path='',size=(1440,900),backend='swiftshader',trace=None,headed=False,dpr=1,init=None):
    errors=[]
    args=['--disable-dev-shm-usage','--disable-background-timer-throttling','--disable-renderer-backgrounding','--enable-unsafe-swiftshader']
    if backend=='swiftshader': args+=['--use-gl=angle','--use-angle=swiftshader']
    elif backend=='webgpu': args+=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader']
    if os.getenv('AF_COMPOSITOR')=='cpu':args+=['--disable-gpu-compositing','--disable-gpu-rasterization']
    with sync_playwright() as p:
        b=p.chromium.launch(headless=not headed,executable_path=os.getenv('CHROME_BIN') or shutil.which('chromium'),args=args)
        ctx=b.new_context(viewport={'width':size[0],'height':size[1]},locale='ru-RU',accept_downloads=True,device_scale_factor=dpr)
        if init:ctx.add_init_script(script=init)
        page=ctx.new_page()
        def console(m):
            if m.type=='error':
                errors.append(m.text)
                print('Console',m.type,m.text[:500],flush=True)
            elif m.type=='warning' and 'GPU stall' not in m.text:
                print(m.type,m.text[:400],flush=True)
        page.on('pageerror',lambda e:(errors.append(str(e)),print('Page',e,flush=True)))
        page.on('console',console)
        page.on('response',lambda r:errors.append(str(r.status)+' '+r.url) if r.status>=400 else None)
        page.on('requestfailed',lambda r:errors.append('Request '+str(r.failure)+' '+r.url) if r.failure!='net::ERR_ABORTED' else None)
        page.set_default_timeout(60000)
        # Test-only entry points stay out of the shipped HTTP server. The
        # browser loads the real app and every runtime dependency over HTTP.
        from pathlib import Path
        for filename,typ in (('lab.html','text/html'),('effects.js','text/javascript'),('sharpen-reference.glsl','text/plain')):
            fixture=Path(__file__).with_name(filename)
            page.route(url+'tests/'+filename,lambda route,request,f=fixture,m=typ:route.fulfill(
                path=f,content_type=m+'; charset=utf-8',headers={
                'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp',
                'Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'no-store'}))
        page.goto(url+path)
        try:
            yield page,errors
        finally:
            ctx.close()
            b.close()
