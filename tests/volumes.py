"""Cross-read real 28 MiB ZIP volumes, including a single oversized entry."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
MIB = 1 << 20
CAP = 28 * MIB

# Use the same writer and CRC path as the editor. The sink writes a stream
# instead of flattening an archive in JS. No test files leave this directory.
WRITER = r"""
import {VolumeWriter} from './src/core/archive.js';
import {open} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const folder=process.argv[1], limit=28*1048576;
const control=new AbortController();
const zip=new VolumeWriter({
  limit,signal:control.signal,
  open:async i=>{
    const h=await open(join(folder,'walk-'+i+'.zip'),'wx');
    return {
      async write(data){
        if(data instanceof Blob)for await(const part of data.stream())await h.writeFile(part);
        else await h.writeFile(new Uint8Array(data));
      },
      async close(bytes){
        assert.equal((await h.stat()).size,bytes);
        assert.ok(bytes<=limit);
        await h.close();
      },
      async abort(){await h.close();}
    };
  }
});
const path='Серия/photos/План.jpg';
// 30 + 46 bytes per filename in the local and central headers, 22-byte EOCD.
const room=limit-98-2*Buffer.byteLength(path);
await zip.add(path,new Blob([new Uint8Array(room)]));
const image=new Blob(Array.from({length:64},(_,i)=>new Uint8Array(1048576).fill(i)));
await zip.add('Серия/photos/Деталь.jpg',image);
await zip.add('Серия/metadata.json',new Blob(['{"photoCount":2}']));
await zip.finish();
assert.equal(zip.count,4);
"""

def assemble(folder, expect=True):
    proc = subprocess.run([sys.executable, ROOT/'tools/join_volumes.py', folder],
                          text=True, capture_output=True)
    assert (proc.returncode == 0) == expect, (proc.stdout, proc.stderr)


def check(tmp):
    subprocess.run(['node', '--input-type=module', '-e', WRITER, str(tmp)], cwd=ROOT, check=True)
    sizes = []
    target = tmp/'unpacked'
    for name in sorted(tmp.glob('*.zip')):
        sizes.append(name.stat().st_size)
        with ZipFile(name) as archive:
            assert archive.testzip() is None
            archive.extractall(target)
    assert len(sizes) == 4 and sizes[0] == CAP and max(sizes) == CAP, sizes
    assert json.loads((target/'Серия/metadata.json').read_text())['photoCount'] == 2
    photo = target/'Серия/photos/Деталь.jpg'
    piece = photo.with_name(photo.name+'.afpart-00002')
    hidden = piece.with_suffix('.missing')
    piece.rename(hidden)
    assemble(target, expect=False)
    assert not photo.exists()
    hidden.rename(piece)
    with piece.open('r+b') as f:
        first = f.read(1)
        f.seek(0)
        f.write(bytes([first[0] ^ 1]))
    assemble(target, expect=False)
    assert not photo.exists()
    with piece.open('r+b') as f:
        f.write(first)
    assemble(target)
    expected = hashlib.sha256()
    for i in range(64):
        expected.update(bytes([i]) * MIB)
    with photo.open('rb') as stream:
        assert hashlib.file_digest(stream, 'sha256').digest() == expected.digest()
    photo.write_bytes(b'original')
    assemble(target)
    assert photo.read_bytes() == b'original'
    print('PASS 28 MiB ZIP, independent parts, missing and corrupt fragment, SHA-256, no overwrite', sizes)


if __name__ == '__main__':
    with TemporaryDirectory() as folder:
        check(Path(folder))
