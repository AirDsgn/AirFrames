// Verify all original 16-bit values against the unmodified LibRaw path
// embedded in the same binary. Never compare just a thumbnail or histogram.
import {strict as assert} from 'node:assert';
import {readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import createDecoder from '../wasm/libraw.mjs';

const dir=process.argv[2];
const wasm=await createDecoder();
function decode(file,bytes,flags){
  const input=wasm._malloc(bytes.length);
  try{
    wasm.HEAPU8.set(bytes,input);
    let pos=wasm._decode_image(1,input,bytes.length,flags);
    if(!pos)throw Error(file+': '+wasm.UTF8ToString(wasm._description(0)));
    const start=wasm._image_info()/4,info=wasm.HEAPF32.slice(start,start+49);
    if((flags&8)&&info[44]){
      assert(info[48]>=info[1] && info[44]>=info[0]);
      assert(wasm._lab_table());
      pos=wasm._complete_mosaic();
      assert(pos,'deferred CPU completion');
    }
    const [w,h]=info,stride=info[45]===1?1:4;
    const pixels=wasm.HEAPU16.slice(pos/2,pos/2+w*h*stride);
    return {pixels,info,w,h,stride};
  }finally{
    wasm._release_image();wasm._free(input);
  }
}

let total=0;
for(const name of (await readdir(dir)).filter(n=>n.endsWith('.dng'))){
  const input=await readFile(join(dir,name));
  const standard=decode(name,input,0),fast=decode(name,input,2);
  assert.deepEqual(fast.info.slice(0,41),standard.info.slice(0,41),name);
  assert.equal(fast.info[41],+name.startsWith('jpeg1'),name+' JPEG scan');
  const recovered=decode(name,input,10);
  assert.deepEqual(recovered.pixels,fast.pixels,'in-memory fallback · '+name);
  const mono=name.includes('mono');
  assert.equal(fast.info[42],+!mono,name+' SIMD Bayer');
  assert.equal(fast.stride,mono?1:4,name);
  for(let i=0;i<fast.w*fast.h;i++)for(let c=0;c<(mono?1:3);c++){
    const expected=standard.pixels[i*4+c],value=fast.pixels[i*fast.stride+c];
    if(value!==expected)assert.fail(name+' pixel '+i+' channel '+c+': '+value+' vs '+expected);
    total++;
  }
  if(name==='board.dng'){
    const small=decode(name,input,6);
    assert.deepEqual(decode(name,input,14).pixels,small.pixels,'deferred board fallback');
    assert.deepEqual([small.w,small.h,small.info[46],small.info[47]],[960,640,1920,1280]);
  }
}
assert(total>10000000);
console.log('PASS Bayer patterns, mono, 14-bit lossless JPEG, fallback and board geometry:',total,'identical samples');
