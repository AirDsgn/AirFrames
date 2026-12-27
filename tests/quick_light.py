"""Exercise the actual DNG import, five-slider batch and WebGL export in each edition."""
import argparse
from base64 import b64decode
from io import BytesIO
from pathlib import Path
from PIL import Image, TiffImagePlugin
from bridgeqa import editor, portable
from field_workflow import attach, click, ready, reload


def dng(path, width, height, maximum, vertical=False):
    # A real one-channel, camera-linear DNG. No JPEG preview is supplied.
    tags=TiffImagePlugin.ImageFileDirectory_v2()
    model='RICOH GR IV Monochrome'
    for k,v in [(254,0),(262,34892),(271,'RICOH IMAGING COMPANY, LTD.'),(272,model),(274,6 if vertical else 1),
                (50706,bytes((1,4,0,0))),(50707,bytes((1,1,0,0))),(50708,model),(50714,128),(50717,16383)]:
        if k in (50706,50707):tags.tagtype[k]=1
        tags[k]=v
    tags[34665]={34855:320,36867:'2026:12:19 14:55:01',37386:TiffImagePlugin.IFDRational(183,10)}
    line=b''.join((128+maximum*i//(width-1)).to_bytes(2,'little') for i in range(width))
    Image.frombytes('I;16',(width,height),line*height).save(path,format='TIFF',tiffinfo=tags)
    return path


def export(p, mode, fmt, comparison=False):
    # Use a fresh OPFS directory. With sharpening off, its radius cannot
    # change any pixel, but a custom value deliberately selects the tile path.
    return p.evaluate("""async ([mode,format,comparison])=>{
        const root=await navigator.storage.getDirectory();
        const dir=await root.getDirectoryHandle(crypto.randomUUID(),{create:true});
        const originals=af.photos.slice(0,2);
        const inputs=originals.map(x=>({...x,state:{...x.state,SharpenRadius:comparison?1.1:1}}));
        const result=await af.exporter.start(inputs,{format,mode,sharp:true,quality:.88,
          metadata:{camera:true,time:'original',gps:false,exif:true,json:true}},true,dir);
        const manifest=await(await dir.getFileHandle('metadata.json')).getFile();
        const {photos}=JSON.parse(await manifest.text());
        const outputs=[];
        for(const r of result.results){
            if(!photos.some(x=>x.relativePath===r.name))throw new Error('Photo missing from manifest: '+r.name);
            const file=await(await dir.getFileHandle(r.name)).getFile();
            const data=await new Promise((resolve,reject)=>{
              const reader=new FileReader();reader.onerror=reject;
              reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(file);
            });
            outputs.push([r.renderPath,data]);
        }
        return outputs;
    }""",[mode,fmt,comparison])


def check(p,out,quick=False,standalone=False):
    out.mkdir(parents=True,exist_ok=True)
    attach(p)
    if p.evaluate('!!af.project'):p.evaluate('()=>af.goHome()')
    p.evaluate("()=>af.createProject('Автоматический свет')")
    if not standalone:
        free=p.evaluate("()=>af.db.profileSpace()")
        assert isinstance(free,int) and free>=0 and free%(16*1024**2)==0,free
    paths=[dng(out/'low.dng',3888,2592,1300),dng(out/'high.dng',960,640,16000,True)]
    untouched=out/'third.jpg'
    Image.new('RGB',(320,240),(186,101,23)).save(untouched)
    # Read the report at the exact point the import indicator is hidden.
    # A slow layout autosave must never expose the previous batch here.
    p.evaluate("""()=>{
        const panel=document.querySelector('#jobs');
        const observer=new MutationObserver(()=>{
            if(!panel.hidden||af.photos.length!==3||af.imports.size)return;
            window.reportWhenHidden=af.lastImport;
            observer.disconnect();
        });
        observer.observe(panel,{attributeFilter:['hidden']});
    }""")
    p.locator('#files').set_input_files([*paths,untouched])
    ready(p,'af.photos.length===3&&!af.imports.size||af.errorLog.length',100)
    assert not p.evaluate('af.errorLog'),p.evaluate('af.errorLog')
    report=p.evaluate('window.reportWhenHidden')
    assert report and report['count']==3 and report['time']>0 and report['fps']>0,report
    assert p.evaluate('af.lastImport')==report
    assert p.evaluate('af.photos.slice(0,2).every(x=>x.thumb.type==="image/jpeg")')
    assert p.evaluate('af.photos[2].thumb.type==="image/webp"')
    assert p.evaluate('af.photos.every(x=>x.lightMeter.ev.length===9&&x.lightMeter.key==="full")')
    assert p.evaluate("""async()=>{
        for(const [i,x] of af.photos.entries()){
            const spec=x.meta.proxy;
            const file=af.db.proxies?await(await af.db.proxies.getFileHandle(x.id)).getFile():
                await af.db.binary('linear',x.id);
            if(spec.format!==(i<2?'r32f':'rgba32f')||file.size!==spec.w*spec.h*(i<2?4:16))return false;
        }
        return true;
    }""")
    p.evaluate("""()=>{
        for(const [i,x] of af.photos.entries())x.state={...x.state,Contrast2012:[21,-11,7][i],
          Exposure2012:.42,Highlights2012:-21,Shadows2012:19,Whites2012:-15,Blacks2012:12};
        af.storePhotos(af.photos);
        window.original=af.photos.map(p=>structuredClone(p.state));
        af.select(af.photos.slice(0,2).map(x=>x.id));
        af.board.fit();
    }""")
    ready(p,'!!af.inspector.hist')
    click(p,'batch-light')
    ready(p,'!!af.lastAutoLight')
    metrics=p.evaluate('af.lastAutoLight')
    assert metrics['count']==metrics['cached']==metrics['changed']==2 and not metrics['skipped'],metrics
    assert p.evaluate("""()=>{
        const keys=['Exposure2012','Highlights2012','Shadows2012','Whites2012','Blacks2012'];
        window.adjusted=af.photos.map(x=>structuredClone(x.state));
        return adjusted[0].Exposure2012>0&&adjusted[1].Exposure2012<0&&
          adjusted.every((s,i)=>Object.keys(s).every(k=>i<2&&keys.includes(k)||
              JSON.stringify(s[k])===JSON.stringify(original[i][k])))&&
          keys.every(k=>+document.getElementById('range-'+k).value===adjusted[0][k]);
    }""")
    click(p,'undo')
    assert p.evaluate('JSON.stringify(original)===JSON.stringify(af.photos.map(x=>x.state))')
    click(p,'redo')
    assert p.evaluate('JSON.stringify(adjusted)===JSON.stringify(af.photos.map(x=>x.state))')
    click(p,'auto-light')
    ready(p,'af.lastAutoLight.changed===0')
    assert p.evaluate('af.history.past.at(-1).rows.length===2')
    ready(p,'!af.dirtyThumbs.size&&!af.pendingThumbs.size',60)
    p.mouse.move(3,5)
    p.screenshot(path=out/'auto-light.png',animations='disabled')
    if not quick:
        # Simulate an older catalog without readings. Its ungraded linear
        # preview can be metered again even without access to the original.
        p.evaluate("""async()=>{
            for(const photo of af.photos)delete photo.lightMeter;
            af.storePhotos(af.photos);await af.saves.flush();
        }""")
        expected=p.evaluate('adjusted')
        reload(p)
        assert p.evaluate('af.photos.map(x=>x.state)')==expected
        p.evaluate("af.select(af.photos.slice(0,2).map(x=>x.id))")
        click(p,'auto-light')
        ready(p,'af.lastAutoLight?.cached===0&&!af.autoJob',60)
        assert p.evaluate('af.lastAutoLight.changed===0&&af.lastAutoLight.skipped===0')
        assert p.evaluate('af.photos.slice(0,2).every(x=>x.lightMeter.key==="full")')
        p.evaluate("""()=>{
            af.photos[0].state.crop={...af.photos[0].state.crop,x:0,w:.5};
            window.oldLight=structuredClone(af.photos[0].state);
        }""")
        assert p.evaluate("""async()=>{
            const work=af.action('auto-light');
            af.autoJob.cancel();
            await work;
            return !af.autoJob&&JSON.stringify(oldLight)===JSON.stringify(af.photos[0].state);
        }""")
        p.evaluate("()=>af.action('auto-light')")
        assert p.evaluate("""af.lastAutoLight.cached===1&&af.photos[0].lightMeter.key!=='full'&&
          af.photos[0].state.crop.w===.5&&af.photos[0].state.Exposure2012>oldLight.Exposure2012""")
        p.evaluate("s=>af.photos.forEach((x,i)=>x.state=s[i])",expected)
    for mode,fmt in [('long','jpeg')]+([] if quick else [('long','webp')]):
        fast=export(p,mode,fmt)
        baseline=None if quick else export(p,mode,fmt,True)
        assert len(fast)==2 and (quick or len(baseline)==2)
        for i,(path,content) in enumerate(fast):
            assert path=='dng-light-mono',path
            raw=b64decode(content,validate=True)
            image=Image.open(BytesIO(raw))
            assert image.size==[(1920,1280),(1280,1920)][i]
            assert image.format==fmt.upper()
            meta=image.getexif()
            assert meta[272]=='RICOH GR IV Monochrome' and meta[274]==1 and 34853 not in meta
            assert meta.get_ifd(34665)[36867]=='2026:12:19 14:55:01'
            assert image.convert('L').getextrema()[1]>110
            if baseline:
                slow,encoded=baseline[i]
                assert not slow.startswith('dng-light-')
                reference=Image.open(BytesIO(b64decode(encoded)))
                assert reference.convert('RGB').tobytes()==image.convert('RGB').tobytes()
    # Check the real diagnostic even in offline HTML and in WebView2.
    # A read-only export test must never change the slider / crop history.
    p.evaluate("()=>{af.select([af.photos[0].id]);window.beforeProbe=JSON.stringify(af.photos.map(x=>x.state))}")
    p.evaluate("af.action('performance')")
    ready(p,"document.getElementById('dngEngine')?.disabled===false")
    assert p.locator('#speedData').count()==1 and p.evaluate("af.exportReport.frames===2")
    direct=p.evaluate('af.exportReport.direct')
    assert direct in (0,1,2) and (not standalone or direct==0)
    if p.evaluate("window.airDesktop?.edition==='intel155h'"):
        assert p.locator('#dialog').get_by_text('155H Exclusive Edition').count()==1
        assert p.locator('#speedCard').get_by_text('свободно',exact=False).count()==1
    p.locator('#dialog').screenshot(path=out/'performance.png',animations='disabled')
    # At laptop display scales the docked footer must not obscure the
    # diagnostic buttons. Check both the compact and split layouts.
    viewport=p.viewport_size
    if viewport:
        try:
            for width,height in [(1366,768),(1200,644)]:
                p.set_viewport_size({'width':width,'height':height})
                ready(p,f'innerWidth==={width}&&innerHeight==={height}',10)
                assert p.evaluate("""()=>{
                    const panel=document.querySelector('#dialog .modal-content');
                    const bounds=panel.getBoundingClientRect();
                    const buttons=document.querySelector('.speed-test-actions').getBoundingClientRect();
                    return panel.scrollWidth<=panel.clientWidth&&buttons.top>=bounds.top&&
                      buttons.bottom+4<=bounds.bottom&&buttons.right<=bounds.right;
                }""")
        finally:
            p.set_viewport_size(viewport)
    p.locator('#speedDetails').click()
    assert p.locator('#speedDetails').get_attribute('aria-expanded')=='true'
    p.locator('#dngEngine').select_option('compatible')
    assert p.evaluate("af.prefs.dngEngine==='compatible'")
    p.locator('#dngEngine').select_option('auto')
    p.locator('[data-action="test-selected"]').click()
    ready(p,"document.querySelector('#speedResult p')?.textContent.includes('Монохромный')",90)
    assert p.evaluate("JSON.stringify(af.photos.map(x=>x.state))===beforeProbe&&af.prefs.dngEngine==='auto'")
    p.keyboard.press('Escape')
    ready(p,"!document.getElementById('dialog').open")
    print('PASS performance panel, DNG probe, no catalog mutation, direct reads',direct,flush=True)
    if not quick:
        # A user can cancel immediately, even during the memory query.
        assert p.evaluate("""async()=>{
            const x=af.photos[2];
            af.select([x.id]);
            delete x.lightMeter;
            const before=JSON.stringify(x.state);
            const task=af.action('auto-light');
            const job=af.autoJob;
            if(!job)return false;
            job.cancel();
            await task;
            return !af.autoJob&&!af.imports.has(job.id)&&!x.lightMeter&&JSON.stringify(x.state)===before;
        }""")
        # The first click remeasures an old display-referred source. A
        # manual edit made in flight wins, even with a different selection.
        assert p.evaluate("""async()=>{
            const x=af.photos[2];
            af.select([x.id]);
            delete x.lightMeter;
            const job=af.action('auto-light');
            af.adjust({Exposure2012:1.27});
            await job;
            return af.lastAutoLight.skipped===1&&x.state.Exposure2012===1.27;
        }""")
        assert p.evaluate("""async()=>{
            const x=af.photos[2];
            const first=structuredClone(af.photos[0].state);
            await af.action('auto-light');
            return af.lastAutoLight.count===1&&af.lastAutoLight.changed===1&&
              x.state.Exposure2012!==1.27&&x.state.Contrast2012===7&&
              JSON.stringify(af.photos[0].state)===JSON.stringify(first);
        }""")
        # A linked frame may have a provisional white while the inspector
        # displays another photo. Resolve the original with a custom tint.
        assert p.evaluate("""async()=>{
            const [first,x]=af.photos;
            af.select([first.id,x.id],first.id);
            const provisional=x.meta.kelvin===5200?6500:5200;
            x.meta={...x.meta,previewOnly:true,proxy:null,kelvin:provisional};
            x.state={...x.state,Temperature:provisional,Tint:7,Exposure2012:1.27};
            delete x.lightMeter;
            await af.action('auto-light');
            const m=x.lightMeter;
            if(af.lastAutoLight.skipped||!m?.catalogKey||m.key===m.catalogKey||
               x.state.Tint!==7||x.state.Exposure2012===1.27)return false;
            await af.action('auto-light');
            return af.lastAutoLight.cached===2&&af.lastAutoLight.changed===0;
        }""")
    assert not p.evaluate('af.errorLog'),p.evaluate('af.errorLog')
    print('PASS DNG, exposure direction, five keys only, batch undo/redo, idempotence, EXIF, rotated output',metrics,flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('out',type=Path)
    parser.add_argument('--native',action='store_true')
    parser.add_argument('--html',type=Path)
    opts=parser.parse_args()
    with portable(opts.html) if opts.html else editor(opts.native) as page:
        check(page,opts.out,standalone=bool(opts.html))
