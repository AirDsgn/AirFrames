import {createRenderer} from '../src/engine/render.js';
import {bradford,mulVec,neutralFromSample,spline,makeLUT} from '../src/engine/math.js';
import {fullRect,aspectValue,setAspect,inputUV,rotateCrop,sizeOf,webGeometry} from '../src/engine/geometry.js';
import {ranges,sections,defaults,mixer,grades,curveKeys,defaultCrop} from '../src/core/settings.js';

const uniform=(width,height,pixel)=>{
  const data=new Float32Array(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    let i=(x+y*width)*4;
    const c=pixel(x,y);
    data[i]=c[0];data[i+1]=c[1];data[i+2]=c[2];data[i+3]=1;
  }
  return data;
};
function chart(x,y){
  const l=(y+.5)/157;
  const a=(x+.5)/248*6.2831853;
  const texture=.037*((x*269+y*87)%113/113-.5)+.018*Math.sin(y*2*Math.PI/28);
  return [0,-2.094,2.094].map((t,i)=>Math.min(1,Math.max(.0003,Math.pow(l,1.6)*(.57+.4*Math.cos(a+t))+texture*.67+.006*Math.sin(13*x+12*y+i))));
}
const gray=v=>[v,v,v];
const fail=(ok,msg)=>{if(!ok)throw new Error(msg)};
function dependencies(k) {
  const s={};
  if(mixer[3].includes(k))s.ConvertToGrayscale=true;
  if(sections.splits.includes(k))Object.assign(s,{ParametricDarks:54,ParametricLights:-32,ParametricShadows:46,ParametricHighlights:-75});
  for(const [h,sat] of grades)if(k===h)s[sat]=63;
  if(sections.gradeMix.includes(k)) Object.assign(s,{SplitToningShadowSaturation:46,ColorGradeMidtoneSat:55,ColorGradeMidtoneHue:110,SplitToningShadowHue:202,SplitToningHighlightSaturation:72,SplitToningHighlightHue:37});
  if(sections.sharpen.slice(1).includes(k))s.Sharpness=87;
  if(k==='DenoiseDetail')s.LuminanceSmoothing=73;
  if(sections.grain.slice(1).includes(k))s.GrainAmount=47;
  if(sections.vignette.slice(1).includes(k)||k==='PostCropVignetteStyle')s.PostCropVignetteAmount=-48;
  if(k==='VignetteMidpoint')s.VignetteAmount=-50;
  return s;
}
function setting(k,s) {
  const manual={Exposure2012:.74,Temperature:8800,SharpenRadius:2.25,PostCropVignetteStyle:3,PostCropVignetteAmount:-42,
     ConvertToGrayscale:true,ParametricShadowSplit:13,ParametricMidtoneSplit:37,ParametricHighlightSplit:90};
  if(k in manual)return manual[k];
  if(curveKeys.includes(k))return [[0,0],[66,24],[145,139],[225,252],[255,255]];
  return Math.abs(s[k]-72)>7?72:23;
}
function difference(a,b) {
  let sum=0,peak=0,pixels=0;
  for(let i=0;i<a.length;i+=4) {
    const d=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
    sum+=d;peak=Math.max(peak,d);if(d>1e-6)pixels++;
  }
  return {pixels,max:peak,mean:sum/(a.length/4)};
}
function mathTests(){
  let maximum=0;
  const input=[[0,15],[4,43],[12,55],[70,56],[133,229],[164,229],[190,231],[255,250]];
  const fn=spline(input);
  let prev=-Infinity;
  for(let i=0;i<=65535;i++){
    const val=fn(i/257);
    if(val<prev)maximum=Math.max(maximum,prev-val);
    prev=val;
  }
  fail(maximum<1e-9,'monotonic spline');
  const maxPointError=Math.max(...input.map(([x,y])=>Math.abs(fn(x)-y)));
  fail(maxPointError<1e-8,'spline nodes');
  const lut=makeLUT({...defaults(),ToneCurvePV2012:input});
  fail(lut.length===4096&&lut.every(Number.isFinite),'float LUT');
  const wb=neutralFromSample([.28,.207,.13],{kelvin:3820});
  const white=mulVec(bradford(wb,{kelvin:3820}),[.28,.207,.13]);
  const whiteError=Math.max(...white)-Math.min(...white);
  fail(whiteError<1e-6,'Bradford neutral');
  const c=defaultCrop(),meta={width:4240,height:2832};
  let rotationCases=0,aspectCases=0,maxAspectPx=0;
  for(const angle of [-45,-24.7,-.25,0,16,45])for(let turn=0;turn<4;turn++)for(const flipX of [true,false])for(const flipY of [true,false]){
    const crop={...c,angle,turn,flipX,flipY};
    for(const u of [0,1])for(const v of [0,1]){
      const xy=inputUV(meta,crop,u,v);
      fail(xy.every(value=>value>=-1e-9&&value<=1.0000001),'corners');rotationCases++;
    }
    for(const aspect of ['original','1:1','4:5','3:2','16:9','9:16']){
      const a=setAspect(crop,meta,aspect),ratio=aspectValue(aspect,meta,crop);
      const {w,h}=sizeOf(meta,a);
      const err=Math.min(Math.abs(h*ratio-w),Math.abs(w/ratio-h));
      fail(err<1,'aspect '+aspect);maxAspectPx=Math.max(maxAspectPx,err);aspectCases++;
      const back=rotateCrop(rotateCrop(a,1),-1);
      fail(['x','y','w','h','turn','angle'].every(k=>Math.abs(a[k]-back[k])<1e-6),'rotation');
      const web=webGeometry(meta,a,'exact',[.88,.13]);
      fail(web.crop.x>=a.x-1e-6&&web.crop.y>=a.y-1e-6&&web.crop.x+web.crop.w<=a.x+a.w+1e-6&&web.crop.y+web.crop.h<=a.y+a.h+1e-6,'web crop bounds');
    }
  }
  return {splineReversal:maximum,maxPointError,white,whiteError,rotationCases,aspectCases,maxAspectPx};
}
export async function test(){
  const engine=await createRenderer(),gpu=engine.gpu;
  const w=248,h=157,meta={width:w,height:h,raw:false,kelvin:6500};
  const source=await gpu.upload({pixels:uniform(w,h,chart),w,h,meta});
  const s=defaults(meta),options={w,h};
  async function frame(settings){
    const {target}=await engine.develop(source,settings,options);
    const a=gpu.read(target);gpu.release(target);return a;
  }
  const base=await frame(s);
  const effects={},fails=[];
  for(const key of [...Object.keys(ranges),...curveKeys,'ConvertToGrayscale','PostCropVignetteStyle']){
    const deps=dependencies(key),state={...s,...deps};
    const before=Object.keys(deps).length?await frame(state):base;
    const after=await frame({...state,[key]:setting(key,s)});
    effects[key]=difference(before,after);
    if(!Number.isFinite(effects[key].mean)||!effects[key].pixels)fails.push(key);
  }
  gpu.destroy(source);
  const rows=uniform(4096,4,(x,y)=>gray(y===0?x/4095:y===1?2**(-12+15*x/4095):y===2?.18:.09));
  const ramp=gpu.texture(4096,4,'float',rows);
  let pivot,stopError=0;
  const reversals=[];
  function testTone(settings,name,raw=false) {
    const t=engine.tone(ramp,{...s,...settings},{width:4096,height:4,raw},fullRect());
    const a=gpu.read(t);gpu.release(t);
    for(let row=0;row<2;row++) {
      let back=0,count=0,x=0;
      for(let j=1;j<4096;j++){
        const i=4*(row*4096+j);
        const reversal=a[i-4]-a[i];
        if(reversal>1e-6)count++;
        if(reversal>back){back=reversal;x=j;}
      }
      if(count)reversals.push({name,row,count,back,x});
    }
    return a;
  }
  for(const Exposure2012 of [-2,-1,-.25,.12,.75,1]) {
    const a=testTone({Exposure2012},'ev '+Exposure2012);
    stopError=Math.max(stopError,Math.abs(a[4096*12]-.09*2**Exposure2012));
  }
  for(const Contrast2012 of [-100,-50,50,100]){
    const a=testTone({Contrast2012},'contrast '+Contrast2012,true);
    pivot=Math.max(pivot||0,Math.abs(a[4096*8]-.18));
    for(const Shadows2012 of [-100,100])for(const Blacks2012 of [-100,100])
      testTone({Contrast2012,Shadows2012,Blacks2012},'contrast/shadows/blacks '+[Contrast2012,Shadows2012,Blacks2012].join(','),true);
  }
  for(const Highlights2012 of [-100,-80,-50,0,80,100])for(const Whites2012 of [-100,-70,-45,0,100])
    testTone({Highlights2012,Whites2012},'highlights/whites '+[Highlights2012,Whites2012].join(','),true);
  const show=engine.output(ramp,{warnings:3});
  const data=gpu.read(show);
  const warnings=[Array.from(data.slice(0,3)),Array.from(data.slice(4095*4,4095*4+3))];
  fail(warnings[0][2]===255&&warnings[1][0]===255&&warnings[1][2]<35,'warning overlays');
  gpu.release(show);gpu.destroy(ramp);gpu.trim();
  return {effects,fails,math:mathTests(),warnings,stopError,pivot,reversals,gpu:gpu.stats()};
}

