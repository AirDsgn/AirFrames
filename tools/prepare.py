"""Collect only public application code. Keep tests, sources and licenses off HTTP."""
from pathlib import Path
import hashlib, shutil, json
ROOT=Path(__file__).resolve().parents[1]
DEFAULT=ROOT/"build/runtime"
EXTENSIONS={
    'assets':{'.png','.svg','.icc','.woff2'},
    'styles':{'.css'},
    'src':{'.js','.glsl','.xmp'},
    'wasm':{'.mjs','.wasm','.onnx'}
}

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def materialize(source=ROOT):
    import gzip, tempfile
    d=source/'wasm/ort'
    out=d/'ort-wasm-simd-threaded.jsep.wasm'
    digest='2e0a3d0e3f6b7c13ecfaba38c13691fd19c9ed470e72f9d7d8416ca59ab6dbcd'
    if out.is_file() and sha(out)==digest:return out
    data=gzip.decompress((d/'runtime.wasm.gz').read_bytes())
    if hashlib.sha256(data).hexdigest()!=digest:raise ValueError('Unexpected ONNX Runtime SHA-256')
    with tempfile.NamedTemporaryFile(dir=d,delete=False) as f:
        f.write(data)
    Path(f.name).replace(out)
    return out

def resources(source):
    materialize(source)
    yield source/'index.html'
    for folder,suffixes in EXTENSIONS.items():
        for p in sorted((source/folder).rglob('*')):
            rel=p.relative_to(source)
            if p.is_symlink():raise ValueError('Symbolic link in source tree: '+str(rel))
            if not p.is_file() or p.suffix not in suffixes:continue
            if any(part.startswith('.') for part in rel.parts):continue
            if folder=='wasm' and rel.parts[1:-1] not in [(),('ort',)]:continue
            yield p

def stage(source,dest):
    files={}
    for p in resources(source):
        rel=p.relative_to(source).as_posix()
        dst=dest/'public'/rel
        dst.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(p,dst)
        files[rel]=sha(dst)
    for name in ['index.html','assets/mark.svg','src/main.js','wasm/libraw.wasm','wasm/airframes-s.onnx',
                 'wasm/airframes-d.onnx','wasm/ort/ort-wasm-simd-threaded.jsep.wasm']:
        if name not in files:raise FileNotFoundError(name)
    if sum(f.endswith('.xmp') for f in files)!=10:raise ValueError('Expected ten Mono Magic presets')
    return files


def generate(dest=DEFAULT,check_js=False,desktop=False):
    files=stage(ROOT,Path(dest))
    if not desktop:return files
    # Stage isolated Desktop code. No access to native endpoints is added
    # to the portable/localhost builds or to a user-created Web project.
    src=Path(dest)/'public/src'
    for name,target in [('advanced.glsl','shaders/advanced.glsl'),('accelerate.js','engine/accelerate.js')]:
        shutil.copyfile(ROOT/'desktop'/name,src/target)
        files['src/'+target]=sha(src/target)
    def patch(name,old,new):
        path=src/'engine'/name
        js=path.read_text(encoding='utf-8')
        if js.count(old)!=1:raise ValueError('Check Desktop integration in '+name+': '+old)
        path.write_text(js.replace(old,new),encoding='utf-8',newline='\n')
        files['src/engine/'+name]=sha(path)
    patch('gpu.js',"'color','basic','sharpen'","'color','basic','advanced','sharpen'")
    patch('render.js','toneOn&&colorOn&&!localOn&&!advancedColor','toneOn&&colorOn&&!localOn')
    patch('render.js',"run(combined?'basic':'color'","run(combined?(advancedColor?'advanced':'basic'):'color'")
    patch('export.js','let icc;', '''import {surfaceExport} from './accelerate.js';
let icc;''')
    patch('export.js',"  const high=format==='tiff';",'''  const direct=await surfaceExport(engine,source,s,options,{w,h,crop,focus,size},progress);
  if(direct)return direct;
  const high=format==='tiff';''')
    return files
