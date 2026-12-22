import {clamp,defaultCrop} from '../core/settings.js';

export function oriented(meta,crop=defaultCrop()) {
  const {width,height}=meta;
  return crop.turn%2?{w:height,h:width}:{w:width,h:height};
}
// Rounding both edges before computing an aspect ratio accumulates two
// independent errors. Keep the actual extent of the user's rectangle until
// the last step. Treat a half-pixel within floating point error as a tie.
function extentOf(meta,crop) {
  const {w,h}=oriented(meta,crop);
  return {w:w*crop.w,h:h*crop.h};
}
const pixels=n=>Math.max(1,Math.round(n+8*Number.EPSILON*Math.max(1,n)));
export function sizeOf(meta,crop=defaultCrop()) {
  const {w,h}=extentOf(meta,crop);
  return {w:pixels(w),h:pixels(h)};
}
export function aspectValue(value,meta,crop) {
  if(value==='original') {
    const {w,h}=oriented(meta,crop);
    return w/h;
  }
  if(value==='free') return 0;
  const [w,h]=value.split(':').map(Number);
  return w/h;
}
export function setAspect(crop,meta,aspect) {
  const {w,h}=oriented(meta,crop), ratio=aspectValue(aspect,meta,crop);
  if(!ratio) return {...crop,aspect};
  const width=Math.min(1,ratio*h/w),height=Math.min(1,w/(ratio*h));
  return {...crop,aspect,w:width,h:height,x:clamp(crop.x+(crop.w-width)/2,0,1-width),y:clamp(crop.y+(crop.h-height)/2,0,1-height)};
}
export function rotateCrop(c,steps=1) {
  for(let i=0;i<(steps+4)%4;i++) c={...c,x:1-c.y-c.h,y:c.x,w:c.h,h:c.w,turn:(c.turn+1)%4,flipX:c.flipY,flipY:c.flipX,
    aspect:c.aspect.includes(':')?c.aspect.split(':').reverse().join(':'):c.aspect};
  return c;
}
export function mapOrientation(x,y,tag) {
  switch(tag){
    case 2:return [1-x,y];case 3:return [1-x,1-y];case 4:return [x,1-y];
    case 5:return [y,x];case 6:return [y,1-x];case 7:return [1-y,1-x];case 8:return [1-y,x];
    default:return [x,y];
  }
}
export function inputUV(meta,crop,u,v,tag=1) {
  const {w,h}=oriented(meta,crop);
  const a=crop.angle*Math.PI/180,cs=Math.cos(a),sn=Math.sin(a);
  const cover=Math.abs(cs)+Math.abs(sn)*Math.max(w/h,h/w);
  const x=(crop.x+crop.w*u-.5)*w/cover, y=(crop.y+crop.h*v-.5)*h/cover;
  let px=(x*cs+y*sn)/w;
  let py=(y*cs-x*sn)/h;
  if(crop.flipX) px*=-1;
  if(crop.flipY) py*=-1;
  for(let i=0;i<crop.turn;i++) [px,py]=[py,-px];
  return mapOrientation(px+.5,py+.5,tag);
}
export function transformUV(meta,crop,rect,orientation=1) {
  const f=(u,v)=>inputUV(meta,crop,rect.x+u*rect.w,rect.y+v*rect.h,orientation);
  const [x,y]=f(0,0),[a,b]=f(1,0),[c,d]=f(0,1);
  return [a-x,b-y,0,c-x,d-y,0,x,y,1];
}
export function webGeometry(meta,crop,mode,focus=[.5,.5],limit=1920) {
  if(mode==='full')return {crop,...sizeOf(meta,crop)};
  const {w,h}=extentOf(meta,crop);
  const long=Math.max(w,h);
  if(mode==='limit'){
    if(!Number.isSafeInteger(limit)||limit<1||limit>100000)throw Error('Проверьте ограничение длинной стороны.');
    const factor=Math.min(1,limit/long);
    return {crop,w:pixels(w*factor),h:pixels(h*factor)};
  }
  if(mode==='long')return {crop,w:pixels(1920*w/long),h:pixels(1920*h/long)};
  const landscape=w>=h-8*Number.EPSILON*long;
  const width=landscape?1920:1080,height=landscape?1080:1920;
  const sw=Math.min(1,width*h/(height*w)),sh=Math.min(1,height*w/(width*h));
  const frame={...crop,w:crop.w*sw,h:crop.h*sh,x:crop.x+crop.w*clamp(focus[0]-sw/2,0,1-sw),y:crop.y+crop.h*clamp(focus[1]-sh/2,0,1-sh)};
  return {crop:frame,w:width,h:height};
}
export function fitSize(w,h,bound,maxH=bound) {
  const f=Math.min(1,bound/w,maxH/h);
  return {w:Math.max(1,Math.round(w*f)),h:Math.max(1,Math.round(h*f))};
}
export const fullRect=()=>({x:0,y:0,w:1,h:1});
