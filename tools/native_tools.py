"""Bundle the unmodified Windows FFmpeg executable from a hash-pinned wheel."""
from pathlib import Path
import hashlib, os, shutil, subprocess, sys, tempfile, zipfile
from stage import ROOT, APP

WHEEL="imageio_ffmpeg-0.6.0-py3-none-win_amd64.whl"
SHA="02fa47c83703c37df6bfe4896aab339013f62bf02c5ebf2dce6da56af04ffc0a"
PROGRAM="imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v7.1.exe"
DIGEST="2ce797a0f88d7f067180338fb227f7b1928ea727bd9a4d7a1d022f7c52af71a3"

def require_digest(path,sha):
    if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest()!=sha:
        raise ValueError(f"Invalid digest for {path.name}")

def place_ffmpeg(binaries):
    cache=ROOT/'build/codec'
    cache.mkdir(parents=True,exist_ok=True)
    file=cache/WHEEL
    if not file.exists():
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            req=Path(tmp)/'requirements.txt'
            req.write_text(f'imageio-ffmpeg==0.6.0 --hash=sha256:{SHA}\n',encoding='ascii')
            subprocess.run([sys.executable,'-m','pip','download','--only-binary=:all:',
                '--no-deps','--platform','win_amd64','--dest',tmp,'--require-hashes','-r',req],check=True)
            require_digest(Path(tmp)/WHEEL,SHA)
            (Path(tmp)/WHEEL).replace(file)
    require_digest(file,SHA)
    with zipfile.ZipFile(file) as z:
        with z.open(PROGRAM) as data,(cache/'ffmpeg.exe').open('wb') as out:
            shutil.copyfileobj(data,out)
    require_digest(cache/'ffmpeg.exe',DIGEST)
    for app in binaries.values():
        dest=app.parent/'ffmpeg.exe'
        shutil.copyfile(cache/'ffmpeg.exe',dest)
        require_digest(dest,DIGEST)

def package_desktop(binaries):
    from archive import documents, write_archive
    root=APP+' Desktop/'
    for arch,path in binaries.items():
        name={'amd64':'Windows-Desktop','arm64':'Windows-Desktop-ARM64',
              'intel155h':'Intel-Core-Ultra-7-155H-Exclusive'}[arch]
        rows=[(root+path.name,path,True),(root+'ffmpeg.exe',path.parent/'ffmpeg.exe',True),
              (root+'benchmark_windows_gpu.bat',ROOT/'benchmark_windows_gpu.bat',False),
              (root+'DESKTOP.md',ROOT/'desktop/README.md',False)]
        rows.extend((root+entry,p,mode) for entry,p,mode in documents(windows=True))
        write_archive(name,rows)
