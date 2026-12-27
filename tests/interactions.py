"""Real browser scenarios covering catalog, development, model import and recovery."""
from session import *
import sys,shutil,hashlib,tempfile,traceback
from collections import Counter

folder=Path(sys.argv[1]).resolve()
arw=Path(sys.argv[2]).resolve()
model=Path(__file__).resolve().parent.parent/'wasm'/'airframes-s.onnx'
out=Path('screens/interactions')
out.mkdir(parents=True,exist_ok=True)
data={'passed':[]}

def chk(label,ok,extra=None):
    assert ok,(label,extra)
    print('PASS',label,flush=True)
    data['passed'].append(label)

def snap(name):
    p.mouse.move(4,4)
    p.wait_for_timeout(180)
    p.screenshot(path=out/(name+'.png'))

def pt(sel,x=.5,y=.5):
    node=p.locator(sel).first if isinstance(sel,str) else sel
    r=node.bounding_box()
    assert r,sel
    return (r['x']+r['width']*x,r['y']+r['height']*y)

def drag(a,b,n=6):
    p.mouse.move(*a);p.mouse.down();p.mouse.move(*b,steps=n);p.mouse.up()

def move(a,dx,dy,n=6):
    drag(a,(a[0]+dx,a[1]+dy),n)

def paint_wait():
    p.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')

def select(name):
    idx=p.evaluate("name=>af.photos.findIndex(f=>f.name===name)",name)
    assert idx>=0,name
    row=p.locator('.cat-photo').nth(idx)
    row.click()
    p.wait_for_function('name=>af.active?.name===name',arg=name)
    wait_render(p,True)

def name_item(text):
    p.locator('#nameField').fill(text)
    p.locator('#nameField').press('Enter')
    p.wait_for_selector('#dialog',state='hidden')

def section(key):
    sel='details[data-section="'+key+'"]'
    el=p.locator(sel)
    if not el.evaluate('el=>el.open'):el.locator('summary').click()
    el.evaluate('el=>el.scrollIntoView({block:"start"})')
    paint_wait()

def hash_canvas(sel='#liveDetail'):
    return p.locator(sel).evaluate("""async canvas=> {
      const data=new TextEncoder().encode(canvas.toDataURL("image/png"));
      return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data))).map(x=>x.toString(16).padStart(2,'0')).join('');
    }""")

def unique():
    ids=p.evaluate("Array.from(document.querySelectorAll('[id]'),e=>e.id)")
    dup=[k for k,c in Counter(ids).items() if c>1]
    chk('unique IDs '+p.evaluate("document.querySelector('#dialogTitle')?.textContent||af.page"),not dup,dup)

def drag_files(paths):
    # A real DataTransfer with file bytes, no interception of app functions.
    files=[dict(name=path.name,mime='image/webp' if path.suffix=='.webp' else 'image/jpeg',raw=list(path.read_bytes())) for path in paths]
    p.evaluate("""files=>{
        const dt=new DataTransfer();
        files.forEach(f=>dt.items.add(new File([new Uint8Array(f.raw)],f.name,{type:f.mime})))
        const area=document.querySelector('#board');
        for(const type of ['dragenter','dragover','drop']) area.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt}));
    }""",files)
    p.wait_for_function('()=>!af.imports.size&&af.photos.length===6')

def index():
    chk('home without cloud',not p.locator('#saved').count())
    action(p,'settings')
    p.locator('[data-pref=dots]').uncheck()
    p.locator('#wheelSpeed').press('ArrowRight')
    p.wait_for_selector('#usage:not(:empty)')
    snap('preferences')
    action(p,'close-dialog')
    action(p,'help')
    snap('help')
    action(p,'close-dialog')
    with tempfile.TemporaryDirectory() as tmp:
        dir=Path(tmp)/'Съёмка 01'
        sub=dir/'день 2'
        sub.mkdir(parents=True)
        for f in [folder/'range.dng',folder/'noisy.dng',folder/'precision.png',arw]:
            shutil.copyfile(f,(dir if f.suffix=='.dng' else sub)/f.name)
        (dir/'info.txt').write_text('session')
        p.locator('#directory').set_input_files(str(dir))
        p.wait_for_function('()=>af.project&&!af.imports.size&&af.photos.length===4',timeout=60000)
    chk('folder with nested files and mixed formats',p.evaluate("af.project.name==='Съёмка 01' && af.project.count===4"))
    drag_files([folder/'gradient.jpg',folder/'gradient.webp'])
    chk('drop JPG and WebP',p.evaluate("af.photos.length===6&&af.photos.slice(-2).every(p=>p.meta.bits===8)"))
    chk('preferences took effect',p.evaluate('af.prefs.wheelSpeed===105&&document.querySelector("#paper").classList.contains("no-dots")'))
    action(p,'project-options');action(p,'settings')
    p.locator('[data-pref=dots]').check()
    action(p,'close-dialog')
    action(p,'board-align')
    saved(p);paint_wait()
    proof=p.evaluate("""async()=>{
      const profiles=[];
      for(const photo of af.photos){
        const file=await af.db.original(photo.id);
        const sha256=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await file.arrayBuffer()))).map(x=>x.toString(16).padStart(2,'0')).join('');
        const proxy=await (await af.db.proxies.getFileHandle(photo.id)).getFile();
        const floats=new Float32Array(await proxy.arrayBuffer());
        const stride={rgba32f:4,rgb32f:3,r32f:1}[photo.meta.proxy.format];
        let peak=0,above=0;
        for(let i=0;i<floats.length;i+=stride){
          let v=stride===1?floats[i]:Math.max(floats[i],floats[i+1],floats[i+2]);
          peak=Math.max(peak,v);if(v>1)above++;
        }
        profiles.push({name:photo.name,meta:photo.meta,sha256,peak,above,bytes:proxy.size});
      }
      return profiles;
    }""")
    data['storage']=proof
    for v in proof:
        spec=v['meta']['proxy']
        channels={'rgba32f':4,'rgb32f':3,'r32f':1}[spec['format']]
        assert v['bytes']==spec['w']*spec['h']*channels*4,v
        src=arw if v['name']==arw.name else folder/v['name']
        assert hashlib.sha256(src.read_bytes()).hexdigest()==v['sha256']
        if v['name'] in ['range.dng',arw.name]:assert v['above']>100,v
    chk('OPFS originals SHA-256 and linear float32 caches',len(proof)==6)
    sony=next(v for v in proof if v['name']==arw.name)
    print('Sony embedded preview bytes',sony['meta'].get('previewBytes',0),flush=True)
    chk('correct EXIF',sony['meta']['model']=='ZV-E1' and sony['meta']['iso']==320 and sony['meta']['focal']==35)
    chk('autosave tooltip',p.locator('#saved').get_attribute('aria-label')=='Все изменения сохраняются автоматически')
    unique()
    snap('folder')

def board():
    # Drag from empty space into the first card without touching the floating tools.
    first=p.locator('.photo-card').first
    r=first.bounding_box()
    drag((r['x']-11,r['y']+r['height']*.48),(r['x']+r['width']*.36,r['y']+r['height']*.8))
    chk('marquee',p.evaluate('af.selection.size===1'))
    paint_wait()
    cards=p.locator('.photo-card')
    cards.nth(1).click(modifiers=['Shift'])
    # The inspector now clips the far right of the board. Click the
    # exposed part of the third card rather than its covered centre.
    third=cards.nth(2).locator('.card-image')
    x,y=pt(third,.07,.5)
    assert p.evaluate("([x,y])=>document.elementFromPoint(x,y).closest('.photo-card')===document.querySelectorAll('.photo-card')[2]",[x,y])
    p.keyboard.down('Control')
    p.mouse.click(x,y)
    chk('Ctrl and Shift multiselect',p.evaluate('af.selection.size===3'))
    p.mouse.click(x,y);p.keyboard.up('Control')
    chk('remove from selection',p.evaluate('af.selection.size===2'))
    chk('no implicit scrolling of the board',p.evaluate('!af.board.root.scrollLeft&&!af.board.root.scrollTop'))
    old=p.evaluate('af.photos.map(p=>[p.x,p.y])')
    move(pt(first),24,-10)
    after=p.evaluate('af.photos.map(p=>[p.x,p.y])')
    chk('group move',old[:2]!=after[:2] and old[2:]==after[2:] and abs((after[0][0]-old[0][0])-(after[1][0]-old[1][0]))<1e-6)
    p.keyboard.press('Control+z')
    chk('undo group move',p.evaluate('af.photos.map(p=>[p.x,p.y])')==old)
    p.keyboard.press('Control+Shift+z')
    chk('redo group move',p.evaluate('af.photos.map(p=>[p.x,p.y])')==after)
    action(p,'board-align')
    z=p.evaluate('af.project.view.z')
    p.keyboard.press('f');paint_wait()
    chk('zoom to selection',p.evaluate('af.project.view.z')>z)
    action(p,'board-hand')
    v=p.evaluate('af.project.view.x')
    move(pt('#board'),-34,19)
    chk('hand pan',abs(p.evaluate('af.project.view.x')-v+34)<.25)
    action(p,'board-select')
    p.keyboard.press('p');p.keyboard.press('4')
    chk('flag and rate selection',p.evaluate('af.selected.length===2&&af.selected.every(q=>q.flag===1&&q.rating===4)'))
    action(p,'rail-new');name_item('Для альбома')
    chk('create and assign collection',p.evaluate('af.selected.every(q=>q.collections[0]===af.project.collections[0].id)'))
    p.locator('#filters .cat-item').last.hover()
    action(p,'rail-more');action(p,'rail-name');name_item('Отбор · печать')
    chk('rename collection',p.evaluate("af.project.collections[0].name==='Отбор · печать'"))
    p.locator('#filters .cat-item').last.locator('[data-action=rail-filter]').click()
    chk('filter collection',p.locator('.photo-card:visible').count()==2)
    p.locator('#filters [data-folder=no] [data-action=rail-filter]').click()
    chk('empty flag filter',p.locator('#boardFiltered').is_visible() and not p.locator('.photo-card:visible').count())
    snap('empty-filter')
    action(p,'clear-filter','#boardFiltered')
    action(p,'rail-search','#catalog')
    p.locator('#findPhoto').fill(arw.name)
    chk('search by name',p.locator('.cat-photo').count()==1)
    p.locator('#findPhoto').press('Escape')
    p.wait_for_function('()=>document.querySelectorAll(".cat-photo").length===6')
    action(p,'filter')
    p.locator('[data-filter=stars]').select_option('4')
    p.keyboard.press('Escape')
    chk('rating filter',p.locator('.photo-card:visible').count()==2)
    action(p,'clear-filter','#boardTools')
    p.keyboard.press('Escape')
    action(p,'board-align')
    paint_wait()
    p.locator('.photo-card[aria-label="noisy.dng"]').dblclick(delay=44)
    p.wait_for_selector('#app[data-page="detail"]',timeout=5200)
    wait_render(p)
    chk('double-click after inspector reflow',p.evaluate("af.active.name==='noisy.dng'"))
    p.keyboard.press('Escape')
    paint_wait()
    chk('Esc to board',p.evaluate("af.page==='board'"))
    select('gradient.jpg')
    before=hash_canvas('.primary-selection canvas')
    p.locator('#range-Exposure2012').press('ArrowRight')
    wait_render(p)
    chk('real-time on board and native keyboard step',p.evaluate('af.active.state.Exposure2012===0.01') and before!=hash_canvas('.primary-selection canvas'))
    p.keyboard.press('Control+z')
    chk('undo while slider has focus',p.evaluate('af.active.state.Exposure2012===0'))
    p.keyboard.press('Space')
    wait_render(p,True)
    chk('Space to detail',p.evaluate("af.page==='detail'"))

def development():
    base=hash_canvas()
    section('wb')
    action(p,'i-pick')
    p.mouse.click(*pt('#photoView',.59,.48))
    p.wait_for_function('()=>!!af.active.state.neutral',timeout=18000)
    wait_render(p)
    data['pipette']=p.evaluate('af.active.state.neutral')
    chk('Bradford pipette',base!=hash_canvas() and not p.evaluate('af.picking'))
    action(p,'i-wb')
    wait_render(p)
    chk('white balance reset',hash_canvas()==base and not p.evaluate('af.active.state.neutral'))
    section('tone')
    field=p.locator('input[data-value=Exposure2012]')
    field.fill('0,46')
    field.press('Enter')
    wait_render(p)
    edit=hash_canvas()
    chk('Russian decimal input',p.evaluate('af.active.state.Exposure2012===.46') and edit!=base)
    p.keyboard.down('Backslash');wait_render(p)
    chk('before key hold',hash_canvas()==base)
    p.keyboard.up('Backslash');wait_render(p)
    chk('release restores edit',hash_canvas()==edit)
    action(p,'compare');wait_render(p)
    move(pt('#compareHandle'),72,0)
    wait_render(p)
    chk('draggable split comparison',p.evaluate('af.detail.split>.55') and hash_canvas() not in (edit,base))
    action(p,'compare')
    action(p,'zoom-200');paint_wait()
    old=p.evaluate('af.detail.tx')
    move(pt('#viewport'),-68,-22)
    wait_render(p)
    chk('200% and pan',p.evaluate('af.detail.scale===2') and old!=p.evaluate('af.detail.tx'))
    action(p,'detail-fit')
    action(p,'i-clip-1')
    action(p,'i-clip-2')
    wait_render(p)
    chk('histogram warning overlays',p.evaluate('af.inspector.warn===3') and hash_canvas()!=edit and int(p.locator('#hist').get_attribute('data-samples'))>0)
    action(p,'i-clip-1');action(p,'i-clip-2')
    section('curve')
    for ch,channel in enumerate(['','Red','Green','Blue']):
        p.locator('[data-channel="%d"]'%ch).click()
        graph=p.locator('.curve-graph')
        graph.evaluate("el=>el.scrollIntoView({block:'center'})")
        move(pt(graph,.42,.48),27,-18,5)
        val=p.evaluate('k=>af.active.state[k]','ToneCurvePV2012'+channel)
        assert len(val)==3 and 105<val[1][0]<162 and val[1][1]>130,val
        graph.press('ArrowUp')
        assert p.evaluate('k=>af.active.state[k][1][1]','ToneCurvePV2012'+channel)==val[1][1]+1
        graph.press('Delete')
        assert p.evaluate('k=>af.active.state[k].length','ToneCurvePV2012'+channel)==2
        p.locator('.curve-graph').click(position=dict(x=68+ch*31,y=72+ch*14))
    chk('four point curves, drag, keyboard, delete',p.evaluate("['','Red','Green','Blue'].every(k=>af.active.state['ToneCurvePV2012'+k].length===3)"))
    action(p,'parametric')
    slider(p,'ParametricLights',51)
    slider(p,'ParametricMidtoneSplit',43)
    slider(p,'ParametricShadowSplit',70)
    wait_render(p)
    chk('parametric curve with clamped bands',p.evaluate('af.active.state.ParametricShadowSplit===42') and hash_canvas()!=edit)
    snap('parametric-curve')
    section('mixer')
    for tab,k in enumerate(['HueAdjustment','SaturationAdjustment','LuminanceAdjustment']):
        action(p,'i-mix-'+str(tab))
        slider(p,k+'Orange',[24,-35,42][tab])
    chk('HSL values retained across tabs',p.evaluate("['HueAdjustment','SaturationAdjustment','LuminanceAdjustment'].every(k=>af.active.state[k+'Orange']!==0)"))
    action(p,'i-mono')
    slider(p,'GrayMixerGreen',37)
    wait_render(p)
    chk('BW mixer live mode',p.evaluate("af.active.state.ConvertToGrayscale&&af.active.state.GrayMixerGreen===37"))
    action(p,'i-color')
    section('grade')
    for i in range(3):
        move(pt('[data-wheel="%d"]'%i),20-16*i,-13+4*i)
    wait_render(p)
    chk('3-way wheels',p.evaluate('af.active.state.SplitToningShadowSaturation>0&&af.active.state.ColorGradeMidtoneSat>0&&af.active.state.SplitToningHighlightSaturation>0'))
    snap('color-wheels')
    p.keyboard.press('Control+c')
    p.locator('[data-group=color] > .row .copy-fold').click()
    action(p,'none')
    p.locator('[data-subset=mixer0]').check()
    block=p.locator('.copy-sub:has([data-subset=mixer0])')
    block.locator('.copy-fold').click()
    p.locator('input[data-key=HueAdjustmentRed]').uncheck()
    chk('nested partial color transfer',p.locator('[data-key]:checked').count()==7 and p.locator('[data-subset=mixer0]').evaluate('x=>x.indeterminate'))
    snap('selective-copy')
    action(p,'confirm-transfer')
    action(p,'detail-next')
    wait_render(p)
    p.keyboard.press('Control+v');action(p,'confirm-transfer')
    chk('paste only selected channels',p.evaluate("af.active.state.HueAdjustmentOrange===24&&af.active.state.SaturationAdjustmentOrange===0&&af.active.state.Exposure2012===0"))
    action(p,'detail-prev')
    wait_render(p)
    action(p,'reset');wait_render(p)
    chk('reset current frame',base==hash_canvas())
    p.keyboard.press('c');paint_wait()
    move(pt('[data-handle=se]'),-88,-48)
    chk('free crop handles',p.evaluate('af.inspector.crop.w<.99&&af.inspector.crop.h<.99'))
    chk('crop preview does not mutate the catalog',p.evaluate('af.active.state.crop.w===1&&af.active.state.crop.h===1'))
    for ratio in ['1:1','4:5','3:2','16:9','9:16']:
        p.locator('#aspect').select_option(ratio)
        paint_wait()
        xy=p.locator('#cropLayer').bounding_box()
        x,y=map(int,ratio.split(':'))
        assert abs(xy['width']/xy['height']-x/y)<.008,(xy,ratio)
    move(pt('[data-handle=se]'),-23,-41)
    c=p.evaluate('af.inspector.crop')
    move(pt('#cropLayer'),14,7)
    chk('five aspect ratios and draggable thirds',p.evaluate('af.inspector.crop')!=c and p.locator('.thirds').is_visible())
    action(p,'i-right');action(p,'i-flipX');action(p,'i-flipY')
    p.locator('#angleNum').fill('-14.2')
    p.locator('#angleNum').press('Tab')
    action(p,'i-done')
    wait_render(p)
    c=p.evaluate('af.active.state.crop')
    data['crop']=c
    chk('angle, quarter turn, both flips',c['turn']==1 and c['angle']==-14.2 and c['flipX'] and c['flipY'] and hash_canvas()!=base,c)
    p.keyboard.press('Escape')
    paint_wait()
    select('noisy.dng')
    p.keyboard.press('Space')
    wait_render(p,True)

def xmp():
    text="""<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:UUID="test-custom-style" crs:Exposure2012="-0.33" crs:Vibrance="+14">
       <crs:Name>Полдень</crs:Name><crs:ToneCurvePV2012Red><rdf:Seq><rdf:li>0, 0</rdf:li><rdf:li>120, 131</rdf:li><rdf:li>255, 255</rdf:li></rdf:Seq></crs:ToneCurvePV2012Red>
      </rdf:Description></rdf:RDF></x:xmpmeta>"""
    p.locator('#presetsInput').set_input_files(dict(name='Проба.xmp',mimeType='application/xml',buffer=text.encode()))
    p.wait_for_selector('.thumb-style[data-style=test-custom-style] img')
    wait_render(p,True)
    before=p.locator('[data-style=test-custom-style] img').get_attribute('src')
    p.locator('[data-style=test-custom-style]').click()
    action(p,'i-edit')
    wait_render(p,True)
    chk('custom XMP fields and child sequence',p.evaluate('af.active.state.Exposure2012===-.33&&af.active.state.Vibrance===14&&af.active.state.ToneCurvePV2012Red[1][1]===131'))
    slider(p,'Contrast2012',41)
    p.wait_for_function("url=>document.querySelector('[data-style=test-custom-style] img')?.src!==url",arg=before)
    wait_render(p,True)
    chk('partial XMP updates live thumbnail',p.evaluate("af.active.state.Contrast2012===41&&af.presets.length===11"))
    action(p,'reset');wait_render(p)
    p.locator('#presetsInput').set_input_files(dict(name='неверный.xmp',mimeType='application/xml',buffer=b'<broken>'))
    p.wait_for_selector('#toast.error')
    chk('malformed XMP rejected',p.evaluate('af.presets.length===11') and 'XML' in p.locator('#toast').inner_text())
    action(p,'i-edit')
    wait_render(p,True)

def ai():
    orig=hash_canvas()
    apply='#dialog [data-action=noise-apply]:enabled'
    def verify_gpu_loupe(start):
        # Wait for actual full-resolution work, just as in audit.py. Record
        # latency separately from the 15 s deadline for basic DOM controls.
        p.wait_for_selector(apply,timeout=60000)
        canvas=p.locator('#loupe canvas:visible')
        assert canvas.count()==1 and canvas.evaluate("c=>c.width>0&&c.height>0")
        assert p.locator('#provider').inner_text()=='WebGL 2'
        elapsed=round(time.perf_counter()-start,3)
        data.setdefault('gpuLoupeSeconds',[]).append(elapsed)
        print('Interactive GPU loupe ready in',elapsed,'s',flush=True)
    started=time.perf_counter()
    action(p,'i-noise')
    verify_gpu_loupe(started)
    unique()
    started=time.perf_counter()
    slider(p,'LuminanceSmoothing',84,'#dialog')
    slider(p,'DenoiseDetail',36,'#dialog')
    slider(p,'ColorNoiseReduction',72,'#dialog')
    move(pt('#noiseSplit'),-91,0)
    verify_gpu_loupe(started)
    chk('1:1 movable GPU loupe split',p.evaluate("af.denoise.split<.45&&document.querySelector('#loupe canvas').width===document.querySelector('#loupe canvas').clientWidth*devicePixelRatio"))
    snap('iso-gpu')
    action(p,'close-dialog')
    chk('cancel preserves prior settings',p.evaluate('af.active.state.LuminanceSmoothing===0') and hash_canvas()==orig)
    started=time.perf_counter()
    action(p,'i-noise')
    verify_gpu_loupe(started)
    action(p,'neural-mode','#dialog')
    p.wait_for_selector(apply,timeout=65000)
    assert p.locator('select[data-opt=model]').input_value()=='airframes-d'
    raw_hash=hash_canvas('#loupe canvas')
    snap('iso-onnx')
    p.locator('select[data-opt=model]').select_option('airframes-s')
    p.wait_for_selector(apply,timeout=65000)
    c1=hash_canvas('#loupe canvas')
    chk('two trained ONNX models yield distinct denoised pixels',raw_hash!=c1)
    snap('iso-onnx-s')
    with p.expect_file_chooser() as uploader:
        action(p,'import-onnx')
    uploader.value.set_files(str(model))
    digest=hashlib.sha256(model.read_bytes()).hexdigest()+'.onnx'
    p.wait_for_function('id=>af.denoise.state.neural.model===id',arg=digest,timeout=60000)
    p.wait_for_selector(apply,timeout=65000)
    data['model']=p.evaluate('af.models[0]')
    chk('import real local weights and infer',hash_canvas('#loupe canvas')==c1 and data['model']['schema']['input']['order']=='NCHW')
    cached=p.evaluate("""async id=>{
        const file=await(await af.db.models.getFileHandle(id)).getFile()
        return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()))).map(v=>v.toString(16).padStart(2,'0')).join('')+'.onnx';
    }""",digest)
    chk('OPFS model SHA-256',cached==digest and data['model']['id']==digest)
    p.locator('.model-advanced summary').click()
    p.locator('select[data-opt=tile]').select_option('512')
    p.locator('select[data-opt=provider]').select_option('wasm')
    p.wait_for_selector(apply,timeout=70000)
    snap('iso-external')
    slider(p,'LuminanceSmoothing',83,'#dialog')
    p.wait_for_selector(apply,timeout=45000)
    action(p,'noise-apply','#dialog')
    wait_render(p,True,160000)
    saved(p)
    chk('ONNX applied to detail',hash_canvas()!=orig and p.evaluate("af.active.state.neural.engine==='onnx'&&af.active.state.LuminanceSmoothing===83"))
    project=p.evaluate('af.project.id')
    states=p.evaluate('af.photos.map(f=>[f.id,f.state,f.flag,f.rating,f.collections])')
    p.reload();ready(p)
    p.wait_for_function('id=>af.project?.id===id',arg=project)
    chk('reload metadata, collections, ratings, edits, presets, weights',p.evaluate('af.photos.map(f=>[f.id,f.state,f.flag,f.rating,f.collections])')==states and p.evaluate('af.models.length===1&&af.presets.length===11&&af.project.collections.length===1'))
    select('noisy.dng')
    p.keyboard.press('Space');wait_render(p,True,120000)
    actual=hash_canvas()
    p.keyboard.press('Control+z');wait_render(p)
    chk('persisted undo',p.evaluate('af.active.state.LuminanceSmoothing===0') and hash_canvas()==orig)
    p.keyboard.press('Control+Shift+z');wait_render(p)
    chk('persisted redo and cached weights',p.evaluate('af.active.state.LuminanceSmoothing===83') and hash_canvas()==actual and actual!=orig)
    p.keyboard.press('Escape');p.keyboard.press('Escape')
    saved(p)
    # Evict one disposable proxy file in this test context only.
    await_missing=p.evaluate("""async()=>{const row=af.photos.find(f=>f.name==='range.dng');await af.db.proxies.removeEntry(row.id);return row.meta.linearBits;}""")
    assert await_missing==16
    select('range.dng')
    data['recovery']=p.evaluate('af.gpuStats')
    chk('missing cache uses 16-bit original',p.evaluate("af.active.meta.raw&&af.gpuStats.originalFormat==='uint'&&af.gpuStats.retained>=1024*768*8"),data['recovery'])
    action(p,'home')
    p.wait_for_selector('.project-card')
    chk('project cover and cloud hidden on return',not p.locator('#saved').count() and p.locator('.cover img').is_visible())

def run():
    with browser() as (page,errors):
        global p
        p=page
        p.set_default_timeout(15000)
        try:
            data['environment']=ready(p)
            for step in (index,board,development,xmp,ai):
                step()
                clean(p,errors)
            print('PASS all interactions',flush=True)
        except Exception:
            diagnose(p)
            snap('failure')
            raise
        finally:
            data['errors']=errors
            write_measurement('interactions',data)

if __name__=='__main__':run()
