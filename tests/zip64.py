"""Download a real archive over 4 GiB with wide entry sizes and offsets.
Uses temporary space in the browser download directory, freed on context close.
"""
import json,os,zipfile,time
from pathlib import Path
from browser import browser
from session import write_measurement

def test():
    with browser() as (p,errors):
        start=time.monotonic()
        p.evaluate("""async()=>{
            const {StoredArchive,crc32}=await import('/src/core/archive.js');
            const {download}=await import('/src/ui/export.js');
            const zip=new StoredArchive();
            const a=new Blob(['AirFrames']), b=new Blob(['16 бит · конец']);
            const block=new Blob([new Uint8Array(4*1024*1024)]);
            const big=new Blob([...Array(1024).fill(block),new Uint8Array(12345)]);
            if(big.size<=2**32)throw Error('Blob truncated');
            zip.add('Имя с пробелом.txt',a,await crc32(a));
            zip.add('zero.bin',big,await crc32(big));
            zip.add('Конец.txt',b,await crc32(b));
            window.archive=zip.finalize();
            window.save=()=>download('Проверка.zip',window.archive);
        }""")
        build=time.monotonic()-start
        print('Built archive',p.evaluate('archive.size'),round(build,3),'seconds',flush=True)
        with p.expect_download(timeout=240000) as event:
            p.evaluate('save()')
        path=event.value.path()
        assert not event.value.failure()
        print(path.stat().st_size,'bytes on disk',flush=True)
        with zipfile.ZipFile(path) as z:
            assert z.testzip() is None
            info=z.infolist()
            assert all(f.compress_type==zipfile.ZIP_STORED for f in info)
            assert info[1].file_size>2**32 and info[-1].header_offset>2**32
            assert z.read('Имя с пробелом.txt')==b'AirFrames'
            assert z.read('Конец.txt').decode()=='16 бит · конец'
            assert not errors,errors
            write_measurement('zip64',dict(bytes=path.stat().st_size,seconds=time.monotonic()-start,build=build,
                crcVerified=True,entries=[dict(filename=f.filename,offset=f.header_offset,bytes=f.file_size,crc=f.CRC) for f in info],
                errors=errors))
            print('PASS ZIP64')
if __name__=='__main__':test()
