"""Cross-platform archive names and collisions against existing files in a real OPFS directory."""
import hashlib,io,sys,unicodedata,zipfile
from PIL import Image
from session import *
chart=Path(sys.argv[1]).resolve()
data=(chart/'gradient.jpg').read_bytes()
names=['CON.jpg','AUX.report.jpg','LPT².jpg','Имя.с.точками.jpg','Город.jpg','город.jpg',
       'Café.jpg','Cafe\u0301.jpg','📷Съёмка'*20+'.jpg','из:б?ра*нное.jpg','семья\u202e.jpg','Город (2).jpg']
with browser() as (p,errors):
    result={'env':ready(p)}
    action(p,'new')
    p.fill('#nameField','На реке. День 1')
    p.keyboard.press('Enter')
    p.wait_for_selector('#board')
    p.locator('#files').set_input_files([dict(name=n,mimeType='image/jpeg',buffer=data) for n in names])
    p.wait_for_function('n=>af.photos.length===n&&!af.imports.size',arg=len(names),timeout=200000)
    saved(p)
    result['received']=p.evaluate("af.photos.map(x=>x.name)")
    action(p,'full-export')
    p.select_option('#dialog #outFormat','jpeg')
    with p.expect_download(timeout=180000) as batch:
        action(p,'zip','#dialog')
    path=Path('exports/names.zip')
    path.parent.mkdir(parents=True,exist_ok=True)
    batch.value.save_as(path)
    result['archive']=batch.value.suggested_filename
    assert result['archive']=='На реке. День 1.zip',result
    with zipfile.ZipFile(path) as f:
        assert f.testzip() is None
        result['names']=p.evaluate("af.exporter.last.results.map(x=>x.name)")
        out=result['names']
        assert len(f.namelist())==len(names)==len(set(x.lower() for x in out))
        assert set(f.namelist())==set(out)
        result['bytes']=[len(n.encode('utf-8')) for n in out]
        assert max(result['bytes'])<=220
        assert out[:8]==['_CON.jpg','_AUX.report.jpg','_LPT².jpg','Имя.с.точками.jpg',
             'Город.jpg','город (2).jpg','Café.jpg','Café (2).jpg'],out
        assert out[9:]==['из_б_ра_нное.jpg','семья_.jpg','Город (2) (2).jpg'],out
        assert all(unicodedata.is_normalized('NFC',x) and '\ufffd' not in x for x in out)
        first=hashlib.sha256(f.read(out[0])).hexdigest()
        for x in out:
            payload=f.read(x)
            with Image.open(io.BytesIO(payload)) as img:
                assert img.format=='JPEG'
                img.load()
            assert hashlib.sha256(payload).hexdigest()==first
        result['sha256']=first
    result['folder']=q=p.evaluate("""async()=>{
        const folder=await (await navigator.storage.getDirectory()).getDirectoryHandle('duplicates',{create:true});
        const empty=await folder.getFileHandle('_con.jpg',{create:true});
        const old=await folder.getFileHandle('Cafe\\u0301.jpg',{create:true});
        const saved=await old.createWritable();await saved.write('original');await saved.close();
        const settings=af.exporter.last.settings;
        const job=await af.exporter.start([af.photos[0],af.photos[6],af.photos[7]],settings,true,folder);
        const keys=[];for await(const k of folder.keys())keys.push(k);
        return {names:job.results.map(r=>r.name),keys,empty:(await empty.getFile()).size,text:await(await old.getFile()).text()};
    }""")
    assert q['empty']==0 and q['text']=='original' and len(q['keys'])==5,q
    assert q['names']==['_CON (2).jpg','Café (2).jpg','Café (3).jpg'],q
    clean(p,errors)
    result['errors']=errors
    write_measurement('filenames',result)
    print('PASS',len(out),'names, longest',max(result['bytes']),'bytes, folder',q['names'])

