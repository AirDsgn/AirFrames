"""Run the field workflow in the shipped x64 Windows app on a fresh hosted runner.

Only the test process receives the WebView2 automation flags and a temporary
profile. The release application does not start a debug server. No real
catalog, host photo directory or OS file picker is used.
"""
import argparse
import base64
from contextlib import contextmanager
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


@contextmanager
def webview(exe):
    if os.name!='nt' or os.environ.get('RUNNER_ENVIRONMENT')!='github-hosted':
        raise RuntimeError('Run the Windows UI check on the dedicated GitHub-hosted Windows runner.')
    with TemporaryDirectory(prefix='airframes-ui-',ignore_cleanup_errors=True) as root, sync_playwright() as pw:
        profile=Path(root)/'profile'
        local=Path(root)/'settings'
        local.mkdir()
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port=sock.getsockname()[1]
        args=(f'--remote-debugging-port={port} --remote-debugging-address=127.0.0.1 '
              '--enable-unsafe-swiftshader --use-angle=swiftshader')
        env=dict(os.environ,WEBVIEW2_USER_DATA_FOLDER=str(profile),LOCALAPPDATA=str(local),
                 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=args)
        proc=subprocess.Popen([exe.resolve()],env=env)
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
                raise RuntimeError(f'WebView2 did not start (status {proc.poll()})')
            print('WebView2 runtime',browser.version,flush=True)
            ctx=browser.contexts[0]
            p=ctx.pages[0] if ctx.pages else ctx.wait_for_event('page',timeout=20000)
            p.set_default_timeout(45000)
            p.locator('#app[data-ready=true]').wait_for(state='attached')
            assert profile.is_dir() and urlsplit(p.url).hostname=='localhost'
            assert p.evaluate("!!(window.chrome?.webview&&window.airDesktop?.encode)&&crossOriginIsolated")
            assert p.evaluate("async()=>!(await import('/src/main.js')).app.projects.length")
            yield p
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=20)


def verify(p,out):
    out.mkdir(parents=True,exist_ok=True)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.set_viewport_size(dict(width=1366,height=768))
    field(p,fixtures(out/'fixtures'),out)
    p.set_viewport_size(dict(width=1366,height=768))
    p.evaluate("af.select([shot('A-002').id,shot('W-001').id])")
    click(p,'full-export')
    p.click('#metaOptions summary')
    assert p.is_checked('#keepExif') and p.is_checked('#keepCamera')
    assert p.input_value('#keepTime')=='original' and not p.is_checked('#keepGps')
    p.check('#keepGps')
    p.select_option('#keepTime','corrected')
    p.check('#withJson')
    p.locator('#dialog').screenshot(path=out/'export.png',animations='disabled')
    p.check('#forPublic')
    assert not p.is_checked('#keepGps')
    p.click('#metaOptions summary')
    click(p,'reconstruction')
    assert p.input_value('#scope3D')=='selection'
    assert not p.is_checked('#gps3D') and not p.is_checked('#track3D')
    p.locator('#dialog').screenshot(path=out/'reconstruction.png',animations='disabled')
    p.keyboard.press('Escape')
    # Export to a real OPFS directory inside the isolated browser profile.
    # Pillow reads the delivered JPEG independently of the app's own parser.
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
    assert not p.evaluate('af.errorLog') and not errors,errors


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('exe',type=Path)
    cli.add_argument('out',type=Path)
    opt=cli.parse_args()
    with webview(opt.exe) as page:
        verify(page,opt.out)
