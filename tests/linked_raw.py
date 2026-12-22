"""Check header-only indexing against already decoded camera files in this browser."""
from zipfile import ZipFile
import json
from field_workflow import reload
from import_safety import picker
from metadata_export import download
from metadata_schema import validate


def linked(p,files,output):
    expected=p.evaluate("""()=>Object.fromEntries(af.photos.map(({originalName:name,meta:m})=>
        [name,[m.width,m.height,m.orientation,m.make,m.model,m.focal,m.iso,m.aperture,m.rawChannels,
          m.roll,m.pitch,m.lens]]))""")
    assert sorted(expected)==sorted(f.name for f in files)
    p.evaluate("async()=>{await af.goHome();await af.createProject('Карты · только индекс')}")
    picker(p,list(files))
    p.evaluate("""async()=>{
        const root=await navigator.storage.getDirectory();
        const card=await root.getDirectoryHandle('Samples',{create:true});
        for(const f of cardFiles.files){
            const file=await card.getFileHandle(f.name,{create:true});
            await f.stream().pipeTo(await file.createWritable());
        }
        await af.linked.pick(card);
        if(af.errorLog.length)throw Error(af.errorLog[0]);
    }""")
    reload(p)
    stats=p.evaluate("""async()=>Promise.all(af.photos.map(async x=>{
        const m=x.meta;
        const b=await createImageBitmap(x.thumb);
        const edge=Math.max(b.width,b.height);
        b.close();
        if(!m.previewOnly||m.linearBits||m.proxy||m.headerBytes<=0||!x.tile?.length||edge>480)
            throw Error('Missing or unbounded header preview: '+x.name);
        for(const dir of [af.db.originals,af.db.proxies]){
            if(!dir)continue;
            try{await dir.getFileHandle(x.id);throw Error('Duplicate original or proxy');}
            catch(e){if(e.name!=='NotFoundError')throw e;}
        }
        if(!af.db.originals&&(await af.db.get('files','originals/'+x.id)||await af.db.get('files','linear/'+x.id)))
            throw Error('Duplicate IndexedDB blob');
        return [x.originalName,[m.width,m.height,m.orientation,m.make,m.model,m.focal,m.iso,m.aperture,m.rawChannels,
          m.roll,m.pitch,m.lens],
          m.headerBytes,m.size];
    }))""")
    assert len(stats)==len(expected)
    for filename,values,consumed,size in stats:
        assert values==expected[filename],(filename,values,expected[filename])
        assert 0<consumed<min(2*1024**2,size),(filename,consumed,size)
        print('PASS',filename,'LibRaw header reads',consumed,'of',size,'bytes. Matches full RAW',values[:3])
    zipped=download(p,output/'Headers.zip',"""()=>af.exporter.start(af.photos,{
        reconstruction:true,title:'Headers',jsonOnly:true,mode:'full',format:'jpeg',
        original:true,separate:true,neutral:true,destination:'zip',metadata:{time:'original'}})""")
    validate(zipped)
    with ZipFile(zipped) as z:
        records=json.loads(z.read('Headers/metadata.json'))['photos']
        assert len(records)==len(expected)
        for rec in records:
            width,height,orientation,*_=expected[rec['originalFileName']]
            if orientation>=5:
                width,height=height,width
            assert (rec['originalWidth'],rec['originalHeight'])==(width,height)
            assert rec['geometry']['source']=='libraw-header'
            assert [rec['rollDeg'],rec['pitchDeg'],rec['lensModel']]==expected[rec['originalFileName']][-3:]
            if rec['cameraId']=='pentax-k-3-mark-iii-monochrome':
                assert rec['monochrome'] and rec['azimuthDeg'] is None
    assert p.evaluate('af.photos.every(x=>x.meta.previewOnly&&!x.meta.linearBits)&&!af.errorLog.length')
