"""Stress the actual board, command stack, catalog, WebGL workers and ZIP download."""
from session import *
import io,sys,os,zipfile,statistics,hashlib
import numpy as np
from PIL import Image
from mixed_inputs import sizes

from meter import Meter

def timing(page,frames=180):
    result=page.evaluate("""async n=>{
        const board=document.querySelector('#board'),v=af.board.view;
        const z0=v.z,x0=v.x,y0=v.y;
        const anchor=[Math.round(board.clientWidth*.41),Math.round(board.clientHeight*.42)],rect=board.getBoundingClientRect();
        let error=0;
        const result={}
        const step=()=>new Promise(resolve=>requestAnimationFrame(resolve))
        for (const mode of ['pan','zoom']){
          const deltas=[];let last=await step(),count=0,previous='';
          for (let f=-18;f<n;f++) {
            const a=anchor[0],b=anchor[1],ox=(a-v.x)/v.z,oy=(b-v.y)/v.z;
            const d=f%40<20?1:-1
            board.dispatchEvent(new WheelEvent('wheel',{cancelable:true,bubbles:true,clientX:Math.round(rect.left+a),
              clientY:Math.round(rect.top+b),ctrlKey:mode==='zoom',deltaX:mode==='pan'?d*4:0,deltaY:d*(mode==='pan'?2:1.4)}))
            if(mode==='zoom')error=Math.max(error,Math.abs((a-v.x)/v.z-ox),Math.abs((b-v.y)/v.z-oy))
            const now=await step();
            const transform=document.querySelector('#world').style.transform
            if (f>=0){deltas.push(now-last);if(previous!==transform)count++}
            previous=transform;last=now
          }
          const duration=deltas.reduce((a,b)=>a+b,0);
          deltas.sort((a,b)=>a-b)
          result[mode]={fps:n*1000/duration,frameCount:n,distinctTransforms:count,medianMs:deltas[n>>1],p95ms:deltas[Math.floor(n*.95)],maxMs:deltas.at(-1)}
          Object.assign(v,{z:z0,x:x0,y:y0,fit:true});af.board.draw();await step()
        }
        result.anchorErrorWorld=error;
        return result
    }""",frames)
    print('Compositor',result,flush=True)
    assert all(result[k]['distinctTransforms']>=frames-1 for k in ('pan','zoom'))
    assert result['anchorErrorWorld']<.08
    return result

def inspect_download(path,listing,crops,exact=False):
    with zipfile.ZipFile(path) as z:
        assert z.testzip() is None
        count=len(listing)
        assert len(z.namelist())==count==len(set(z.namelist()))
        assert all(a.compress_type==zipfile.ZIP_STORED for a in z.infolist())
        details=[]
        for i,item in enumerate(listing):
            filename=('Frame %02d'%(i+1))+('.webp' if exact else '.jpg')
            assert item['name']==filename
            raw=z.read(filename)
            f=Image.open(io.BytesIO(raw))
            assert f.format==('WEBP' if exact else 'JPEG') and f.mode=='RGB'
            sw,sh=sizes[i%4]
            # Every seeded rectangle removes the same percentage on both
            # axes. Its continuous aspect is identical to the source. Derive
            # the oracle from the original dimensions, independently of JS.
            assert abs(crops[i]['w']-crops[i]['h'])<1e-12
            expected=tuple((2*1920*v+max(sw,sh))//(2*max(sw,sh)) for v in (sw,sh))
            if exact:expected=(1920,1080) if sw>=sh else (1080,1920)
            w,h=f.size
            assert f.size==expected==(item['width'],item['height']),(filename,f.size,expected,item)
            origin=crops[i];crop=item['crop']
            for axis,span in [('x','w'),('y','h')]:
                assert crop[axis]>=origin[axis]-1e-9 and crop[axis]+crop[span]<=origin[axis]+origin[span]+1e-9
            assert abs(sw*crop['w']/(sh*crop['h'])-w/h)<1e-9
            # Project the known physical centre into the smart crop. Read
            # both opposite edges of the actual decoded coloured circle.
            px=w*(.5-crop['x'])/crop['w']
            py=h*(.5-crop['y'])/crop['h']
            cx,cy=round(px),round(py)
            a=np.array(f,dtype=np.int16)
            line=a[cy,:,:];col=a[:,cx,:]
            def width(s,start):
                m=(s[:,0]-s[:,1]>80)&(s[:,2]-s[:,1]>30)
                lo=hi=start
                while lo>0 and m[lo-1]:lo-=1
                while hi+1<len(m) and m[hi+1]:hi+=1
                return hi-lo+1,(lo+hi+1)/2
            dw,mx=width(line,cx)
            dh,my=width(col,cy)
            diameter=[dw,dh]
            expectedDiameter=2*round(min(sw,sh)*.077)*w/(sw*crop['w'])
            centreError=max(abs(mx-px),abs(my-py))
            diameterError=max(abs(dw-expectedDiameter),abs(dh-expectedDiameter))
            assert centreError<=2 and diameterError<=4,(filename,centreError,diameterError)
            assert min(diameter)>140 and abs(diameter[0]-diameter[1])<=3,(filename,diameter)
            patch=np.median(a[cy-12:cy+12,cx-12:cx+12],axis=(0,1)).astype(int).tolist()
            # Read five further colour and neutrality targets independently
            # using the measured circle radius, without relying on metadata.
            rx,ry=(v/2 for v in diameter)
            gray_and_rgb=[]
            for k in range(5):
                cx=round(px+(-2+(k+.15)*.8+.285)*rx)
                cy=round(py+1.55*ry)
                swatch=a[cy-6:cy+6,cx-6:cx+6]
                gray_and_rgb.append(np.median(swatch,axis=(0,1)).astype(int).tolist())
            details.append({'filename':filename,'sha256':hashlib.sha256(raw).hexdigest(),'pixels':[w,h],'circle':diameter,'centre':patch,
                'swatches':gray_and_rgb,'bytes':len(raw),'centreError':centreError,'diameterError':diameterError,
                'offset':[px-w/2,py-h/2]})
        spread=np.ptp(np.array([r['centre'] for r in details]),axis=0)
        assert max(spread)<=3,spread
        assert abs(details[0]['centre'][0]-212)>6,details[0]['centre']
        swatches=np.ptp(np.array([r['swatches'] for r in details]),axis=0)
        assert swatches.max()<=3,swatches
        return {'zipBytes':path.stat().st_size,'files':details,'centreSpread':spread.tolist(),
            'swatchSpread':swatches.tolist(),
            'maxCentreErrorPx':max(r['centreError'] for r in details),
            'maxDiameterErrorPx':max(r['diameterError'] for r in details),
            'maxAnisotropyPx':max(abs(r['circle'][0]-r['circle'][1]) for r in details)}

def export(p,meter,label,exact=False):
    meter.phase=label
    action(p,'web-export')
    mode='exact' if exact else 'long'
    p.locator('#popover [name=web-size][value='+mode+']').check()
    p.select_option('#popover #outFormat','webp' if exact else 'jpeg')
    p.locator('#outSharp').check()
    step=-1
    with p.expect_download(timeout=3200000) as dl:
        action(p,'zip','#popover')
        begin=time.monotonic()
        while True:
            job=p.evaluate("()=>({busy:af.exporter.busy,completed:af.exporter.completed,progress:af.exporter.job?.progress,status:af.exporter.job?.note,error:document.querySelector('#toast.error:not([hidden])')?.innerText})")
            if job.get('error'):raise RuntimeError(job['error'])
            if not job['busy']:break
            assert time.monotonic()-begin<3000
            if step!=job['completed']:
                step=job['completed'];meter.heap(label,done=step,progress=job.get('progress'),note=job.get('status'))
                if step%5==0:print(label,job,round(time.monotonic()-begin,1),'s',flush=True)
            p.wait_for_timeout(450)
    path=Path('exports')/(label+'.zip')
    dl.value.save_as(path)
    assert not dl.value.failure()
    last=p.evaluate('af.exporter.last')
    print(label,'export',len(last['results']),round(last['time'],3),'s',round(last['fps'],3),'frames/s',flush=True)
    return path,last


def test(folder,n=50,repeats=1):
    files=sorted(folder.glob('*.jpg'))[:n]
    assert len(files)==n
    exact=os.getenv('AF_EXACT')=='1'
    title=os.getenv('AF_LABEL') or ('stress-exact-' if exact else 'stress-')+str(n)
    (Path('screens')/title).mkdir(exist_ok=True,parents=True)
    Path('exports').mkdir(exist_ok=True)
    result={'inputs':len(files),'sourcePixels':sum(sizes[i%4][0]*sizes[i%4][1] for i in range(n))}
    with browser() as (p,errors):
        result['environment']=ready(p)
        meter=Meter(p)
        try:
            meter.collect('empty')
            meter.phase='import'
            p.evaluate("""()=>{
                document.getElementById('files').addEventListener('change',()=>{
                    const started=performance.now();
                    const trace=window.importTrace={started,frames:[],longTasks:[],firstCard:null,firstImage:null,firstReady:null,maxDrafts:0,allVisible:null,allIndexedThumbs:null};
                    const observer=window.observer=new PerformanceObserver(list=>{
                        for(const t of list.getEntries())if(t.startTime>=started)
                            trace.longTasks.push({start:t.startTime-started,duration:t.duration})
                    });
                    observer.observe({type:'longtask'});
                    let last=started;
                    function draw(t){
                        const elapsed=t-started;
                        if(t>=last)trace.frames.push(t-last);
                        last=t;
                        if(trace.firstCard===null&&af.photos.length)trace.firstCard=elapsed;
                        if(trace.firstImage===null&&document.querySelector('.photo-card img')?.naturalWidth)trace.firstImage=elapsed;
                        if(af.photos.length){
                            trace.maxDrafts=Math.max(trace.maxDrafts,af.photos.filter(p=>p.pending&&p.thumb).length);
                            if(trace.allIndexedThumbs===null&&af.photos.every(p=>!!p.thumb))trace.allIndexedThumbs=elapsed;
                            if(trace.allVisible===null&&document.querySelectorAll('.photo-card img').length===af.photos.length&&
                               Array.from(document.querySelectorAll('.photo-card img')).every(n=>n.naturalWidth))trace.allVisible=elapsed;
                        }
                        if(trace.firstReady===null&&af.photos.some(p=>!p.pending))trace.firstReady=elapsed;
                        if(!af.photos.length||af.imports.size)requestAnimationFrame(draw);
                        else trace.finished=elapsed;
                    }
                    requestAnimationFrame(draw);
                },{capture:true,once:true});
            }""")
            result['importSeconds']=import_files(p,files,timeout=1500000)
            p.wait_for_function("()=>window.importTrace?.finished")
            result['importFrameData']=p.evaluate("""()=>{
                observer.disconnect();
                const {frames,started,...trace}=importTrace;
                const a=frames.sort((a,b)=>a-b);
                return {...trace,frames:a.length,median:a[a.length>>1],p95:a[Math.floor(.95*a.length)],
                    p99:a[Math.floor(.99*a.length)],max:a.at(-1),over50ms:a.filter(t=>t>50).length}
            }""")
            print('During import',str(result['importFrameData'])[:550],flush=True)
            assert p.locator('.photo-card:not(.pending)').count()==n
            p.wait_for_function('()=>Array.from(document.querySelectorAll(".photo-card img")).every(im=>im.complete&&im.naturalWidth)')
            assert p.evaluate("af.photos.map(p=>[p.meta.width,p.meta.height])")==[list(sizes[i%4]) for i in range(n)]
            meter.phase='motion'
            result['compositor']=os.getenv('AF_COMPOSITOR','system')
            result['gpu']=p.evaluate("async()=>await (await import('/src/core/pool.js')).preview.run('stats',{})")
            p.screenshot(path='screens/'+title+'/board.png')
            result['motion']=timing(p)
            if os.getenv('AF_MOTION_ONLY'):
                clean(p,errors);result['errors']=errors;return
            meter.phase='batch edit'
            p.locator('.photo-card').first.click()
            wait_render(p,True)
            # Seed a series of different centered crops using the normal undoable command API.
            crops=p.evaluate("""()=>{
              const rows=af.photos.map((photo,i)=>{
                let margin=i%5===0?0:.005*(i%9+1);
                let before={state:structuredClone(photo.state)};
                let after=structuredClone(before);
                Object.assign(after.state.crop,{x:margin,y:margin,w:1-2*margin,h:1-2*margin});
                return {id:photo.id,before,after}
              });
              af.applyChanges(rows,'Области тестовых кадров')
              return af.photos.map(p=>p.state.crop)
            }""")
            slider(p,'Exposure2012',.36)
            slider(p,'Contrast2012',7)
            slider(p,'Saturation',-9)
            slider(p,'Vibrance',8)
            p.keyboard.press('Control+c')
            action(p,'none')
            assert p.locator('[data-action=confirm-transfer]').is_disabled()
            action(p,'all')
            assert p.locator('input[data-key]:checked').count()==p.locator('input[data-key]').count()
            action(p,'except')
            assert not p.locator('[data-group=crop] input[data-key]:checked').count()
            p.locator('input[data-key=Shadows2012]').uncheck()
            assert p.locator('input[data-master=tone]').evaluate('node=>node.indeterminate')
            p.locator('input[data-key=Shadows2012]').check()
            action(p,'confirm-transfer')
            p.keyboard.press('Control+a')
            assert p.evaluate('af.selection.size')==n
            p.keyboard.press('Control+v')
            p.wait_for_selector('#dialog[open] .copy-grid')
            assert p.locator('[data-master]:checked').count()==7
            result['selectedKeys']=p.locator('input[data-key]:checked').count()
            p.screenshot(path='screens/'+title+'/paste.png')
            action(p,'confirm-transfer')
            assert p.evaluate('af.photos.map(p=>p.state.crop)')==crops
            result['uniqueGeometries']=len({json.dumps(c) for c in crops})
            comparison=p.evaluate("""()=>{
              const {crop,...ref}=af.photos[0].state
              return af.photos.map(p=>{
                const {crop,...settings}=p.state
                return JSON.stringify(ref)===JSON.stringify(settings)&&settings.Exposure2012===.36&&settings.Vibrance===8&&settings.Saturation===-9
              })
            }""")
            assert all(comparison)
            result['copies']=sum(comparison)
            # Undo and redo the entire batch, then verify the stored state independently.
            p.keyboard.press('Control+z')
            assert p.evaluate("af.photos.filter(p=>p.state.Exposure2012===.36).length")==1
            p.keyboard.press('Control+Shift+z')
            assert p.evaluate("af.photos.filter(p=>p.state.Exposure2012===.36).length")==n
            assert p.evaluate('af.photos.map(p=>p.state.crop)')==crops
            saved(p,False)
            assert p.evaluate("""async()=>{const a=await af.db.list(af.project.id);return a.every(p=>JSON.stringify(p.state)===JSON.stringify(af.byId(p.id).state))}""")
            result['catalogEqual']=True
            print('Batch state PASS',result['copies'],'crops',result['uniqueGeometries'],flush=True)
            wait_render(p,True)
            meter.collect('before batch')
            p.screenshot(path='screens/'+title+'/editing.png')
            path,last=export(p,meter,title,exact)
            assert last['settings']['mode']==('exact' if exact else 'long')
            assert last['settings']['format']==('webp' if exact else 'jpeg')
            assert last['settings']['sharp'] and abs(last['settings']['quality']-.88)<1e-6
            result['export']=last
            meter.collect('after batch')
            meter.phase='checking files'
            result['verification']=inspect_download(path,last['results'],crops,exact)
            print('Files PASS',result['verification']['maxAnisotropyPx'],result['verification']['centreSpread'],flush=True)
            meter.phase='thumbnails'
            saved(p)
            result['repeats']=[]
            meter.collect('after thumbnails')
            repeat_size=max(1,min(n,int(os.getenv('AF_REPEAT_N',str(n)))))
            verified={f['filename']:f['sha256'] for f in result['verification']['files'][:repeat_size]}
            for i in range(repeats):
                p.evaluate('n=>af.select(af.photos.slice(0,n).map(t=>t.id))',repeat_size)
                wait_render(p)
                repeated,info=export(p,meter,title+'-repeat-'+str(i+1),exact)
                with zipfile.ZipFile(repeated) as check:
                    assert len(check.namelist())==repeat_size and check.testzip() is None
                    hashes={name:hashlib.sha256(check.read(name)).hexdigest() for name in check.namelist()}
                    mismatches=[name for name,value in verified.items() if hashes.get(name)!=value]
                result['repeats'].append({'count':len(info['results']),'time':info['time'],'fps':info['fps'],
                      'hashes':hashes,'changedFiles':mismatches})
                assert hashes==verified,mismatches
                print('SHA-256 repeat',i+1,'identical',len(hashes),'files',flush=True)
                meter.collect('repeat '+str(i+1))
            meter.phase='release'
            p.keyboard.press('Escape')
            saved(p)
            p.mouse.move(4,4)
            # The worker pool has a measured idle timeout, object URLs also expire.
            p.evaluate("async()=>{window.testPool=await import('/src/core/pool.js')}")
            p.wait_for_function("()=>testPool.indexing.workers.length===0&&!testPool.preview.busy",timeout=100000,polling=500)
            p.wait_for_function("()=>!af.exporter.pool&&!af.exporter.busy")
            p.wait_for_timeout(15500)
            result['released']=p.evaluate("""async()=>{const pool=await import('/src/core/pool.js');return {preview:await pool.preview.run('stats',{}),indexWorkers:pool.indexing.workers.length,exportWorkers:af.exporter.pool?.workers.length||0}}""")
            assert result['released']['preview']['retained']==0 and result['released']['preview']['active']==16384
            meter.collect('idle')
            clean(p,errors)
            print('PASS stress',flush=True)
        except Exception:
            diagnose(p)
            p.screenshot(path='screens/'+title+'/error.png')
            raise
        finally:
            result['errors']=errors
            result['memory']=meter.finish()
            write_measurement(title,result)
            print('Peak PSS',round(result['memory']['peakPSS']/1048576,2),'MiB',flush=True)
if __name__=='__main__':
    test(Path(sys.argv[1]),*(int(v) for v in sys.argv[2:]))

