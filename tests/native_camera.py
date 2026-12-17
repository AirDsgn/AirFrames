"""Build the native reference with GCC and the pinned, unmodified sources.
This is independent of the Emscripten wrapper and browser image path.
"""
import hashlib, os, re, subprocess, tarfile, tempfile
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

def build():
    folder=Path(__file__).resolve().parent
    archive=folder.parent/'wasm/src/libraw.tar.gz'
    source=folder/'reference.cpp'
    sha=hashlib.sha256(archive.read_bytes()).hexdigest()
    assert sha=='83626bd442484611d6c1e525858e3e3dc8e61b844e65b6498ec11b9a99963636'
    root=Path('measurement-bin').resolve()
    root.mkdir(exist_ok=True)
    exe=root/('native-'+sha[:12]+'-'+hashlib.sha256(source.read_bytes()).hexdigest()[:12])
    if exe.is_file():return exe
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        with tarfile.open(archive) as pkg:
            pkg.extractall(tmp,filter='data')
        src=next(Path(tmp).glob('LibRaw-*'))
        lines=(src/'Makefile.am').read_text().split('lib_libraw_a_SOURCES =')[1].split('lib_libraw_r_a_CXXFLAGS')[0]
        files=re.findall(r'src/[\w/]+\.cpp',lines)
        assert 'src/decoders/sony_arw6.cpp' in files and len(files)>75
        flags=[os.getenv('CXX','g++'),'-std=c++17','-O2','-w','-I'+str(src),'-DLIBRAW_NOTHREADS','-DUSE_JPEG','-DUSE_JPEG8','-DUSE_ZLIB']
        def compile_one(name):
            obj=Path(tmp)/(name.replace('/','-')+'.o')
            subprocess.run([*flags,'-c',str(src/name),'-o',str(obj)],check=True)
            return str(obj)
        with ThreadPoolExecutor(max_workers=min(4,os.cpu_count() or 1)) as pool:
            objects=list(pool.map(compile_one,files))
        out=Path(tmp)/'native'
        subprocess.run([*flags,str(source),*objects,'-lz','-ljpeg','-o',str(out)],check=True)
        out.replace(exe)
    return exe

if __name__=='__main__':print(build())
