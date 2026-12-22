#!/usr/bin/env python3
"""Build an offline HTML edition without writing to the AirFrames release tree."""
import argparse, base64, gzip, hashlib, io, json, os, re, shutil, subprocess, tempfile, zipfile
from pathlib import Path
D = Path(__file__).resolve().parent
p = argparse.ArgumentParser()
p.add_argument('--source',type=Path,default=D.parent)
p.add_argument('--output',type=Path,default=D/'build/AirFrames.html')
local_esbuild=D/'node_modules'/'.bin'/('esbuild.cmd' if os.name=='nt' else 'esbuild')
p.add_argument('--esbuild',type=Path,default=local_esbuild if local_esbuild.is_file() else Path(shutil.which('esbuild') or local_esbuild))
p.add_argument('--workdir',type=Path,default=None)
opts = p.parse_args()
A = opts.source.resolve()
import sys
sys.path.insert(0,str(D.parent/'tools'))
from prepare import materialize
materialize(A)
out = opts.output.resolve()
scratch = tempfile.TemporaryDirectory(prefix='af-standalone-') if not opts.workdir else None
work = opts.workdir.resolve() if opts.workdir else Path(scratch.name)
if work == A or A in work.parents:
    raise ValueError('Use a scratch directory outside of the source tree')
if A in out.parents and not out.is_relative_to(D/'build') and not out.is_relative_to(A/'dist'):
    raise ValueError('Write generated HTML only under standalone/build or dist')
work.mkdir(parents=True,exist_ok=True)
shutil.copytree(A/'src',work/'src',dirs_exist_ok=True)
for f in (A/'wasm').rglob('*.mjs'):
    to=work/f.relative_to(A)
    to.parent.mkdir(parents=True,exist_ok=True)
    to.write_text(re.sub(r'(?m)^//[#@] sourceMappingURL=.*','',f.read_text()))
for f,scope in [('embed.js','core'),('embedded-worker.js','workers'),('proxies.js','engine')]:
    shutil.copyfile(D/f,work/'src'/scope/f)

def b64(data):return base64.b64encode(data).decode('ascii')
def as_json(d):return json.dumps(d,ensure_ascii=False,separators=(',',':'))
def splice(text,a,b,new):
    assert text.count(a)==1,(a,text.count(a))
    i=text.index(a);j=text.index(b,i+len(a))
    return text[:i]+new+text[j:]
def change(text,a,b,n=1):
    assert text.count(a)==n,(a,text.count(a),n)
    return text.replace(a,b)
def source(rel):return (work/'src'/rel).read_text()
def write(rel,text):(work/'src'/rel).write_text(text)

logo='data:image/svg+xml;base64,'+b64((A/'assets/mark.svg').read_bytes())
s=source('main.js')
s='import {prepareBundle} from "./core/embed.js";\n'+s
s=splice(s,"    if(!window.isSecureContext","    const [projects,stored,models,user]", """    if(!window.isSecureContext||!window.indexedDB||!crypto.randomUUID)
      throw new Error('Откройте файл в обычном окне Chrome или Edge и разрешите хранение данных для локальных файлов.');
    const [db,builtins]=await Promise.all([this.db.open(),builtinPresets(),prepareBundle(this.db)]);
""")
s=change(s,'location.pathname+location.search',"location.href.split('#')[0]")
s=change(s,'./assets/mark.svg',logo)
write('main.js',s)
write('ui/common.js',change(source('ui/common.js'),'./assets/mark.svg',logo))
for name,img in [('ui/home.js','first-project'),('ui/board.js','camera')]:
    s="import {art} from '../core/embed.js';\n"+source(name)
    write(name,change(s,'./assets/'+img+'.png', "'+art('"+img+"')+'"))
s=source('ui/preferences.js')
s=change(s,"  navigator.storage.estimate().then(info=>{","  if(!navigator.storage?.estimate){usage.hidden=true;return;}\n  navigator.storage.estimate().then(info=>{")
s=change(s,"Оригиналы, проекты и история находятся в этом профиле браузера. При очистке данных сайта они удалятся.",
         "Копии оригиналов, проекты и история хранятся в этом профиле браузера, отдельно от HTML-файла и настольной версии. Очистка данных браузера удалит их.")
s="import {notices} from '../core/embed.js';\n"+s
s=change(s,'<output id="usage"></output>',"""<output id="usage"></output><a id="licenses" download="AirFrames-OpenSource.zip" style="color:var(--muted);font-size:12px;text-decoration:underline;text-underline-offset:3px" href="#licenses">Лицензии и исходники LibRaw</a>""")
s=change(s,"  const usage=$('#usage',dialog);","  $('#licenses',dialog).onclick=e=>{e.currentTarget.href=notices();};\n  const usage=$('#usage',dialog);")
write('ui/preferences.js',s)
# Display a failed model once. Resizing the dialog to accommodate its error
# must not remove that error and repeatedly schedule the same inference.
s=source('ui/denoise.js')
s=change(s,"      this.redraw();\n    });\n    this.resize.observe", "      if(this.el&&!$('.form-error',this.el))this.redraw();\n    });\n    this.resize.observe")
write('ui/denoise.js',s)
for ui,obj,node in [('detail','ro','viewport'),('denoise','resize','loupe')]:
    f='ui/'+ui+'.js'
    observer='this.'+obj+'.observe(this.'+node
    observe=observer+",{box:'device-pixel-content-box'});"
    write(f,change(source(f),observe,"try{"+observe+"}catch(error){if(!(error instanceof TypeError))throw error;"+observer+");}"))

s=source('core/storage.js')
s=splice(s,'// Catalog descriptors','const request=',"""// The HTML edition keeps its own local catalog. Binary contents are indexed independently.
const stores=['projects','photos','photoData','history','presets','models','preferences','cleanup','routes','ingest','folders','files'];
""")
s=change(s,"indexedDB.open('airframes-local',4)","indexedDB.open('airframes-html',3)")
s=splice(s,"    this.root=await navigator.storage.getDirectory();","    const queued=","")
s=splice(s,"  async store(id,blob,dir=this.originals)","  commitCover(",(D/'catalog.methods.js').read_text())
s=change(s,'await (await this.models.getFileHandle(id)).getFile()', "await this.binary('models',id)")
s=change(s,'this.store(id,file,this.models)',"this.store(id,file,'models')")
s=change(s,'this.models.removeEntry(id)',"this.write({},{files:['models/'+id]})")
s=change(s,'IndexedDB and OPFS have no shared transaction. Only a committed','A descriptor transaction must finish first. Only a committed')
write('core/storage.js',s)

s="import {spawnWorker,enableWindowGPU} from './embed.js';\n"+source('core/pool.js')
s=splice(s,"    const worker=new Worker(","    worker.onmessage=", """    const slot=spawnWorker(this.label+' '+(this.workers.length+1));
    const {worker}=slot;
""")
s=change(s,'    slot.worker.terminate();','    slot.port.close();\n    slot.worker.terminate();')
s=change(s,'    worker.onmessage=({data})=>{','    worker.onmessage=async({data})=>{')
s=change(s,'      slot.task=null;',"""      if(data.name==='NoWorkerGL'&&!slot.local&&!task.transfer.length&&await enableWindowGPU()){
        if(!this.workers.includes(slot)||slot.task!==task)return;
        slot.task=null;
        this.remove(slot);
        this.count=1;
        this.queue.unshift(task);
        this.pump();
        return;
      }
      slot.task=null;""")
s=splice(s,"    const stop=key&&","    return new Promise((resolve,reject)=>{","    const stop=!!(key&&(neural||kind==='presets'||kind==='index'));\n")
s=splice(s,'    for(const {task} of this.workers)if(task?.stop', '    this.queue=this.queue.filter', """    for(const {task,worker} of this.workers)if(task?.stop&&task.key===key&&(!reuse||reuse!==task.reuse))
      worker.postMessage({kind:'supersede',seq:task.seq});
""")
write('core/pool.js',s)

s="import {attachBundle,asset} from './embedded-worker.js';\n"+source('workers/develop.js')
s=change(s,'let renderer, originalDirectory;','let renderer;')
s=change(s,"  renderer??=await createRenderer({lazy:true});\n  const frame=await decode(file,name,{meta});","  const frame=await decode(file,name,{meta});")
s=change(s,"  const {file,name}=data;\n  const meta=await readMetadata(file);",
         "  const {file,name}=data;\n  renderer??=await createRenderer({lazy:true});\n  const meta=await readMetadata(file);")
s=splice(s,'  originalDirectory??=', 'async function prepare(data,level,signal)',"""  return asset('originals',data.id);
}
""")
s=change(s,'via OPFS','from IndexedDB')
s=splice(s,'let chain=Promise.resolve();','  chain=chain.then(async()=>{',"""let chain=Promise.resolve(),active=0,superseded=0;
self.onmessage=({data:{seq,kind,payload,stop}})=>{
  if(kind==='bundle'){attachBundle(payload);return;}
  if(kind==='supersede'){
    if(active===seq)superseded=seq;
    return;
  }
  const check=()=>{
    if(stop&&superseded===seq)throw new DOMException('Заменено новым запросом','AbortError');
  };
""")
s=change(s,"      const value=await perform(kind,payload,info=>","      active=seq;\n      const value=await perform(kind,payload,info=>")
s=change(s,"      const transfer=[];", """      if(stop&&superseded===seq){value?.bitmap?.close();check();}
      const transfer=[];""")
s=change(s,"    }\n  });\n};", "    } finally {active=0;}\n  });\n};")
s=s.replace('self.onmessage','__afEndpoint.onmessage').replace('self.postMessage','__afEndpoint.postMessage')
s=change(s,"let chain=Promise.resolve(),active=0,superseded=0;", """let chain=Promise.resolve(),active=0,superseded=0,disposed=false;
if(typeof document!=='undefined')__afEndpoint.stopEngine=()=>{
  disposed=true;
  chain.finally(()=>{
    const gl=renderer?.gpu.gl;
    trim();
    renderer?.dispose();
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return network.dispose();
  }).catch(()=>{});
};""")
s=change(s,"if(stop&&superseded===seq)throw", "if(disposed||(stop&&superseded===seq))throw")
write('workers/develop.js',s)


# ORT's default build has a runtime-resolved module import. Give esbuild a
# statically resolvable path so it includes the actual matching JSEP factory.
# The only top-level await in the loader is exclusive to Node worker_threads.
ort=work/'wasm/ort/ort.min.mjs'
ort.write_text(change(ort.read_text(),'import(/*webpackIgnore:true*/ /*@vite-ignore*/e)', 'import("./ort-wasm-simd-threaded.jsep.mjs")'))
glue=work/'wasm/ort/ort-wasm-simd-threaded.jsep.mjs'
glue.write_text(change(glue.read_text(),'if(isNode)isPthread=(await import("worker_threads")).workerData==="em-pthread";',''))

# The pre-existing pixel math, model weights, profile, XML and decoder bytes
# are retained. Resource loading has no path relative to the user's filesystem.
s=source('engine/decode.js')
s="import {unpack} from '../workers/embedded-worker.js';\n"+s
s=change(s,'instance??=makeDecoder().catch(',
            "instance??=unpack('libraw').then(bytes=>makeDecoder({wasmBinary:new Uint8Array(bytes),locateFile:name=>name})).catch(")
write('engine/decode.js',s)
s=source('engine/gpu.js')
s=change(s,"throw new Error('Для проявки нужны WebGL 2 и EXT_color_buffer_float. Включите аппаратное ускорение в браузере.');",
         "throw new DOMException('Для проявки нужны WebGL 2 и EXT_color_buffer_float. Включите аппаратное ускорение или откройте файл в Chrome или Edge.','NoWorkerGL');")
shader_map={f.stem:f.read_text() for f in sorted((A/'src/shaders').glob('*.glsl'))}
assert len(shader_map)==23
s=splice(s,'async function shaderFiles(){','export async function createGPU(', """async function shaderFiles(){
  const embedded="""+as_json(shader_map)+""";
  for(const key of [...shaderNames,'area']) if(!embedded[key]) throw new Error('Отсутствует GLSL · '+key);
  return embedded;
}
""")
write('engine/gpu.js',s)
s="import {unpack} from '../workers/embedded-worker.js';\n"+source('engine/export.js')
s=splice(s,'  icc??=await fetch(','  // Classic TIFF', "  icc??=await unpack('profile');\n")
write('engine/export.js',s)
s=source('xmp/presets.js')
presets={f.name:f.read_text() for f in sorted((A/'src/xmp/presets').glob('*.xmp'))}
assert len(presets)==10
s=splice(s,'    const response=await fetch(', '  }));',"""    const xml=embedded[file];
    if(!xml)throw new Error('Не найден '+file);
    return {...parseXMP(xml,file),builtin:true};
""")
s=change(s,'export async function builtinPresets() {','export async function builtinPresets() {\n  const embedded='+as_json(presets)+';')
write('xmp/presets.js',s)
s="import {asset,unpack} from '../workers/embedded-worker.js';\n"+source('engine/onnx.js')
s=splice(s,'  if(!runtime) runtime=import(', '  return runtime;',"""  if(!runtime)runtime=(async()=>{
    const [ort,modelRuntime]=await Promise.all([import('../../wasm/ort/ort.min.mjs'),unpack('ort')]);
    // esbuild resolves the JSEP loader and the binary arrives as local bytes.
    ort.env.wasm.numThreads=1;
    ort.env.wasm.proxy=false;
    ort.env.wasm.wasmBinary=new Uint8Array(modelRuntime);
    ort.env.logLevel='error';
    return ort;
  })().catch(error=>{runtime=null;throw error;});
""")
s=splice(s,"  if(builtin) {","function tensorLayout(", """  if(builtin)return new Uint8Array(await unpack(id));
  return new Uint8Array(await (await asset('models',id)).arrayBuffer());
}
""")
s=change(s,'    progress?.(++done,total);',"""    // Without SharedArrayBuffer a cancellation arrives as an ordinary worker event.
    // Yield between tiles even when a synchronous WASM provider resolves immediately.
    if(progress&&done+1<total){
      if(globalThis.scheduler?.yield)await globalThis.scheduler.yield();
      else await new Promise(r=>setTimeout(r,0));
    }
    progress?.(++done,total);""")
# ORT retains configuration globally once the session has been initialized.
s=change(s,'    this.ort=ort;', '    ort.env.wasm.wasmBinary=undefined;\n    this.ort=ort;')
write('engine/onnx.js',s)

# Fail closed when a new desktop asset is added without a corresponding packing rule.
for f in (work/'src').rglob('*.js'):
    t=f.read_text()
    for token in ["fetch(","import.meta.url","./assets/","navigator.storage.getDirectory(","SharedArrayBuffer("]:
        if token in t:raise ValueError(str(f)+' contains '+token)
def bundle(entry,name,global_name=None):
    path=work/(name+'.bundle.js')
    args=[str(opts.esbuild.resolve()),'src/'+entry,'--bundle','--platform=browser','--target=es2022',
          '--format=iife','--charset=utf8','--legal-comments=inline','--tree-shaking=true',
          '--define:import.meta.url=globalThis.location.href','--define:globalThis.process=undefined',
          '--external:module','--external:fs','--external:worker_threads','--external:path','--external:url',
          '--metafile='+name+'.meta.json','--outfile='+str(path)]
    if global_name:args+=['--global-name='+global_name]
    subprocess.run(args,cwd=work,check=True)
    info=json.loads((work/(name+'.meta.json')).read_text())
    result=next(iter(info['outputs'].values()))
    assert all(imp['path'] in ('module','fs','worker_threads','path','url') for imp in result['imports']),result['imports']
    return path.read_bytes()
worker=(b'(function(start){if(typeof document==="undefined")start(self);else document.currentScript.instantiateAirFrames=start;})(function(__afEndpoint){\n'
        +bundle('workers/develop.js','worker')+b'\n});')
main=bundle('main.js','main','AirFrames').decode().replace('\r\n','\n')
assert not re.search(r'</script\b',main,re.I)
assert 'AirFrames S' in main and 'ONNX Runtime Web v1.' in worker.decode()
assert 'ortWasmThreaded' in worker.decode()
assert 'ONNX Runtime Web v1.' not in main


def notices():
    data=io.BytesIO()
    with zipfile.ZipFile(data,'w') as z:
        def add(name,payload):
            info=zipfile.ZipInfo(name,(2026,12,16,0,0,0))
            info.external_attr=(0o100755 if name.endswith('.sh') else 0o100644)<<16
            z.writestr(info,payload,compress_type=zipfile.ZIP_DEFLATED,compresslevel=9)
        t=(A/'THIRD_PARTY.md').read_text().split('## Сервер')[0]
        t=t.replace('[методика](tests/README.md)','методика')
        t=re.sub(r'\[([^\]]+)\]\(tests/README\.md\)',r'\1',t)
        t+='\n## AirFrames HTML\n\nДекодер, встроенные модели и цветовой профиль упакованы в HTML без изменения двоичных данных. Исходный код LibRaw доступен в каталоге wasm/src. Сборка сохраняет лицензию CDDL 1.0.\n'
        add('THIRD_PARTY.md',t.encode())
        for path in sorted([*(A/'wasm/src').iterdir(),*(A/'licenses').iterdir(),A/'assets/sRGB.icc']):
            if path.is_file() and not path.name.startswith('go'):
                add(path.relative_to(A).as_posix(),path.read_bytes())
        add('SHA256SUMS',''.join(hashlib.sha256(z.read(name)).hexdigest()+'  '+name+'\n' for name in z.namelist()).encode())
    return data.getvalue()

# Script data is deliberately kept separate from executable JavaScript. No photo,
# catalog id, path to the machine, user data or source map is part of this file.
def binary(key,data,compress=True):
    if compress:data=gzip.compress(data,compresslevel=9,mtime=0)
    encoded=b64(data)
    lines='\n'.join(encoded[i:i+8192] for i in range(0,len(encoded),8192))
    return '<script type="application/x-airframes" id="packed-'+key+'" data-size="'+str(len(data))+'">\n'+lines+'\n</script>'
parts=[binary('worker',worker),
    binary('libraw',(A/'wasm/libraw.wasm').read_bytes()),
    binary('ort',(A/'wasm/ort/ort-wasm-simd-threaded.jsep.wasm').read_bytes()),
    binary('profile',(A/'assets/sRGB.icc').read_bytes())]
for key in ['airframes-s','airframes-d']:parts.append(binary(key,(A/('wasm/'+key+'.onnx')).read_bytes()))
for key in ['camera','first-project']:parts.append(binary(key,(A/('assets/'+key+'.png')).read_bytes(),False))
parts.append(binary('notices',notices(),False))
page=(A/'index.html').read_text()
styles=re.findall(r'<link rel="stylesheet" href="(styles/[^"]+)">',page)
assert len(styles)==9
css='\n'.join((A/cssfile).read_text() for cssfile in styles)
for font in ['cyrillic','latin']:
    rel='assets/fonts/'+font+'.woff2'
    css=change(css,'../'+rel,'data:font/woff2;base64,'+b64((A/rel).read_bytes()))
assert '../assets/' not in css and '</style' not in css
page=change(page,'./assets/mark.svg',logo)
page=splice(page,'  <link rel="preload" as="font" type="font/woff2" crossorigin href="./assets/fonts/cyrillic.woff2"','</head>', '<style>\n'+css+'\n</style>\n')
main='\n'+main+'\n'
script_hash="' '".join('sha256-'+b64(hashlib.sha256(src).digest()) for src in (main.encode(),worker))
policy="default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; script-src '"+script_hash+"' 'wasm-unsafe-eval' blob:; worker-src blob:; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; connect-src 'none'"
page=change(page,'<meta charset="utf-8">','<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="'+policy+'">\n  <meta name="application-name" content="AirFrames">\n  <meta name="version" content="1.2.0 HTML">\n  <!-- AirFrames offline. Third-party notices and LibRaw sources are included in Settings. -->')
page=change(page,'<script type="module" src="./src/main.js"></script>',
            '<noscript>Разрешите JavaScript и откройте AirFrames.html в Chrome или Edge.</noscript>\n'+'\n'.join(parts)+'\n<script>'+main+'</script>')
assert not any(term in page for term in ('src="./','href="./','sourceMappingURL='))
data=page.encode()
out.parent.mkdir(parents=True,exist_ok=True)
new=out.with_suffix('.part')
new.write_bytes(data)
new.chmod(0o644)
new.replace(out)
print('Output:',out.name,len(data),'bytes, SHA-256',hashlib.sha256(data).hexdigest())

