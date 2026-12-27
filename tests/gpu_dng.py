"""Pixel parity and end-to-end GPU/CPU JPEG checks. No Intel hardware required.

SwiftShader is allowed only in the test harness. The shipped worker asks the
browser for a real adapter and declines software execution of the AHD kernel.
"""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

import numpy as np
import tifffile
from dng_parity import compressed, dng


def generate(folder):
    rng = np.random.default_rng(155)
    for n, pattern in enumerate([(0, 1, 1, 2), (2, 1, 1, 0), (1, 0, 2, 1), (1, 2, 0, 1)]):
        path = folder / f'cfa-{n}.dng'
        # Not multiples of 16. Exercise all phase offsets, partial GPU
        # workgroups and final staging stripes, including right/bottom edges.
        a = rng.integers(0, 65536, (158 + 8*n, 228 + 4*n), np.uint16)
        a[::13] = 0
        a[:, ::27] = 65535
        dng(path, a)
        with tifffile.TiffFile(path, mode='r+') as f:
            f.pages[0].tags[33422].overwrite(bytes(pattern))
    dng(folder/'board.dng', rng.integers(0, 65536, (542, 1936), np.uint16))
    compressed(folder/'mono.dng', rng.integers(0, 16384, (138, 736), np.uint16), True, 1)


def test(page, files):
    page.locator('#app[data-ready=true]').wait_for(state='attached')
    page.evaluate("""async()=>{
        const adapter=await navigator.gpu.requestAdapter();
        const {createRenderer}=await import('/src/engine/render.js');
        const {renderExport}=await import('/src/engine/export.js');
        const {decode}=await import('/src/engine/decode.js');
        const {indexDNG}=await import('/src/engine/index-dng.js');
        const {BayerCompute,uploadBayer,softwareAdapter}=await import('/src/engine/bayer.js');
        const {defaults}=await import('/src/core/settings.js');
        const {measureLight}=await import('/src/engine/light.js');
        const renderer=await createRenderer({lazy:true}),gpu=renderer.gpu;
        const bayer=new BayerCompute();
        if(!adapter)throw Error('WebGPU reference adapter missing');
        await bayer.open(adapter);
        const input=document.createElement('input');
        input.type='file';input.id='dngGPU';document.body.append(input);
        const ensure=(v,why)=>{if(!v)throw Error(why)};
        // Compare the combined final pass with separate float sharpening
        // and presentation. Include asymmetric colour, clipped highlights,
        // negative values, edges and the red-only monochrome path.
        for(const mono of [false,true]){
          const w=317,h=221,red=new Float32Array(w*h),rgba=new Float32Array(w*h*4);
          for(let i=0;i<w*h;i++){
            const x=i%w,y=Math.floor(i/w);
            const c=red[i]=(((x*37+y*19)%271)-7)/221;
            rgba.set([c,mono?c:(x+3*y)%175/170,mono?c:1-c,1],4*i);
          }
          const src=gpu.texture(w,h,'float',rgba);
          const input=mono?gpu.texture(w,h,'red',red):src;
          const target=gpu.pass('sharpen',src,{sharp:[.32,.88,.32,.06]});
          const output=(t,screenSharp)=>{
            renderer.display(t,{screenSharp});
            const gl=gpu.gl,bytes=new Uint8Array(w*h*4);
            gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
            gpu.check();
            return bytes;
          };
          const old=output(target,false),fast=output(input,true);
          ensure(!old.some((x,i)=>x!==fast[i]),'sharpening mismatch '+mono);
          gpu.destroy(target);gpu.destroy(src);
          if(mono)gpu.destroy(input);
        }
        window.runDNG=async()=>{
          const f=input.files[0];
          const reference=await decode(f);
          const {w,h,meta}=reference;
          const opts={mode:'long',format:'jpeg',quality:.88,sharp:true,metadata:{exif:false}};
          const edit={...defaults(meta),Exposure2012:.55,Contrast2012:17,Highlights2012:-39,
            Shadows2012:24,Whites2012:15,Blacks2012:-10};
          const jpeg=async t=>{
            const result=await renderExport(renderer,t,edit,opts,null);
            ensure(result.renderPath?.startsWith('dng-light'),'unexpected export path');
            const bytes=await result.blob.arrayBuffer();
            return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).join();
          };
          const regular=await decode(f,f.name,{compact:true,upload:s=>gpu.upload(s)});
          const cpu=await jpeg(regular);
          gpu.destroy(regular);
          let checked=0;
          if(meta.rawChannels!==1){
            const metrics={};
            const t=await decode(f,f.name,{compact:true,metrics,upload:s=>gpu.upload(s),
              compute:(...args)=>uploadBayer(bayer,gpu,...args,adapter)});
            ensure(metrics.gpu?.adapter,metrics.reason||'No WebGPU');
            // Verify the actual GL target, not just the mapped result.
            const gl=gpu.gl,pixels=new Uint32Array(w*h*4);
            gpu.bind(t);
            gl.readPixels(0,0,w,h,gl.RGBA_INTEGER,gl.UNSIGNED_INT,pixels);
            gpu.check();
            for(let i=0;i<pixels.length;i++){
              if((i&3)===3)continue;
              if(pixels[i]!==reference.pixels[i])throw Error('RGB mismatch at '+i);
              checked++;
            }
            ensure(await jpeg(t)===cpu,'WebGPU JPEG mismatch');
            gpu.destroy(t);
            // A refusal after an allocation may invalidate WASM views.
            // Use the same in-memory plane and compare its completed image.
            const fallback=await decode(f,f.name,{compact:true,compute:d=>{
              d._lab_table();
              throw Error('aborted GPU transfer');
            },upload:s=>gpu.upload(s)});
            ensure(await jpeg(fallback)===cpu,'in-place recovery mismatch');
            gpu.destroy(fallback);
          }
          let error=0;
          if(Math.max(w,h)>640){
            const index=async reduce=>{
              const m={};
              const t=await decode(f,f.name,{compact:true,board:640,metrics:m,reduce,upload:s=>gpu.upload(s)});
              const small=await renderer.indexedProxy(t,640);
              const p=gpu.read(small);
              const meter=measureLight({pixels:p,w:small.w,h:small.h},defaults(meta),meta);
              gpu.destroy(small);gpu.destroy(t);
              return {p,m,meter};
            };
            const ordinary=await index(null),gpuIndex=await index((...args)=>indexDNG(gpu,...args));
            const fallback=await index(()=>null);
            ensure(gpuIndex.m.gpuIndex,gpuIndex.m.reason||'Missing GPU index');
            for(let i=0;i<ordinary.p.length;i++){
              ensure(ordinary.p[i]===fallback.p[i],'bad index fallback');
              error=Math.max(error,Math.abs(ordinary.p[i]-gpuIndex.p[i]));
            }
            ensure(error<.000004,'index error '+error);
            ensure(JSON.stringify(gpuIndex.meter)===JSON.stringify(ordinary.meter),'meter changed');
          }
          return {checked,error,software:softwareAdapter(adapter)};
        };
        window.endDNG=()=>{bayer.stop();renderer.dispose()};
    }""")
    total = 0
    for path in files:
        page.locator('#dngGPU').set_input_files(path)
        result = page.evaluate("runDNG()")
        print(path.name, result, flush=True)
        total += result['checked']
    page.evaluate("endDNG()")
    assert total > 3_000_000
    print('PASS GPU RGB, JPEG, camera proxy, meter and SIMD recovery.', total, 'full-depth values')


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    server = subprocess.Popen([sys.executable, root/'server/serve.py', '--port', '0'],
                              stdout=subprocess.PIPE, text=True)
    try:
        os.environ['AIRFRAMES_URL'] = server.stdout.readline().split()[1]
        from browser import browser
        with TemporaryDirectory() as tmp, browser(backend='webgpu') as (page, errors):
            directory = Path(tmp)
            generate(directory)
            test(page, sorted(directory.glob('*.dng')))
            assert not errors, errors
    finally:
        server.terminate()
        server.wait(timeout=15)
