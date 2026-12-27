"""Run the field workflow in a WebView2 window on a fresh hosted Windows runner.

An isolated Go build uses the exact staged assets and a temporary WebView2
automation option. The release application does not start a debug server.
No real catalog, host photo directory or OS file picker is used.
"""
import argparse
import base64
import hashlib
import json
from contextlib import contextmanager, suppress
from io import BytesIO
import os
from pathlib import Path
import socket
import subprocess
from tempfile import TemporaryDirectory
import time
from urllib.parse import urlsplit
from PIL import Image
from playwright.sync_api import sync_playwright
from field_workflow import click, field, fixtures
from camera_level import raw_check
from restore_parts import directory, open_parts
from linked_resume import prepare, interrupted
from overview import check as check_overview
from quick_light import check as check_light


def build_test_window(root, port, intel):
    # go-webview2 v1.0.23 replaces WEBVIEW2_* with explicit loader options.
    # Supply a loopback Playwright port through that supported option in the
    # test binary only. Nothing under desktop/, build/runtime or dist/ is edited.
    stage = Path(__file__).resolve().parents[1] / 'build' / 'runtime'
    original = stage / 'window_windows.go'
    source = original.read_text(encoding='utf-8')
    before = 'loader.WithAdditionalBrowserArguments(gpuOptions)'
    assert source.count(before) == 1
    # Keep the compositor active even when the hosted runner's desktop
    # covers a resized window. These flags never enter the shipped binary.
    testing = (f' --remote-debugging-port={port} --remote-debugging-address=127.0.0.1'
               ' --enable-unsafe-swiftshader --use-angle=swiftshader'
               ' --disable-backgrounding-occluded-windows --disable-renderer-backgrounding'
               ' --disable-background-timer-throttling')
    after = f'loader.WithAdditionalBrowserArguments(gpuOptions + "{testing}")'
    options = root / 'qa_window_windows.go'
    options.write_text(source.replace(before, after),encoding='utf-8')
    mapping = root / 'qa_window.json'
    mapping.write_text(json.dumps({'Replace':{str(original):str(options)}}), encoding='utf-8')
    binary = root / 'AirFrames.exe'
    env = dict(os.environ, GOARCH='amd64', GOAMD64='v3' if intel else 'v1', GOOS='windows', CGO_ENABLED='0',
               GOWORK='off', GOFLAGS='-mod=readonly', GOTOOLCHAIN='local')
    ldflags='-ldflags=-s -w -buildid= -H=windowsgui'
    if intel:ldflags+=' -X main.desktopVariant=intel155h'
    subprocess.run(['go','build','-trimpath','-buildvcs=false',ldflags,
                    '-tags=desktop','-overlay',str(mapping),'-o',str(binary),'.'],
                   cwd=stage,env=env,check=True,timeout=150)
    assert testing.encode() in binary.read_bytes()
    return binary


@contextmanager
def webview(exe):
    if os.name!='nt' or os.environ.get('RUNNER_ENVIRONMENT')!='github-hosted':
        raise RuntimeError('Run the Windows UI check on the dedicated GitHub-hosted Windows runner.')
    with TemporaryDirectory(prefix='airframes-ui-',ignore_cleanup_errors=True) as root, sync_playwright() as pw:
        root=Path(root).resolve()
        local=root/'settings'
        profile=local/'AirDsgn'/'AirFrames'/'Desktop'/'WebView2'
        local.mkdir()
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port=sock.getsockname()[1]
        intel='intel155h' in exe.parent.name
        test_app=build_test_window(root,port,intel)
        packaged=exe.read_bytes()
        assert b'--remote-debugging-port=' not in packaged
        checksum=hashlib.sha256(packaged).digest()
        del packaged
        print('Starting isolated x64 WebView2 window',flush=True)
        proc=subprocess.Popen([test_app],env=dict(os.environ,LOCALAPPDATA=str(local)))
        try:
            deadline=time.monotonic()+55
            browser=None
            while proc.poll() is None and time.monotonic()<deadline:
                # Wait only for the private endpoint just assigned to our test app.
                try:
                    with socket.create_connection(('127.0.0.1',port),timeout=1):
                        pass
                except OSError:
                    time.sleep(.15)
                    continue
                browser=pw.chromium.connect_over_cdp(f'http://127.0.0.1:{port}',timeout=15000)
                break
            if browser is None:
                raise RuntimeError(f'WebView2 connection unavailable (status {proc.poll()}, profile {profile.is_dir()})')
            print('WebView2 runtime',browser.version,flush=True)
            ctx=browser.contexts[0]
            p=ctx.pages[0] if ctx.pages else ctx.wait_for_event('page',timeout=20000)
            p.set_default_timeout(45000)
            p.locator('#app[data-ready=true]').wait_for(state='attached')
            assert profile.is_dir() and urlsplit(p.url).hostname=='localhost'
            assert p.evaluate("!!(window.chrome?.webview&&window.airDesktop?.encode)&&crossOriginIsolated")
            assert p.evaluate("async()=>!(await import('/src/main.js')).app.projects.length")
            assert p.evaluate("airDesktop.edition")==('intel155h' if intel else 'standard')
            assert p.evaluate('''async()=>{
                const m=await airDesktop.hardware();
                return m.threads>0&&m.physicalMiB>=m.freeMiB&&m.freeMiB>0;
            }''')
            if intel:
                assert p.locator('#productAboutCard').get_by_text('Intel Core Ultra 7 155H',exact=False).count()==1
                assert p.locator('.home-tools .speed-button.ultra').count()==1
            print('PASS WebView2 profile and native memory probe',flush=True)
            yield p
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=20)
            assert hashlib.sha256(exe.read_bytes()).digest()==checksum


def verify(p,out):
    out.mkdir(parents=True,exist_ok=True)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.set_viewport_size(dict(width=1366,height=768))
    field(p,fixtures(out/'fixtures'),out)
    print('Restoring WebView2 viewport after narrow layout checks',flush=True)
    p.set_viewport_size(dict(width=1366,height=768))
    p.wait_for_function("innerWidth===1366 && innerHeight===768 && !document.hidden",timeout=10000)
    p.evaluate("af.select([shot('A-002').id,shot('W-001').id])")
    click(p,'full-export')
    p.click('#metaOptions summary')
    assert p.is_checked('#keepExif') and p.is_checked('#keepCamera')
    assert p.input_value('#keepTime')=='original' and not p.is_checked('#keepGps')
    p.check('#keepGps')
    p.select_option('#keepTime','corrected')
    p.check('#withJson')
    print('Checking the standard export dialog',flush=True)
    p.locator('#dialog').screenshot(path=out/'export.png',animations='disabled')
    p.check('#forPublic')
    assert not p.is_checked('#keepGps')
    p.click('#metaOptions summary')
    click(p,'reconstruction')
    assert p.input_value('#scope3D')=='selection'
    assert not p.is_checked('#gps3D') and not p.is_checked('#track3D')
    print('Checking the reconstruction dialog',flush=True)
    p.locator('#dialog').screenshot(path=out/'reconstruction.png',animations='disabled')
    p.keyboard.press('Escape')
    # Export to a real OPFS directory inside the isolated browser profile.
    # Pillow reads the delivered JPEG independently of the app's own parser.
    checks=out/'photo-properties'
    checks.mkdir(exist_ok=True)
    for public in (False,True):
        result=p.evaluate("""async hide=>{
            const root=await navigator.storage.getDirectory();
            const dir=await root.getDirectoryHandle(hide?'Public':'Private',{create:true});
            await af.exporter.start([shot('A-002')],{format:'jpeg',mode:'full',quality:.96,
                metadata:{gps:true,public:hide,json:true,time:'corrected'}},true,dir);
            const read=async name=>(await dir.getFileHandle(name)).getFile();
            const {photos}=JSON.parse(await(await read('metadata.json')).text());
            const photo=photos[0],jpeg=await read(photo.relativePath);
            const encoded=await new Promise((resolve,reject)=>{
                const reader=new FileReader();
                reader.onload=()=>resolve(reader.result.split(',')[1]);
                reader.onerror=()=>reject(reader.error);
                reader.readAsDataURL(jpeg);
            });
            return {photo,encoded};
        }""",public)
        photo=result['photo']
        assert photo['captureTimeCorrected']=='2026-12-19T14:55:01.008+03:00'
        assert photo['clockOffsetSeconds']==-37 and photo['azimuthDeg'] is None
        assert photo['gpsSource']==(None if public else 'gpx-interpolated')
        raw=base64.b64decode(result['encoded'],validate=True)
        assert b'DO-NOT-COPY' not in raw
        (checks/('public.jpg' if public else 'geotagged.jpg')).write_bytes(raw)
        with Image.open(BytesIO(raw)) as image:
            meta=image.getexif()
            ex=meta.get_ifd(34665)
            assert image.size==(320,480) and meta[274]==1
            assert meta[272]=='PENTAX K-3 Mark III Monochrome' and float(ex[37386])==77
            assert ex[36867]=='2026:12:19 14:55:01' and ex[37521]=='008' and ex[36881]=='+03:00'
            assert (34853 in meta)==(not public)
            if not public:
                gps=meta.get_ifd(34853)
                assert 16 not in gps and 17 not in gps and float(gps[15])==270
        print('PASS public' if public else 'PASS geotagged','JPEG and JSON in the native workflow',flush=True)
    if os.name=='nt':
        script=Path(__file__).with_name('photo_properties.ps1').resolve()
        subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-STA','-File',str(script),
                        '-Directory',str(checks.resolve())],check=True,timeout=45)
    raw_check(p,out)
    directory(p)
    assert not p.evaluate('af.errorLog') and not errors,errors
    p.evaluate('()=>af.goHome()')
    open_parts(p)
    p.locator('#dialog').screenshot(path=out/'reassembly.png',animations='disabled')
    p.keyboard.press('Escape')
    prepare(p,out/'resume-inputs')
    interrupted(p,out,hard=True)
    p.evaluate('()=>af.goHome()')
    check_overview(p,out/'overview-inputs')
    check_light(p,out/'light',quick=True)
    (out/'performance.png').write_bytes((out/'light'/'performance.png').read_bytes())
    assert not p.evaluate('af.errorLog') and not errors,errors


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('exe',type=Path)
    cli.add_argument('out',type=Path)
    opt=cli.parse_args()
    with webview(opt.exe) as page:
        try:
            verify(page,opt.out)
        except Exception:
            # A second timeout in screenshot() must not obscure the cause.
            with suppress(Exception):
                if urlsplit(page.url).hostname=='localhost':
                    page.screenshot(path=opt.out/'failure.png',timeout=6000)
            raise
