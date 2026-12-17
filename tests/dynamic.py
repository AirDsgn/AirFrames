import json,sys,time
from pathlib import Path
from browser import browser
folder=Path(sys.argv[1])
synthetic_only=sys.argv[2:]==['--synthetic-only']
raws=[] if synthetic_only else [str(Path(p).resolve()) for p in sys.argv[2:]]
out=Path('measurements')
out.mkdir(exist_ok=True)
with browser('tests/lab.html') as (page,errors):
    page.locator('input').set_input_files([str(folder/'range.dng'),str(folder/'fine.dng'),
        str(folder/'precision.tif'),str(folder/'precision.png'),str(folder/'portrait.tif')]+raws)
    result=page.evaluate("""async()=>{
        const {decode}=await import('/src/engine/decode.js');
        const {createRenderer}=await import('/src/engine/render.js');
        const {defaults}=await import('/src/core/settings.js');
        const {fullRect,fitSize}=await import('/src/engine/geometry.js');
        const engine=await createRenderer(),gpu=engine.gpu;
        const result={isolation:crossOriginIsolated,sab:typeof SharedArrayBuffer==='function',browser:navigator.userAgent,files:[]};
        for(const input of document.querySelector('input').files) {
            const t=performance.now();
            const decoded=await decode(input);
            const readMs=performance.now()-t;
            const {meta}=decoded;
            const src=await gpu.upload(decoded);
            const s=defaults(meta);
            const record={name:input.name,meta,readMs};
            const dims=fitSize(meta.width,meta.height,1440);
            const t0=engine.ingest(src,s.crop,fullRect(),dims.w,dims.h);
            const coords=[[32,120],[96,120],[32,401],[96,401]];
            const sample=t=>coords.map(([x,y])=>gpu.read(t,x,y,1,1)[0]);
            record.linear=sample(t0);
            if(input.name.endsWith('ARW')) {
                const data=gpu.read(t0); let peak=0,above=0,lo=1;
                for(let i=0;i<data.length;i+=4){peak=Math.max(peak,data[i],data[i+1],data[i+2]);lo=Math.min(lo,data[i]);if(Math.max(data[i],data[i+1],data[i+2])>1)above++;}
                record.radiance={peak,lo,above,pixels:data.length/4};
            }
            if(!meta.raw) record.encoded16=[decoded.pixels[0],decoded.pixels[512*4]];
            gpu.release(t0);
            record.passes=[];
            for(const [ev,high] of [[0,0],[-1,0],[0,-80],[-.7,-55],[4,0]]) {
                const {target}=await engine.develop(src,{...s,Exposure2012:ev,Highlights2012:high},dims);
                const bytes=engine.output(target);
                record.passes.push({ev,high,floats:sample(target),display:sample(bytes)});
                gpu.release(bytes);
                gpu.release(target);
            }
            gpu.destroy(src);
            result.files.push(record);
        }
        gpu.trim();
        result.gpu=gpu.stats();
        return result;
    }""")
    result['errors']=errors
    text=json.dumps(result,default=str,ensure_ascii=False,indent=2)
    (out/'dynamic.json').write_text(text)
    for item in result['files']:
        print(item['name'],round(item['readMs']),item.get('radiance',item['linear']),[p['display'] for p in item['passes']])
    r,f,t,p,v,*cameras=result['files']
    assert result['isolation'] and result['sab'] and not errors
    assert not cameras if synthetic_only else len(cameras)>0
    assert 1<r['linear'][0]<r['linear'][1] and r['passes'][0]['display'][:2]==[255,255]
    for i in (1,2,3):
        assert r['passes'][i]['display'][1]-r['passes'][i]['display'][0]>=5
    assert f['linear'][1]>f['linear'][0] and f['linear'][3]>f['linear'][2]
    assert f['passes'][1]['floats'][1]>f['passes'][1]['floats'][0]
    assert r['passes'][4]['display'][2]-r['passes'][4]['display'][3]>=5
    assert t['encoded16']==p['encoded16']==[20161,20184]
    assert v['meta']['width']==768 and v['meta']['orientation']==6
    for raw in cameras:
        assert raw['meta']['bits']==14 and raw['meta']['width']==4240 and raw['meta']['model']=='ZV-E1'
        assert raw['radiance']['peak']>1 and raw['radiance']['above']>500
    print('PASS')
