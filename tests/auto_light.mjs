// The metering code must be independent of UI selection order and old edits.
import {strict as assert} from 'node:assert';
import {defaults,lightOnly,numberInRange} from '../src/core/settings.js';
import {autoKeys,autoLight,measureLight,meterKey,validMeter} from '../src/engine/light.js';
import {packDNG,unpackLinear} from '../src/engine/proxy-data.js';
import {importSpace,profileReserve} from '../src/core/import-space.js';

const meta={width:480,height:320,raw:true,kelvin:5300};
const original=defaults(meta);
const edits={Exposure2012:3.1,Highlights2012:-75,Shadows2012:45,Whites2012:23,Blacks2012:-18};
assert.deepEqual(autoKeys,Object.keys(edits));
const state={...original,...edits,Contrast2012:-22};
const w=meta.width,h=meta.height,pixels=new Float32Array(4*w*h);
const meter=(s=state)=>measureLight({pixels,w,h},s,meta);
function chart(read){
  for(let y=0,k=0;y<h;y++)for(let x=0;x<w;x++,k+=4){
    const v=read(x/w,y/h);
    pixels[k]=pixels[k+1]=pixels[k+2]=v;
    pixels[k+3]=1;
  }
}

assert(lightOnly(state,meta));
for(const patch of [{Texture:4},{Tint:-1},{ToneCurvePV2012:[[0,1],[255,255]]},{NewFeature:1}]){
  assert(!lightOnly({...state,...patch},meta));
}
chart(()=>0);
assert.equal(autoLight(meter()),null);
chart(()=>NaN);
assert.throws(()=>meter(),/яркость/);
chart(x=>x<.5?.015:.74);
const m=meter();
assert(validMeter(m,'full'));
const linked={...m,catalogKey:'provisional'};
assert(validMeter(linked,'full')&&validMeter(linked,'provisional'));
assert(!validMeter(linked,'reframed'));
assert(!validMeter(m,undefined));
assert(!validMeter({...m,ev:[-1,...m.ev.slice(1)]},'full'));
assert(!validMeter({...m,version:0},'full'));
assert(!validMeter(m,meterKey({...state,Tint:1},meta)));
assert.deepEqual(m,meter(original));
const half=flipX=>({...state,crop:{...state.crop,w:.5,flipX}});
assert(autoLight(meter(half(false))).Exposure2012>1);
assert(autoLight(meter(half(true))).Exposure2012<0);
assert.notEqual(meter(half(true)).key,meter(half(false)).key);
assert(autoLight(meter({...state,crop:{...state.crop,h:.5,turn:1}})).Exposure2012>1);

let previous=Infinity;
for(let ev=-8;ev<=2;ev+=.5){
  chart((x,y)=>2**(ev+3*x+2*y-2.5));
  const reading=meter();
  const patch=autoLight(reading,state.Contrast2012);
  assert.deepEqual(Object.keys(patch),autoKeys);
  assert(patch.Exposure2012<=previous);
  previous=patch.Exposure2012;
  for(const [k,v] of Object.entries(patch)){
    assert(Number.isFinite(v));
    assert(+numberInRange(v,k)===v);
  }
  assert.deepEqual(autoLight(meter({...state,...patch}),state.Contrast2012),patch);
}
console.log('PASS metering, crop, rotation, white reference, EV sweep, five keys, repeatability');

// Below black, above display white, subnormal values, a single different
// component and non-opaque alpha must all survive without quantisation.
for(const [format,rgb] of [
  ['r32f',[-.1,-.1,-.1,1, 6.25,6.25,6.25,1, 2**-144,2**-144,2**-144,1]],
  ['rgb32f',[0,0,0,1, 4,4,4,1, .5,.5,.5+2**-24,1]],
  ['rgb32f',[0,-0,0,1, 2,2,2,1]],
  ['rgba32f',[.01,.01,.01,1, .42,.34,7,.5]]
]){
  const input=Float32Array.from(rgb),before=new Uint32Array(input.buffer.slice(0));
  const packed=packDNG(input);
  assert.equal(packed.format,format);
  const buffer=packed.bytes.buffer;
  const output=unpackLinear(buffer,format,rgb.length/4);
  assert.deepEqual(new Uint32Array(output.buffer),before);
  assert.deepEqual(new Uint32Array(input.buffer),before);
  assert.equal(unpackLinear(buffer.slice(0,-1),format,rgb.length/4),null);
}
assert.equal(unpackLinear(new ArrayBuffer(16),'invalid',1),null);
console.log('PASS lossless DNG previews, old RGBA, mono, colour, alpha and invalid lengths');

const GiB=1024**3, apparent={usage:0,quota:10*GiB};
const packed=importSpace(6382251684,189,apparent,9123360768);
assert(packed.cache>=383063040&&packed.cache<825569280);
assert.equal(importSpace(2*GiB,6,apparent,profileReserve).available,0);
assert.equal(importSpace(GiB,6,{quota:3*GiB,usage:2*GiB},20*GiB).cache,0);
assert.equal(importSpace(2*GiB,6,apparent,null,GiB).available,9*GiB);
assert.equal(importSpace(2*GiB,6,null,undefined).available,Infinity);
console.log('PASS volume reserve, virtual quota, compact budget, concurrent imports and file mode');
