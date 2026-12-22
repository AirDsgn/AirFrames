"""No WebGL: real imports and geotagged metadata. Restore the same catalog with GL."""
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import argparse
import hashlib
import json
import os

from bridgeqa import editor, portable
from field_workflow import attach, click, fixtures, ready, reload
from linked_scale import template
from monochrome import make_dng
from metadata_export import download, tags
from metadata_schema import validate


def saved_files(page):
    return page.evaluate("""async()=>{
      await af.saves.flush();
      const digests=[];
      for(const p of af.photos){
        const file=await af.db.original(p.id);
        const buf=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
        digests.push(Array.from(new Uint8Array(buf),b=>b.toString(16).padStart(2,'0')).join(''));
      }
      return digests.sort();
    }""")


def restricted_folder(p, out):
    """A real Chromium security rejection must leave the export, scope and GPS intact."""
    if not p.evaluate("typeof showDirectoryPicker==='function'"):
        return
    click(p,'full-export')
    p.locator('#title3D').fill('With permission')
    p.locator('#scope3D').select_option('all')
    p.locator('#gps3D').check()
    p.locator('#destination3D').select_option('folder')
    # No API stubs or changes to browser permissions. Request a folder only
    # when transient user activation has expired. No file dialog can open.
    result=p.evaluate("""async()=>{
      const form=document.querySelector('#packageForm');
      const limit=performance.now()+12000;
      while(navigator.userActivation.isActive){
        if(performance.now()>limit)throw Error('User activation did not expire');
        await new Promise(r=>setTimeout(r,100));
      }
      form.requestSubmit();
      while(af.exporter.choosing){
        if(performance.now()>limit)throw Error('Picker did not settle');
        await new Promise(r=>setTimeout(r,50));
      }
      return [form.isConnected,af.exporter.busy,form.querySelector('[role=alert]')?.textContent];
    }""")
    assert result[:2]==[True,False] and 'запись в папку' in (result[2] or ''),result
    assert p.locator('#gps3D').is_checked() and p.locator('#scope3D').input_value()=='all'
    assert p.locator('#title3D').input_value()=='With permission'
    assert p.locator('#destination3D').input_value()=='zip' and not p.locator('#disk3D').is_checked()
    with p.expect_download(timeout=15000) as event:
        p.locator('#begin3D').click()
    event.value.save_as(out/'retry.zip')
    validate(out/'retry.zip')
    with ZipFile(out/'retry.zip') as z:
        meta=json.loads(z.read('With permission/metadata.json'))
        assert meta['geolocationIncluded'] and meta['photoCount']==7
    print('PASS real folder denial, scope, package title, GPS opt-in and explicit ZIP retry')


def catalog(p, root, out, *, check_picker):
    attach(p)
    assert not p.evaluate("!!new OffscreenCanvas(1,1).getContext('webgl2')")
    make_dng(root/'wide.dng','RICOH GR IV Monochrome',False)
    make_dng(root/'detail.dng','PENTAX K-3 Mark III Monochrome',True)
    files=[root/k for k in ['W-001.jpg','wide.dng','detail.dng','Photo.tif','Zoom.png','Photo.webp']]
    files.append(template(out,0))  # A DNG with a real embedded contact image.
    digest=sorted(hashlib.sha256(f.read_bytes()).hexdigest() for f in files)
    p.locator('#files').set_input_files(files)
    ready(p,"af.project&&!af.imports.size&&(af.photos.length===7||af.errorLog.length)")
    assert p.evaluate('af.catalogOnly&&!af.errorLog.length'),p.evaluate('af.errorLog')
    assert saved_files(p)==digest
    assert p.evaluate("""['W-001','Zoom','Photo.webp','model-0'].every(name=>shot(name).thumb?.size>0)
        &&shot('model-0').meta.previewOnly&&shot('model-0').meta.width===192
        &&shot('detail').meta.linearBits===16&&shot('detail').meta.focal===77
        &&!shot('detail').thumb&&shot('detail').meta.width===640
        &&shot('wide').meta.focal===18.3&&shot('wide').meta.width===960""")
    assert not p.locator('#quickExport').is_visible()
    p.evaluate("()=>af.select([shot('detail').id])")
    assert '77mm' in p.locator('#inspector .shot-info').inner_text()
    assert not p.locator('.ins-nav').count()
    p.keyboard.press('c')
    assert not p.evaluate('!!af.inspector.cropDraft')
    p.keyboard.press('4')
    p.keyboard.press('Space')
    assert p.locator('#dialog .shot-info').is_visible()
    p.keyboard.press('Escape')
    p.evaluate("()=>af.survey.change({clocks:{'pentax-k-3-mark-iii-monochrome':{seconds:-37}}},'Часы')")
    p.locator('#tracksInput').set_input_files(root/'walk-1.1.gpx')
    ready(p,"af.survey.tracks.length===1&&!af.imports.size")
    p.keyboard.press('Escape')
    text=p.locator('#inspector .shot-info').inner_text()
    assert 'GPX' in text and '14:55:01' in text and '14:55:38' in text,text
    p.screenshot(path=out/'catalog.png')
    pid=p.evaluate('af.project.id')
    ids=p.evaluate('af.photos.map(p=>p.id)')
    reload(p)
    assert p.evaluate("af.catalogOnly&&shot('detail').rating===4&&af.survey.tracks.length===1")
    assert saved_files(p)==digest
    for gps in (False, True):
        target=out/('geotagged.zip' if gps else 'public.zip')
        click(p,'full-export')
        only=p.locator('#onlyJson')
        assert only.is_checked() and only.is_disabled() and not p.locator('#gps3D').is_checked()
        p.locator('#gps3D').set_checked(gps)
        p.locator('#title3D').fill('Walk')
        with p.expect_download(timeout=15000) as f:
            p.locator('#begin3D').click()
        f.value.save_as(target)
        validate(target)
        with ZipFile(target) as z:
            assert set(z.namelist())=={'Walk/'+x+'.json' for x in ['metadata','cameras','groups']}
            data=json.loads(z.read('Walk/metadata.json'))
            assert len(data['photos'])==len(ids) and set(ids)=={x['id'] for x in data['photos']}
            detail=next(x for x in data['photos'] if x['originalFileName']=='detail.dng')
            assert detail['clockOffsetSeconds']==-37 and detail['exportedWidth']==640
            assert detail['gpsSource']==('gpx-interpolated' if gps else None)
    assert not p.evaluate('af.errorLog')
    if check_picker:
        restricted_folder(p,out)
    print('PASS GPU and software rasterizer disabled, 7 originals, embedded and absent previews, clock, GPX, public/private JSON')
    return pid, ids, digest


def resume(p,profile,out,previous):
    pid, ids, digest=previous
    url=p.url
    kind=p.context.browser.browser_type
    p.context.close()
    # The launcher stays alive on the same port. Reopen the profile with
    # graphics enabled. No storage injection or application flag override.
    ctx=kind.launch_persistent_context(user_data_dir=profile,executable_path=os.getenv('CHROMIUM'),
        args=['--enable-unsafe-swiftshader','--disable-background-networking','--disable-dev-shm-usage'],
        headless=True,viewport={'width':1366,'height':768},locale='ru-RU',accept_downloads=True)
    try:
        page=ctx.new_page()
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto(url,wait_until='domcontentloaded')
        attach(page)
        assert page.evaluate("af.project.id")==pid
        assert page.evaluate("!af.catalogOnly&&shot('detail').rating===4")
        assert page.evaluate("af.photos.map(p=>p.id)")==ids
        ready(page,"af.photos.every(x=>x.thumb&&x.thumbRevision===x.revision)",120)
        page.evaluate("()=>af.openDetail(shot('detail').id)")
        ready(page,'af.drawn===af.renderId&&af.active.meta.linearBits===16',90)
        assert page.locator('.ins-nav').is_visible()
        page.screenshot(path=out/'restored.png')
        image=download(page,out/'resumed.jpg',"""()=>af.exporter.start([af.active],
            {format:'jpeg',mode:'full',quality:.95,single:true,metadata:{gps:true,time:'corrected'}})""")
        m=tags(image)
        assert m['ExifTool:Validate']=='0 0 0' and m['ExifIFD:DateTimeOriginal']=='2026:12:19 14:55:01'
        assert m['ExifIFD:FocalLength']==77 and m['IFD0:Orientation']==1 and 'GPS:GPSLatitude' in m
        assert saved_files(page)==digest
        assert not errors and not page.evaluate('af.errorLog'),(errors,page.evaluate('af.errorLog'))
        print('PASS same disk profile, camera originals and ratings, rebuilt thumbnails, rendered DNG -> JPEG + EXIF')
    finally:
        ctx.close()


if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('out',type=Path)
    ap.add_argument('--native',action='store_true')
    ap.add_argument('--html',type=Path)
    opts=ap.parse_args()
    with TemporaryDirectory(prefix='airframes-no-gl-') as profile:
        ctx=portable(opts.html,webgl=False) if opts.html else editor(opts.native,profile=profile,webgl=False)
        with ctx as p:
            web=not opts.native and not opts.html
            record=catalog(p,fixtures(opts.out/'fixtures'),opts.out,check_picker=web)
            if web:resume(p,profile,opts.out,record)
