"""Fetch CC0 camera samples from raw.pixls.us for an optional extended check."""
import hashlib,json,sys
from pathlib import Path
from urllib.request import urlopen
from concurrent.futures import ThreadPoolExecutor

samples=json.loads(Path(__file__).with_name('cameras.json').read_text())

def file_hash(path):
    digest=hashlib.sha256()
    with path.open('rb') as fh:
        for part in iter(lambda:fh.read(65536),b''):digest.update(part)
    return digest.hexdigest()

if __name__=='__main__':
    directory=Path(sys.argv[1]).resolve()
    directory.mkdir(parents=True,exist_ok=True)
    def download(v):
        target=directory/v['filename']
        if target.is_file() and file_hash(target)==v['sha256']:return True
        try:
            tmp=target.with_suffix('.part')
            with urlopen(v['url'],timeout=80) as response,tmp.open('wb') as f:
                for part in iter(lambda:response.read(65536),b''):f.write(part)
            if file_hash(tmp)!=v['sha256']:raise ValueError('checksum mismatch')
            tmp.replace(target)
            print('verified',v['name'],flush=True)
            return True
        except Exception as exc:
            print(v['name'],exc,flush=True)
            return False
    with ThreadPoolExecutor(max_workers=2) as pool:
        success=list(pool.map(download,samples))
        if not all(success):raise SystemExit(1)

