"""Real downloads, high-depth export validation, OPFS File System Access streaming, name conflicts."""
from session import *
import sys,io,zipfile,hashlib
import numpy as np
from PIL import Image
import imagecodecs,tifffile

dest=Path('exports')
def download_zip(p,key,fmt=None,mode=None,filename='batch',timeout=1300000):
    action(p,key)
    container='#dialog' if key=='full-export' else '#popover'
    if fmt:p.select_option(container+' #outFormat',fmt)
    if mode:p.locator(container+' [name=web-size][value='+mode+']').check()
    with p.expect_download(timeout=timeout) as result:
        action(p,'zip',container)
    path=dest/(filename+'.zip')
    result.value.save_as(path)
    assert result.value.failure() is None
    last=p.evaluate('af.exporter.last')
    print(filename,len(last['results']),round(last['time'],2),'s',flush=True)
    return path,last

def check_zip(path):
    with zipfile.ZipFile(path) as z:
        assert z.testzip() is None
        assert all(i.compress_type==zipfile.ZIP_STORED for i in z.infolist())
        assert len(z.namelist())==len(set(z.namelist()))
        return {k:z.read(k) for k in z.namelist()}

def test(directory,real):
    dest.mkdir(parents=True,exist_ok=True)
    files=[directory/i for i in ['precision.tif','precision.png','portrait.tif','gradient.jpg','gradient.webp','gradient.png','range.dng']]
    if real:files+=[Path(real)]
    report={}
    with browser() as (p,errors):
        report['env']=ready(p)
        report['importSeconds']=import_files(p,files)
        path,last=download_zip(p,'full-export','tiff',filename='tiff16')
        results=check_zip(path)
        assert len(results)==len(files)
        report['tiff16']=last
        a=tifffile.imread(files[0])
        for i,name in enumerate(['precision.tif','precision (2).tif','portrait.tif']):
            with tifffile.TiffFile(io.BytesIO(results[name])) as tf:
                page=tf.pages[0]
                assert page.bitspersample==16 and page.samplesperpixel==3
                assert page.tags[34675].value[36:40]==b'acsp'
                image=page.asarray()
            if i==2: expected=np.rot90(a,-1)
            else:expected=a
            assert image.shape==expected.shape,(name,image.shape,expected.shape)
            diff=np.abs(image.astype('int32')-expected)
            record={'steps':int(np.unique(image[:,:,0]).size),'maxLSB':int(diff.max()),'meanLSB':float(diff.mean()),
                    'codes':[int(image[y,x,0]) for y,x in ([(100,100),(100,700)] if i<2 else [(100,667),(700,667)])]}
            report[name]=record
            print(name,record,flush=True)
            assert diff.max()<=2 and record['steps']>1000,(name,record)
        if real:
            name=Path(real).stem+'.tif'
            data=tifffile.imread(io.BytesIO(results[name]))
            assert data.shape==(2832,4240,3)
            report['cameraTIFF']={'shape':list(data.shape),'codes':int(np.unique(data[:,:,1]).size),'dtype':str(data.dtype)}
            assert report['cameraTIFF']['codes']>256
        hashes={name:hashlib.sha256(content).hexdigest() for name,content in results.items()}
        del results
        p.locator('.photo-card').first.click()
        wait_render(p,True)
        for fmt in ['jpeg','png']:
            path,last=download_zip(p,'full-export',fmt,filename='full-'+fmt)
            image=Image.open(io.BytesIO(next(iter(check_zip(path).values()))))
            assert image.format.lower()==fmt and image.size==(1024,768)
            report[fmt]=last
        p.keyboard.press('Escape')
        p.wait_for_function('()=>!af.selection.size')
        if real:p.evaluate("()=>af.select(af.photos.slice(0,-1).map(x=>x.id))")
        path,last=download_zip(p,'web-export','webp','exact',filename='exact')
        report['exact']=last
        data=check_zip(path)
        assert len(data)==7
        for r in last['results']:
            item=Image.open(io.BytesIO(data[r['name']]))
            assert item.size==((1080,1920) if r['name']=='portrait.webp' else (1920,1080)),(r['name'],item.size)
            assert item.format=='WEBP'
        # Use genuine directory/file handles from OPFS without substituting for the native picker.
        record=p.evaluate("""async()=>{
          const directory=await (await navigator.storage.getDirectory()).getDirectoryHandle('write-test',{create:true})
          const original=await directory.getFileHandle('precision.png',{create:true})
          const stream=await original.createWritable();await stream.write('untouched');await stream.close()
          const info=await af.exporter.start(af.photos.slice(0,2),{mode:'full',format:'png'},true,directory)
          const files=[]
          for await(const [name,handle] of directory.entries()){
             const file=await handle.getFile()
             const prefix=[...new Uint8Array(await file.slice(0,8).arrayBuffer())]
             files.push({name,size:file.size,prefix})
          }
          return {files,info,old:await (await original.getFile()).text()}
        }""")
        assert record['old']=='untouched'
        assert len(record['files'])==3
        assert sorted(f['name'] for f in record['files'])==['precision (2).png','precision (3).png','precision.png']
        for f in record['files']:
            if f['name']!='precision.png':assert f['prefix']==[137,80,78,71,13,10,26,10]
        report['opfsStreaming']=record
        # A transferred writable stream with backpressure goes all the way
        # from the GPU worker to the file. Verify the entire output by hash.
        streamed=p.evaluate("""async()=>{
            const folder=await (await navigator.storage.getDirectory()).getDirectoryHandle('strips',{create:true});
            const selected=af.photos.filter((_,i)=>i===0||i===af.photos.length-1);
            const job=await af.exporter.start(selected,{mode:'full',format:'tiff'},true,folder);
            for(const f of job.results) {
                const file=await(await folder.getFileHandle(f.name)).getFile();
                if(file.size!==f.size)throw new Error('Size mismatch');
                const d=new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()));
                f.sha256=Array.from(d,n=>n.toString(16).padStart(2,'0')).join('');
            }
            return job;
        }""")
        for entry in streamed['results']:
            assert entry['maxStripBytes']<=24*1024**2
            assert entry['sha256']==hashes[entry['name']],entry
        if real:assert streamed['results'][-1]['strips']>=2
        report['tiffStreaming']=streamed
        print('Streamed TIFFs match ZIP',[(r['name'],r['strips']) for r in streamed['results']],flush=True)
        cancelled=p.evaluate("""async()=>{
            const folder=await (await navigator.storage.getDirectory()).getDirectoryHandle('stop-batch',{create:true});
            const job=af.exporter.start(af.photos.slice(-1),{mode:'full',format:'tiff'},true,folder);
            let hasFile=false;
            while(!hasFile){
                for await (const name of folder.keys())hasFile=true;
                if(!hasFile)await new Promise(r=>setTimeout(r,16));
            }
            af.exporter.cancel();await job;
            const left=[];
            for await (const name of folder.keys())left.push(name);
            return {left,busy:af.exporter.busy,completed:af.exporter.completed};
        }""")
        assert cancelled==dict(left=[],busy=False,completed=0),cancelled
        report['cancelled']=cancelled
        saved(p);clean(p,errors)
        report['errors']=errors
        write_measurement('exports',report)
        print('Export tests PASS',flush=True)
if __name__=='__main__':test(Path(sys.argv[1]),sys.argv[2] if len(sys.argv)>2 else None)

