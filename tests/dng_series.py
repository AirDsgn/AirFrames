"""Repeatable end-to-end DNG batch measurement in a disposable browser profile.

Run after tools/build.py --check. Accepts local DNGs, with no upload, account
or external data source. Only aggregate timings and file digests are printed.
"""
import argparse
from collections import Counter
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from PIL import Image
from bridgeqa import editor, picker
from field_workflow import attach, ready


def measure(page,paths,count):
    attach(page)
    page.evaluate("()=>af.createProject('DNG')")
    picker(page,paths)
    info=page.evaluate("""async()=>{
        const start=performance.now();
        const ok=await af.addFiles([...cardFiles.files]);
        return {ok,n:af.photos.length,seconds:(performance.now()-start)/1000};
    }""")
    assert info['ok'] and info['n']==len(paths),info
    info['fps']=info['n']/info['seconds']
    page.evaluate("""n=>{
      const items=af.photos.slice(0,n);
      for(const photo of items)photo.state={...photo.state,
        Exposure2012:.46,Contrast2012:21,Highlights2012:-52,Shadows2012:34,Whites2012:-22,Blacks2012:-15};
      af.select(items.map(p=>p.id));af.board.fit();
    }""",count)
    ready(page,'!!af.inspector.hist',120)
    with page.expect_download(timeout=3600000) as pending:
        output=page.evaluate("""async()=>{
          const at=performance.now();
          const result=await af.exporter.start(af.selected,{mode:'long',format:'jpeg',quality:.88,sharp:true,
            metadata:{exif:true,camera:true,time:'original'}});
          return {n:result.results.length,seconds:(performance.now()-at)/1000,
            peakTextureBytesPerWorker:Math.max(...result.results.map(x=>x.gpuPeak)),
            paths:result.results.map(x=>x.renderPath||'tiles')};
        }""")
    # Do not include names, camera ids, the GPU driver string, free memory
    # or photo metadata in a report that users may want to share.
    stats=page.evaluate("""()=>{
        const clean=r=>{
          if(!r)return null;
          const counts=['count','minimum','frames','gpu','gpuIndex','mono','cpu','web','direct','checks'];
          const steps=['read','raw','develop','encode','store','write'];
          const totals=Object.fromEntries(counts.map(k=>[k,r[k]||0]));
          const avgMs=Object.fromEntries(steps.map(k=>[k,Math.round((r[k]||0)/Math.max(1,r.frames))]));
          return {...totals,avgMs,switched:!!r.switched,limited:!!r.limited};
        };
        return [clean(af.importReport),clean(af.exportReport)];
    }""")
    info['report'],output['report']=stats
    output['paths']=dict(Counter(output['paths']))
    assert output['n']==count
    output['fps']=count/output['seconds']
    digests=[]
    with ZipFile(pending.value.path()) as z:
        assert len(z.namelist())==count
        for name in z.namelist():
            data=z.read(name)
            with Image.open(BytesIO(data)) as image:
                image.load()
                assert image.format=='JPEG' and max(image.size)==1920
            digests.append(sha256(data).digest())
    # Independent of worker order and ZIP timestamps, includes the EXIF bytes.
    output['batchDigest']=sha256(b''.join(sorted(digests))).hexdigest()
    if page.locator('[data-action=auto-light]').count():
        page.locator('[data-action=auto-light]').click()
        ready(page,'!!af.lastAutoLight',300)
        auto=page.evaluate('af.lastAutoLight')
        assert auto['count']==count
    else:auto=None
    assert not page.evaluate('af.errorLog.length')
    return {'inputBytes':sum(p.stat().st_size for p in paths),'import':info,'export':output,'autoLight':auto}


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('dng',type=Path,nargs='+')
    cli.add_argument('--native',action='store_true',help='test Desktop assets in headless Chromium')
    cli.add_argument('--repeat',type=int,default=1)
    cli.add_argument('--export',type=int)
    args=cli.parse_args()
    paths=[p.resolve(strict=True) for p in args.dng]*args.repeat
    count=len(paths) if args.export is None else args.export
    if not all(p.suffix.lower()=='.dng' for p in paths) or not 2<=count<=len(paths):
        cli.error('Provide DNG files and select at least two frames to export as a ZIP.')
    with TemporaryDirectory() as tmp,editor(native=args.native,profile=tmp) as p:
        print(json.dumps(measure(p,paths,count),indent=2))
