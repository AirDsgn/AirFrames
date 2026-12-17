import {sizeOf,fullRect} from './geometry.js';

// Spatial support in native pixels. This sum is shared by the 1:1 loupe,
// zoomed editor and exporter, including the support of directional protection.
export async function filterRadius(s,network) {
  let radius=(s.Texture||s.Clarity2012||s.Dehaze?16:0)+(s.Sharpness?4:0);
  if(!s.LuminanceSmoothing&&!s.ColorNoiseReduction)return radius;
  if(s.neural.engine!=='onnx')return radius+18;
  if(s.neural.model==='airframes-s'||s.neural.model==='airframes-d')
    return radius+Math.max(s.neural.overlap,32);
  // A model with channel attention may depend on every pixel in its tile.
  await network.open(s.neural);
  return radius+Math.max(network.schema.W,network.schema.H);
}

const snap=x=>Math.abs(x-Math.round(x))<1e-5?Math.round(x):x;
export async function developViewport(renderer,source,s,params) {
  const {gpu}=renderer,{w,h,rect=fullRect()}=params;
  const frame=sizeOf(source.meta,s.crop);
  const spanW=snap(rect.w*frame.w),spanH=snap(rect.h*frame.h);
  // Fit and reduced previews use the regular scene-linear area sampler.
  if(spanW>w+.5||spanH>h+.5)return renderer.develop(source,s,params);
  const x=snap(rect.x*frame.w),y=snap(rect.y*frame.h);
  const radius=await filterRadius(s,params.network);
  const margin=Math.min(radius+1,Math.max(0,Math.floor((gpu.maxSize-Math.max(spanW,spanH)-2)/2)));
  const left=Math.max(0,Math.floor(x)-margin),top=Math.max(0,Math.floor(y)-margin);
  const right=Math.min(frame.w,Math.ceil(snap(x+spanW))+margin);
  const bottom=Math.min(frame.h,Math.ceil(snap(y+spanH))+margin);
  const W=right-left,H=bottom-top;
  if(W===w&&H===h&&left===x&&top===y&&spanW===w&&spanH===h)
    return renderer.develop(source,s,params);
  const native={x:left/frame.w,y:top/frame.h,w:W/frame.w,h:H/frame.h};
  const cacheKey=params.cacheKey?params.cacheKey+JSON.stringify([left,top,W,H]):'';
  const pair=await renderer.develop(source,s,{...params,w:W,h:H,rect:native,cacheKey});
  const pointSample=Math.abs(w/spanW-Math.round(w/spanW))<1e-5&&
    Math.abs(h/spanH-Math.round(h/spanH))<1e-5;
  const project=t=>gpu.pass('viewport',t,{region:[x-left,y-top,spanW/w,spanH/h],pointSample},w,h);
  let target,compare;
  try {
    target=project(pair.target);
    compare=pair.compare?project(pair.compare):null;
    return {target,compare};
  }catch(error){
    gpu.release(target);gpu.release(compare);throw error;
  }finally{
    gpu.release(pair.target);gpu.release(pair.compare);
  }
}
