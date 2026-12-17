"""Exercise browser UI, real photo decoding, exports and durable names."""
from bridgeqa import ROOT,editor
from io import BytesIO
from PIL import Image
from zipfile import ZipFile
from time import monotonic
import argparse

def until(p,js,timeout=35):
    limit=monotonic()+timeout
    while not p.evaluate(js):
        assert monotonic()<limit,(js,p.evaluate('af.errorLog'))
        p.wait_for_timeout(40)

def check(native=False,raw=None):
    out=ROOT/'build'/'rename'/('desktop' if native else 'web')
    out.mkdir(exist_ok=True,parents=True)
    with editor(native) as p:
        p.set_default_timeout(12000)
        p.on('console',lambda msg:print('console',msg.text[:150]) if msg.type=='error' else None)
        p.evaluate("""async()=>{window.af=(await import('/src/main.js')).app;await af.createProject('Путешествие')}""")
        files=[]
        for i in [1,2]:
            im=Image.new('RGB',(480,320) if i==1 else (256,320),'#af712c' if i==1 else '#054050')
            b=BytesIO();im.save(b,'JPEG')
            files.append(dict(name=f'{i}.jpg',mimeType='image/jpeg',buffer=b.getvalue()))
        if raw:
            src=ROOT.joinpath(raw).resolve()
            files[0]=dict(name=src.name,mimeType='application/octet-stream',buffer=src.read_bytes())
        p.locator('#files').set_input_files(files)
        until(p,'af.photos.length===2&&!af.imports.size',160)
        ids=p.evaluate('af.photos.map(n=>n.id)')
        first=p.locator('.photo-card[data-id="'+ids[0]+'"] .card-title .cut')
        second=p.locator('.photo-card[data-id="'+ids[1]+'"] .card-title .cut')
        row=p.locator('.cat-photo[data-photo="'+ids[0]+'"] .cat-label .cut')
        edit=p.locator('.air-name-edit')
        def rename(target,name,cancel=False):
            target.dblclick()
            edit.wait_for()
            assert edit.evaluate('e=>e.selectionStart===0&&e.selectionEnd===e.value.length')
            for k in ['Backspace','Space','Delete']:p.keyboard.press(k)
            assert p.evaluate("af.page==='board'&&af.photos.length===2")
            edit.fill(name)
            if target==first:assert row.inner_text()==name
            p.keyboard.press('Escape' if cancel else 'Enter')
            edit.wait_for(state='detached')
        before=first.inner_text()
        rename(first,'Тест',True)
        assert first.inner_text()==row.inner_text()==before
        title='Лес. Вечер: 01'
        rename(first,title)
        assert first.inner_text()==row.inner_text()==title
        assert p.evaluate('af.photos[0].originalName')==before
        p.keyboard.press('Control+z')
        until(p,'af.photos[0].name===af.photos[0].originalName')
        assert first.inner_text()==row.inner_text()==before
        p.keyboard.press('Control+y')
        until(p,'af.photos[0].name!==af.photos[0].originalName')
        assert first.inner_text()==row.inner_text()==title
        p.keyboard.press('F2')
        edit.fill(title+'A');edit.blur()
        assert first.inner_text()==row.inner_text()==title+'A'
        p.keyboard.press('F2');edit.fill(title);p.keyboard.press('Enter')
        until(p,'!af.saves.writes&&!af.saves.pending.size')
        p.screenshot(path=out/'selected.png')
        p.locator('[data-action="full-export"]:visible').first.click()
        p.select_option('#dialog #outFormat','png')
        with p.expect_download(timeout=120000) as download:
            p.locator('#dialog [data-action=single]').click()
        one=download.value
        assert one.suggested_filename=='Лес. Вечер_ 01.png',one.suggested_filename
        one.save_as(out/'one.png')
        with Image.open(out/'one.png') as im:
            assert im.format=='PNG'
            if not raw:assert im.size==(480,320)
            im.verify()
        rename(second,title)
        p.keyboard.press('Control+a')
        until(p,'af.selected.length===2')
        p.locator('[data-action="full-export"]:visible').first.click()
        p.select_option('#dialog #outFormat','jpeg')
        with p.expect_download(timeout=120000) as download:p.locator('#dialog [data-action=zip]').click()
        archive=download.value
        assert archive.suggested_filename=='Путешествие.zip'
        archive.save_as(out/'many.zip')
        with ZipFile(out/'many.zip') as z:
            assert z.testzip() is None
            assert set(z.namelist())=={'Лес. Вечер_ 01.jpg','Лес. Вечер_ 01 (2).jpg'},z.namelist()
            for item in z.namelist():
                with Image.open(BytesIO(z.read(item))) as im:im.verify()
        until(p,'!af.saves.writes&&!af.saves.pending.size')
        assert not p.evaluate('af.errorLog')
        pid=p.evaluate('af.project.id')
        p.reload()
        p.locator('#app[data-ready=true]').wait_for(state='attached')
        p.evaluate("""async id=>{window.af=(await import('/src/main.js')).app;
          if(!af.project)await af.openProject(af.projects.find(x=>x.id===id));}""",pid)
        assert p.evaluate('af.photos.map(p=>p.name)')==[title,title]
        assert p.evaluate('af.photos[0].originalName')==before
        print('AirFrames',native,first.inner_text(),'UI, undo, reload and downloads OK')

if __name__=='__main__':
    args=argparse.ArgumentParser()
    args.add_argument('--desktop',action='store_true')
    args.add_argument('--raw')
    cfg=args.parse_args()
    check(cfg.desktop,cfg.raw)

