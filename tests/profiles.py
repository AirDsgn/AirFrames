"""Independent XYZ reference for matrix ICC inputs, including out-of-sRGB components."""
import ctypes as c,ctypes.util,sys,os,zlib,struct
from pathlib import Path
import numpy as np
import tifffile,imagecodecs
from PIL import Image
from session import browser,write_measurement

folder=Path(sys.argv[1]).resolve()/'color'
folder.mkdir(exist_ok=True,parents=True)
lcms=c.CDLL(ctypes.util.find_library('lcms2'))
def api(name,*args,result=c.c_void_p):
    f=getattr(lcms,name);f.argtypes=list(args);f.restype=result;return f
ptr=c.c_void_p
class xyY(c.Structure):
    _fields_=[('x',c.c_double),('y',c.c_double),('Y',c.c_double)]
wp=xyY(.3127,.329,1)
srgb=[[.64,.33],[.3,.6],[.15,.06]]
wide=[[.64,.33],[.21,.71],[.15,.06]]
p3=[[.68,.32],[.265,.690],[.150,.060]]
def matrix(p):
    m=np.array([[x,y,1-x-y] for x,y in p]).T
    v=np.array([wp.x,wp.y,1-wp.x-wp.y])/wp.y
    return m@np.diag(np.linalg.solve(m,v))
def profile(prims,gamma):
    curve=api('cmsBuildGamma',ptr,c.c_double)(None,gamma)
    colors=(xyY*3)(*[xyY(x,y,1) for x,y in prims])
    handle=api('cmsCreateRGBProfile',ptr,ptr,ptr)(c.byref(wp),c.byref(colors),(ptr*3)(*[curve]*3))
    save=api('cmsSaveProfileToMem',ptr,ptr,ptr,result=c.c_int)
    n=c.c_uint32()
    assert save(handle,None,c.byref(n))
    buf=c.create_string_buffer(n.value)
    assert save(handle,buf,c.byref(n))
    api('cmsCloseProfile',ptr,result=c.c_int)(handle)
    api('cmsFreeToneCurve',ptr,result=None)(curve)
    return buf.raw
def chunk(key,data):
    return struct.pack('>I',len(data))+key+data+struct.pack('>I',zlib.crc32(key+data))
colors=np.array([[.98,.02,.01],[.03,.94,.02],[.05,.02,.91],[.5,.5,.5],[.71,.52,.47],[.32,.36,.50],[.08,.05,.025],[.21,.49,.73]])
pattern=np.broadcast_to(np.repeat(colors,48,axis=0),(90,384,3)).copy()
expected={};paths=[]
for name,primary,gamma in [('wide',wide,2.19921875),('p3',p3,2.2)]:
    icc=profile(primary,gamma)
    m=np.linalg.solve(matrix(srgb),matrix(primary))
    for ext in ['tif','png','jpg','webp']:
        f=folder/(name+'.'+ext)
        if ext in ['tif','png']:
            v=np.rint(pattern*65535).astype(np.uint16)
            if ext=='png':
                encoded=imagecodecs.png_encode(v)
                f.write_bytes(encoded[:33]+chunk(b'iCCP',b'RGB\0\0'+zlib.compress(icc))+encoded[33:])
            else:tifffile.imwrite(f,v,metadata=None,photometric='rgb',extratags=[(34675,'B',len(icc),icc,False)])
            enc=v[45,24::48]/65535.
        else:
            v=np.rint(pattern*255).astype('uint8')
            Image.fromarray(v).save(f,quality=100,lossless=True,subsampling=0,icc_profile=icc)
            with Image.open(f) as im:
                assert im.info.get('icc_profile')==icc
                enc=np.array(im.convert('RGB'))[45,24::48]/255.
        paths.append(str(f))
        expected[f.name]=enc**gamma@m.T
    v=np.rint(pattern*65535).astype(np.uint16)
    f=folder/(name+'-chrm.png')
    encoded=imagecodecs.png_encode(v)
    chroma=[wp.x,wp.y]+sum(primary,[])
    chrm=chunk(b'cHRM',struct.pack('>8I',*[round(x*100000) for x in chroma]))
    power=round(100000/gamma)
    f.write_bytes(encoded[:33]+chrm+chunk(b'gAMA',struct.pack('>I',power))+encoded[33:])
    paths.append(str(f));expected[f.name]=(v[45,24::48]/65535.)**(100000/power)@m.T
    # A legal split JPEG ICC profile with the second APP2 marker first.
    f=folder/(name+'-split.jpg')
    v=np.rint(pattern*255).astype('uint8')
    Image.fromarray(v).save(f,quality=100,subsampling=0)
    jpeg=f.read_bytes()
    def app2(n,data):
        return b'\xff\xe2'+struct.pack('>H',16+len(data))+b'ICC_PROFILE\0'+bytes([n,2])+data
    f.write_bytes(jpeg[:2]+app2(2,icc[220:])+app2(1,icc[:220])+jpeg[2:])
    with Image.open(f) as im:enc=np.array(im.convert('RGB'))[45,24::48]/255.
    paths.append(str(f));expected[f.name]=enc**gamma@m.T
# A gAMA value without an sRGB chunk denotes a power curve.
for gamma in [.45455,1.0,.625]:
    v=np.rint(pattern*65535).astype(np.uint16)
    encoded=imagecodecs.png_encode(v)
    f=folder/('gamma-'+str(gamma)+'.png')
    f.write_bytes(encoded[:33]+chunk(b'gAMA',struct.pack('>I',round(gamma*100000)))+encoded[33:])
    paths.append(str(f));expected[f.name]=(v[45,24::48]/65535.)**(1/gamma)
with browser('tests/lab.html') as (p,errors):
    p.locator('input').set_input_files(paths)
    rows=p.evaluate("""async()=>{
        const {decode}=await import('/src/engine/decode.js');
        const {createRenderer}=await import('/src/engine/render.js');
        const {defaults}=await import('/src/core/settings.js');
        const {fullRect}=await import('/src/engine/geometry.js');
        const engine=await createRenderer(),gpu=engine.gpu;
        const data=[];
        for(const f of document.querySelector('input').files){
            const frame=await decode(f),t=await gpu.upload(frame),{w,h}=t;
            const s=defaults(t.meta);
            const linear=engine.ingest(t,s.crop,fullRect(),w,h);
            const samples=[];
            for(let x=24;x<w;x+=48)samples.push([...gpu.read(linear,x,45,1,1)].slice(0,3));
            const {target}=await engine.develop(t,{...s,Exposure2012:-1},{w,h});
            const reduced=gpu.read(target,24,45,1,1)[0];
            gpu.release(target);gpu.release(linear);gpu.destroy(t);gpu.trim();
            data.push({file:f.name,profile:frame.meta.profile,icc:frame.meta.icc,iccMode:frame.meta.iccMode,format:t.format,samples,reduced,active:gpu.stats().active});
        }
        return data;
    }""")
    assert not errors,errors
for row in rows:
    name=row['file'];ref=expected[name]
    delta=np.abs(ref-np.asarray(row['samples']))
    row.update(max=float(delta.max()),mae=float(delta.mean()),reference=ref.tolist(),exposureError=abs(float(ref[0,0])*.5-row['reduced']))
    print(name,round(row['max'],7),round(row['mae'],7),round(row['samples'][0][0],4),round(row['samples'][1][0],4),row.get('profile'),flush=True)
write_measurement(os.environ.get('AF_LABEL','profiles'),dict(rows=rows,errors=errors))
for row in rows:
    bound=.014 if row['file'].endswith('.jpg') else .0003
    assert row['max']<bound and row['exposureError']<bound and row['active']==16384,row
    if 'gamma' not in row['file']:assert row['samples'][0][0]>1.1 and row['samples'][1][0]<0 and (row['icc'] or row['iccMode']=='chrm'),row
print('PASS colour profiles')
