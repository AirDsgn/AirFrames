"""Create an edited Sony catalog in an older checkout, then upgrade the same origin."""
from session import *
from contextlib import contextmanager,ExitStack
import os,subprocess,sys,re,base64,io
from camera_inputs import file_hash
import numpy as np
from PIL import Image

old,raw=map(lambda x:Path(x).resolve(),sys.argv[1:3])
new=Path(__file__).resolve().parent.parent
@contextmanager
def serve(root,port=0):
    server=root/'server'/'serve.py'
    base=[sys.executable,'-B',str(server)] if server.is_file() else ['./start.sh']
    proc=subprocess.Popen([*base,'--port',str(port),'--no-open'],cwd=root,stdout=subprocess.PIPE,text=True)
    try:
        line=proc.stdout.readline()
        m=re.search(r'http://(?:localhost|127\.0\.0\.1):(\d+)/',line)
        assert m,line
        yield m[0],int(m[1])
    finally:
        proc.terminate();proc.wait(timeout=10);proc.stdout.close()
def read():
    return p.evaluate("""async()=>{
        const photo=await af.db.get('photos',af.activeId),h=await af.db.get('history',af.project.id);
        const digest=async f=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await f.arrayBuffer())),
          v=>v.toString(16).padStart(2,'0')).join('');
        const bytes=async dir=>digest(await(await dir.getFileHandle(photo.id)).getFile());
        return {id:photo.id,source:await bytes(af.db.originals),proxy:await bytes(af.db.proxies),
        thumbnail:await digest(photo.thumb),rating:photo.rating,flag:photo.flag,
        collections:photo.collections,revision:photo.revision,kelvin:photo.meta.kelvin,matrix:photo.meta.matrix,
        state:await digest(new Blob([JSON.stringify(photo.state)])),history:await digest(new Blob([JSON.stringify(h)])),
        crop:photo.state.crop,codec:photo.meta.codec};
    }""")
def img():
    a=p.locator('#liveDetail').evaluate("c=>c.toDataURL('image/png').split(',')[1]")
    return np.asarray(Image.open(io.BytesIO(base64.b64decode(a))))[...,:3]
with ExitStack() as first:
    origin,port=first.enter_context(serve(old))
    os.environ['AIRFRAMES_URL']=origin
    # tests/browser reads the base once at import.
    import browser as driver
    driver.url=origin
    with browser(size=(1440,900),dpr=1.5) as (p,errors):
        ready(p);import_files(p,[raw])
        p.locator('.card-image').first.dblclick()
        wait_render(p,True)
        p.keyboard.press('p');p.keyboard.press('5')
        p.evaluate("""()=>af.adjust({Exposure2012:-.2,Contrast2012:12,crop:{...af.active.state.crop,h:2690/3072}},true,'Кадрирование')""")
        p.evaluate('af.detail.fit()')
        saved(p);wait_render(p)
        before=read();original=img()
        assert before['source']==file_hash(raw) and before['rating']==5 and before['flag']==1
        print('Older version saved an edited 4608 × 2690 frame',before['codec'],flush=True)
        clean(p,errors)
        p.goto('about:blank')
        # Start the upgraded server on the exact same origin, keeping the
        # in-memory browser profile and both persistent storage mechanisms.
        first.close()
        with serve(new,port) as (url,_):
            assert origin==url
            p.goto(url);ready(p)
            action(p,'open-project')
            p.locator('.card-image').first.dblclick()
            wait_render(p,True)
            restored=read()
            assert restored==before,(before,restored)
            assert p.evaluate("af.inspector.cropDraft===undefined||af.inspector.cropDraft===null")
            assert p.locator('[data-action="board-controls"]').count()==1
            current=img()
            diff=np.abs(original.astype('int16')-current)
            print('Same settings, history and data on disk, display mean difference:',diff.mean(),flush=True)
            assert diff.mean()<1.0 and np.percentile(diff,99)<=3
            action(p,'i-crop');wait_render(p)
            assert p.locator('#cropSize').inner_text()=='4608 × 2690 px'
            action(p,'i-reset-crop')
            p.locator('#aspect').select_option('1:1')
            action(p,'i-cancel');wait_render(p);saved(p)
            assert read()==before
            p.keyboard.press('Control+z');wait_render(p);saved(p)
            assert p.evaluate("af.active.state.crop.h===1")
            p.keyboard.press('Control+y');wait_render(p);saved(p)
            redone=read()
            assert redone['source']==before['source'] and redone['state']==before['state']
            clean(p,errors)
            write_measurement('catalog-upgrade',dict(before=before,restored=restored,
                errors=errors,oldProfilePreserved=True,displayMean=float(diff.mean()),
                displayP99=float(np.percentile(diff,99)),undoRedo=True))
            print('PASS upgrade, cancel, undo and redo',flush=True)
