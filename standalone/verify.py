"""Verify the file delivered to the device without launching a network server."""
import base64,hashlib,gzip,io,sys,re,zipfile
from html.parser import HTMLParser
from pathlib import Path

here=Path(__file__).resolve().parent
root=here.parent
file=Path(sys.argv[1]) if len(sys.argv)>1 else here/'build'/'AirFrames.html'
data=file.read_bytes()
class Bundle(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.chunks={}
        self.parsing=None
        self.external=[]
        self.code=[]
        self.csp=''
        self.css=''
    def handle_starttag(self,tag,pairs):
        a=dict(pairs)
        for key in ('src','href','action','poster','srcset'):
            if key in a and not a[key].startswith(('data:','#')):
                self.external.append(a[key][:30])
        if tag=='script':
            self.parsing=a.get('id','main')
            if self.parsing!='main':self.chunks[self.parsing]=[int(a['data-size']),'']
        if tag=='meta' and a.get('http-equiv','').lower()=='content-security-policy':self.csp=a['content']
        if tag=='style':self.parsing='css'
    def handle_data(self,s):
        if self.parsing=='css':self.css+=s
        elif self.parsing=='main':self.code.append(s)
        elif self.parsing is not None:self.chunks[self.parsing][1]+=s
    def handle_endtag(self,tag):
        if tag in ('script','style'):self.parsing=None

doc=Bundle()
doc.feed(data.decode('utf-8'));doc.close()
assert not doc.external,doc.external
packed={}
for key,(size,payload) in doc.chunks.items():
    raw=base64.b64decode(''.join(payload.split()),validate=True)
    assert size==len(raw)
    packed[key.removeprefix('packed-')]=raw
paths={'libraw':'wasm/libraw.wasm','ort':'wasm/ort/ort-wasm-simd-threaded.jsep.wasm',
       'profile':'assets/sRGB.icc','airframes-s':'wasm/airframes-s.onnx','airframes-d':'wasm/airframes-d.onnx'}
for key,relative in paths.items():assert gzip.decompress(packed[key])==(root/relative).read_bytes(),key
for stem in ['camera','first-project']:assert packed[stem]==(root/'assets'/(stem+'.png')).read_bytes()
for font in ['latin','cyrillic']:
    assert base64.b64encode((root/'assets/fonts'/(font+'.woff2')).read_bytes()).decode() in doc.css
assert base64.b64encode((root/'assets/mark.svg').read_bytes()) in data
assert all(value.startswith('data:') for value in re.findall(r'url\(["\x27]?([^"\x27\)]+)',doc.css))
worker=gzip.decompress(packed['worker'])
main=''.join(doc.code).encode()
for payload in [worker,main]:
    checksum='sha256-'+base64.b64encode(hashlib.sha256(payload).digest()).decode()
    assert checksum in doc.csp,checksum
assert "connect-src 'none'" in doc.csp and "'unsafe-eval'" not in doc.csp
assert all(f'Mono Magic V{i}.xmp'.encode() in main for i in range(1,11))
assert not any(needle in data or needle in worker for needle in (b'file:///', b'file:\\\\'))
with zipfile.ZipFile(io.BytesIO(packed['notices'])) as zipped:
    assert zipped.testzip() is None
    for line in zipped.read('SHA256SUMS').decode().splitlines():
        sha,name=line.split('  ',1)
        assert hashlib.sha256(zipped.read(name)).hexdigest()==sha
    assert zipped.read('src/engine/bayer-kernel.js')==(root/'src/engine/bayer-kernel.js').read_bytes()
    for source in ('libraw.tar.gz','decoder.cpp','file_stream.hpp','dng_ahd.hpp','dng_plane.hpp','dng_stream.hpp','build.sh'):
        assert zipped.read('wasm/src/'+source)==(root/'wasm/src'/source).read_bytes()
print('Verified embedded app code and CSP, engine, WASM, models, profile, styles, fonts, illustrations, presets and notices.')
print(hashlib.sha256(data).hexdigest(),file.name,len(data))
