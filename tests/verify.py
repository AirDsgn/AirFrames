"""Local reproducible checks. No downloads. See README.md in this directory."""
import argparse
from contextlib import contextmanager
from pathlib import Path
import hashlib,json,os,platform,re,subprocess,sys,time
from urllib.request import urlopen

here=Path(__file__).resolve().parent
root=here.parent
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('results',type=Path,help='new directory outside AirFrames')
parser.add_argument('--suite',choices=['quick','standard','full'],default='quick')
parser.add_argument('--sony',nargs=2,metavar=('sample-a.ARW','sample-b.ARW'),type=Path)
parser.add_argument('--a7v',nargs=2,metavar=('ARW6','LOSSLESS'),type=Path,
                    help='Sony ILCE-7M5 samples (3_2) and (4_3), in that order')
parser.add_argument('--previous',type=Path,help='previous unpacked AirFrames directory for the --a7v migration test')
parser.add_argument('--cameras',type=Path,help='directory with the 11 files from camera_inputs.py')
parser.add_argument('--webgpu',action='store_true',help='also run the two longer WebGPU inferences')
parser.add_argument('--zip64',action='store_true',help='also create and validate a >4 GiB archive')
parser.add_argument('--native',action='store_true',help='launch the bundled native server')
opt=parser.parse_args()
work=opt.results.resolve()
if work==root or root in work.parents:parser.error('Use a results directory outside the application.')
if work.exists() and (not work.is_dir() or any(work.iterdir())):parser.error('Results directory is not empty.')
cameras=opt.cameras.resolve() if opt.cameras else None
sony=[p.resolve() for p in opt.sony or []]
a7v=[p.resolve() for p in opt.a7v or []]
previous=opt.previous.resolve() if opt.previous else None
if a7v:
    for f,code in zip(a7v,('3_2','4_3')):
        if not f.is_file() or f.suffix.lower()!='.arw' or code not in f.name:
            parser.error('Expected an ILCE-7M5 '+code+' sample.')
if previous and (not a7v or not (previous/'start.sh').is_file() or previous==root):
    parser.error('--previous requires --a7v and a different unpacked editor containing start.sh')
if sony and (sony[0]==sony[1] or not all(p.is_file() and p.suffix.lower()=='.arw' for p in sony)):
    parser.error('Use two different ZV-E1 ARW files.')
if cameras and not cameras.is_dir():parser.error('Camera sample directory does not exist.')
work.mkdir(exist_ok=True,parents=True)
logs=work/'logs'
logs.mkdir()
chart=work/'fixtures'
series=work/'mixed'
def fingerprint():
    files=[root/'index.html',root/'start.sh',root/'start.bat']
    for folder in ['assets','styles','src','wasm','server','runtime','tests']:
        files.extend(f for f in (root/folder).rglob('*') if f.is_file() and
          '__pycache__' not in f.parts and f.suffix!='.pyc' and not f.name.startswith('.') and f.suffix!='.md')
    return {f.relative_to(root).as_posix():hashlib.sha256(f.read_bytes()).hexdigest() for f in sorted(files)}

source=fingerprint()
status={'suite':opt.suite,'sony':[f.name for f in sony],'a7v':[f.name for f in a7v],'tests':[],'sourceSHA256':source}
def record():
    (work/'run.json').write_text(json.dumps(status,indent=2,ensure_ascii=False)+'\n',encoding='utf-8')

@contextmanager
def local_server():
    if opt.native:
        machine=platform.machine().lower()
        arch={'x86_64':'amd64','aarch64':'arm64'}.get(machine,machine)
        osname=platform.system().lower()
        if osname=='darwin':
            binary=root/'dist/macos/AirFrames.app/Contents/MacOS/AirFrames'
        else:
            binary=root/'dist'/(osname+'-'+arch)/('AirFrames.exe' if os.name=='nt' else 'AirFrames')
        cmd=[binary,'--serve','0']
    else:
        cmd=[sys.executable,'-B',root/'server'/'serve.py','--port','0','--no-open']
    with (logs/'server.log').open('wt') as log:
        proc=subprocess.Popen(cmd,stdout=subprocess.PIPE,stderr=log,text=True)
        try:
            start=proc.stdout.readline()
            found=re.search(r'http://(?:localhost|127\.0\.0\.1):[0-9]+/',start)
            if not found:raise RuntimeError('Launch failed. See logs/server.log')
            url=found[0]
            with urlopen(url,timeout=8) as page:
                assert page.status==200
                headers=dict((k,page.headers.get(k)) for k in ['Cross-Origin-Opener-Policy','Cross-Origin-Embedder-Policy','Cross-Origin-Resource-Policy'])
                assert list(headers.values())==['same-origin','require-corp','same-origin']
                status['server']=dict(type='native' if opt.native else 'python',headers=headers)
            print(start.strip(),flush=True)
            yield url
        finally:
            if proc.poll() is None:proc.terminate()
            try:proc.wait(timeout=5)
            except subprocess.TimeoutExpired:proc.kill();proc.wait()
            proc.stdout.close()

def run(name,*args,**extras):
    prefix='%02d-%s'%(1+len(status['tests']),name)
    print(prefix,end=' ',flush=True)
    env={k:v for k,v in os.environ.items() if not k.startswith('AF_') and k!='PYTHONOPTIMIZE'}
    env.update(AIRFRAMES_URL=url,OMP_NUM_THREADS='2',OPENBLAS_NUM_THREADS='1',PYTHONDONTWRITEBYTECODE='1',**extras)
    start=time.monotonic()
    file=logs/(prefix+'.log')
    with file.open('w') as output:
        code=subprocess.call([sys.executable,'-B','-u',here/(name+'.py'),*map(str,args)],
                             cwd=work,env=env,stdout=output,stderr=subprocess.STDOUT)
    t=round(time.monotonic()-start,3)
    status['tests'].append(dict(test=name,log='logs/'+file.name,seconds=t,code=code))
    record()
    if code:
        print('FAIL',file)
        print(file.read_text(errors='replace')[-1500:])
        raise SystemExit(1)
    print('PASS',t,'s',flush=True)

with local_server() as url:
    run('fixtures',chart)
    run('dynamic',chart,*(sony or ['--synthetic-only']))
    run('effects')
    run('presets',sony[0] if sony else chart/'precision.tif')
    run('context',chart)
    if sony:run('sony',*sony)
    if cameras:run('cameras',cameras,*sony,*a7v)
    if a7v:
        run('crop_editor',*a7v)
        run('sony_crop_export',*a7v)
        if previous:run('catalog_upgrade',previous,a7v[1])
    if opt.suite!='quick':
        run('board_controls',chart)
        run('crop_layout',chart)
        run('board_layout',chart)
        for name in ['transfer','web_geometry','saliency','resample','coverage','presence','seams','tensors','quality']:run(name)
        for name in ['bitdepth','profiles','viewport','preview_graph','comparison','cover','catalog','cleanup','filenames','cancel_release','histogram','visibility','recovery','dpi']:run(name,chart)
        for model in ['airframes-s','airframes-d']:run('noise',chart,'swiftshader',model)
        run('proofs',chart,*sony[:1])
        run('exports',chart,*sony[:1])
        run('responsive',chart,'responsive-final')
        run('shelf')
        if sony:
            run('interactions',chart,sony[0])
            run('audit','final',*sony)
    if opt.suite=='full':
        run('mixed_inputs',series,*(['--archive',work/'exports/tiff16.zip'] if sony else []))
        run('priority',series)
        run('import_selection',series)
        run('import_activity',series,50,AF_LABEL='activity-finished')
        run('import_activity',series,50,AF_COMPOSITOR='cpu',AF_LABEL='activity-finished-cpu')
        run('stress',series,50,2,AF_COMPOSITOR='cpu',AF_LABEL='stress-verified')
        run('stress',series,50,0,AF_MOTION_ONLY='1',AF_LABEL='motion-native')
        run('stress',series,50,0,AF_COMPOSITOR='cpu',AF_EXACT='1',AF_LABEL='stress-exact')
        run('release',chart)
        run('mtf',chart,AF_LABEL='mtf-guard')
        run('mtf',chart,AF_ANGLE='37',AF_LABEL='mtf-angle37')
        run('large',chart)
    if opt.webgpu:
        for model in ['airframes-s','airframes-d']:run('noise',chart,'webgpu',model)
    if opt.zip64:run('zip64')
if fingerprint()!=source:raise SystemExit('The application or tests changed while this suite was running.')
status['completed']=True
record()
print('PASS',len(status['tests']),'scenarios in',work,flush=True)

