"""Sony ILCE-7M5. Check the actual compositor, local crop history and catalog after reload."""
from session import *
import sys,io,hashlib,base64
import numpy as np
from PIL import Image
from camera_inputs import file_hash

report={'files':[]}
folder=Path('screens/sony')
folder.mkdir(parents=True,exist_ok=True)
arws=list(map(Path,sys.argv[1:]))
assert len(arws)==2
def check(test,label,value=None):
    assert test,(label,value)
    entry['checks'].append(label)
    print('PASS',tag,label,flush=True)

def shot(key):
    p.mouse.move(1,2)
    settle()
    p.screenshot(path=folder/(tag+'-'+key+'.png'),scale='css',animations='disabled')

def settle():
    p.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')

def snapshot():
    return p.evaluate("""async()=>{
      const q=af.active,db=await af.db.get('photos',q.id);
      const history=await af.db.get('history',af.project.id);
      const hash=async blob=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),
         v=>v.toString(16).padStart(2,'0')).join('');
      return {state:q.state,rev:q.revision,thumbRev:q.thumbRevision,stored:db.state,
        thumb:await hash(db.thumb),history:JSON.stringify(af.history),storedHistory:JSON.stringify(history)};
    }""")

def drag_corner(dx,dy):
    c=p.locator('[data-handle=se]').bounding_box()
    r=p.locator('#photoView').bounding_box()
    x,y=c['x']+c['width']/2,c['y']+c['height']/2
    p.mouse.move(x,y)
    p.mouse.down()
    p.mouse.move(x-dx*r['width'],y-dy*r['height'],steps=8)
    p.mouse.up()
    settle()

def inspect_frame(key):
    loc=p.locator('#liveDetail')
    info=loc.evaluate("""e=>{
      const root=document.querySelector('#photoView');
      const a=e.getBoundingClientRect(),b=root.getBoundingClientRect();
      return {w:e.width,h:e.height,maxOffset:Math.max(...['x','y','width','height'].map(k=>Math.abs(a[k]-b[k]))),
        transform:getComputedStyle(e).transform,scale:af.detail.scale,scroll:[e.parentNode.scrollTop,root.parentNode.scrollTop],
        dpr:devicePixelRatio,cropSize:document.querySelector('#cropSize')?.textContent,stage:af.gpuStats.level}
    }""")
    uri=loc.evaluate("e=>e.toDataURL('image/png').split(',')[1]")
    pix=base64.b64decode(uri)
    a=np.asarray(Image.open(io.BytesIO(pix)))[:,:,1]
    bands=np.array_split(a,12)
    info['bands']=[[round(float(b.mean()),2), round(float(b.std()),2)] for b in bands]
    info['sha256']=hashlib.sha256(pix).hexdigest()
    check(info['stage']=='source' and info['maxOffset']<.02 and info['transform']=='none' and info['scroll']==[0,0],
          key+' full source aligned with the crop grid',info)
    check(float(bands[0].mean())>170 and float(bands[-1].std())>4 and float(bands[-1].mean())>25 and
          min(float(b.std()) for b in bands[4:])>4,key+' sky, building and pavement all present',info['bands'])
    entry[key]=info
    return info

def capture_card(key):
    settle()
    rect=p.locator('.card-image').first.bounding_box()
    entry[key]=rect
    img=p.screenshot(clip=rect,animations='disabled')
    return np.asarray(Image.open(io.BytesIO(img)))[8:-8,12:-12,1].astype('float32')

def compare_card():
    p.evaluate("""()=>{const b=af.board; b.zoom(1.16);Object.assign(b.view,{x:180,y:168});b.draw()}""")
    p.mouse.move(1,2)
    p.wait_for_function("()=>document.querySelector('.card-image img')?.naturalWidth>0")
    before=capture_card('beforeSelection')
    shot('board-before')
    p.locator('.card-image').first.click()
    p.mouse.move(1,2)
    wait_render(p,True)
    p.wait_for_timeout(2300)
    after=capture_card('afterSelection')
    shot('board-after')
    check(before.shape==after.shape and entry['beforeSelection']==entry['afterSelection'],'116% selection leaves the card exactly in place')
    a,b=[v.mean(axis=1) for v in [before,after]]
    score=float(np.corrcoef(a,b)[0,1])
    lag=int(np.argmax(np.correlate(a-a.mean(),b-b.mean(),mode='full'))-(len(b)-1))
    entry['cardProfile']={'corr':score,'rowShift':lag,'top':float(b[:20].mean()),'bottom':float(b[-20:].mean())}
    check(score>.97 and abs(lag)<=1 and b[:20].mean()>160 and b[-20:].mean()>35,
          '116% live frame matches the saved thumbnail after the worker settles',entry['cardProfile'])

for path in arws:
    tag='arw6' if '3_2' in path.name else 'lossless'
    entry={'name':path.name,'sha256':file_hash(path),'checks':[]}
    report['files'].append(entry)
    with browser(size=(1536,900),dpr=2) as (p,errors):
        entry['environment']=ready(p)
        check(entry['environment']['isolated'] and entry['environment']['sab']=='function','COOP/COEP and SharedArrayBuffer')
        import_files(p,[path])
        p.locator('.card-image').first.click()
        wait_render(p,True)
        p.locator('.thumb-style').nth(6).click()
        saved(p);wait_render(p)
        base=snapshot()
        check(base['state']==base['stored'] and base['state']['ConvertToGrayscale'],'Saved monochrome preset')
        action(p,'i-crop')
        wait_render(p)
        check(p.locator('.crop-actions button').all_text_contents()==['Отменить','Применить'],'Two explicit crop actions')
        first=inspect_frame('initial')
        drag_corner(126/4608,518/3072)
        check(p.locator('#cropSize').inner_text()=='4482 × 2554 px','User crop dimensions',p.locator('#cropSize').inner_text())
        saved(p)
        shot('crop')
        check((snapshot()==base),'Dragging does not write to history or the stored photo')
        frame=p.evaluate('af.inspector.crop')
        action(p,'i-right')
        action(p,'i-flipX')
        action(p,'i-flipY')
        p.locator('#angleNum').fill('8.6')
        p.locator('#angleNum').press('Tab')
        p.wait_for_timeout(950)
        check(snapshot()==base,'Angle, rotation and flips stay local across the autosave delay')
        p.keyboard.press('Control+z')
        check(p.evaluate("af.inspector.crop.angle===0 && af.inspector.crop.flipX && af.inspector.crop.flipY"),'Undo stays in the draft')
        p.keyboard.press('Control+Shift+z')
        check(p.evaluate('af.inspector.crop.angle===8.6'),'Local redo')
        action(p,'i-cancel')
        wait_render(p);saved(p)
        check(p.evaluate("af.page==='detail'&&af.inspector.mode==='edit'") and snapshot()==base,'Cancel restores the photo, preset, history and thumbnail')
        action(p,'zoom-200')
        wait_render(p)
        vp=p.locator('#viewport').bounding_box()
        p.mouse.move(vp['width']/2,vp['height']/2)
        p.mouse.down();p.mouse.move(89,95,steps=4);p.mouse.up()
        action(p,'i-crop')
        wait_render(p)
        second=inspect_frame('afterZoom')
        check(first['sha256']==second['sha256'],'Panned 200% view cannot leak a partial surface into crop')
        drag_corner(.027344,.16862)
        p.keyboard.press('Enter')
        wait_render(p);saved(p)
        applied=snapshot()
        check(len(json.loads(applied['history'])['past'])==len(json.loads(base['history'])['past'])+1 and
              applied['stored']==applied['state'] and applied['rev']==base['rev']+1,'One crop transaction written on Enter')
        check(applied['state']['crop']!=base['state']['crop'] and
              {k:v for k,v in applied['state'].items() if k!='crop'}=={k:v for k,v in base['state'].items() if k!='crop'},
              'Only geometry changed')
        shot('applied')
        p.keyboard.press('Control+z');saved(p);wait_render(p)
        check(snapshot()['stored']==base['state'],'Global undo restores the uncropped original')
        p.keyboard.press('Control+Shift+z');saved(p);wait_render(p)
        prior=snapshot()
        check(prior['stored']==applied['state'],'Global redo restores the applied crop')
        action(p,'i-crop')
        wait_render(p)
        third=inspect_frame('reopen')
        check(first['sha256']==third['sha256'],'Reopening a crop develops the full source again')
        action(p,'i-reset-crop')
        p.locator('#aspect').select_option('9:16')
        action(p,'i-left')
        p.locator('#angleNum').fill('-20')
        p.locator('#angleNum').press('Escape')
        wait_render(p);saved(p)
        check(snapshot()==prior and p.evaluate("af.page==='detail'"),'Esc from a number field restores the earlier crop')
        p.keyboard.press('Escape')
        wait_render(p);saved(p)
        p.keyboard.press('Escape')
        check(p.evaluate('!af.active'),'Return to unselected board')
        compare_card()
        saved(p)
        p.reload();ready(p)
        p.wait_for_function("()=>af.page==='board'&&af.photos.length===1")
        p.locator('.card-image').first.click()
        wait_render(p)
        check(snapshot()['stored']==prior['stored'],'Previously applied crop restored after reload')
        check(p.evaluate("""async()=>{const f=await(await af.db.originals.getFileHandle(af.activeId)).getFile();
              return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await f.arrayBuffer())),
              v=>v.toString(16).padStart(2,'0')).join('')}""")==entry['sha256'],'Original in OPFS is byte-identical')
        clean(p,errors)
        entry['errors']=errors
        write_measurement('crop-editor',report)
print('PASS',sum(len(f['checks']) for f in report['files']),'checks',flush=True)
