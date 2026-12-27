import {clamp,numberInRange,defaultCrop} from '../core/settings.js';
import {bradford} from './math.js';
import {transformUV,fullRect,fitSize} from './geometry.js';

// Absolute, repeatable estimates from the ungraded float plane. Slider
// positions (including contrast) are not part of the measurement. A crop
// or a new white reference must, however, invalidate a cached reading.
export const autoKeys=['Exposure2012','Highlights2012','Shadows2012','Whites2012','Blacks2012'];
export function meterKey(s,meta){
  const {x,y,w,h,angle,turn,flipX,flipY}=s.crop||defaultCrop();
  const region=x===0&&y===0&&w===1&&h===1&&!angle?null:[x,y,w,h,angle,turn,flipX,flipY];
  const wb=!s.neutral&&!s.Tint&&s.Temperature===meta.kelvin?null:
    [meta.kelvin,s.Temperature,s.Tint,s.neutral];
  return region||wb?JSON.stringify([region,wb]):'full';
}
export function validMeter(m,key){
  return m?.version===1&&typeof key==='string'&&(m.key===key||m.catalogKey===key)&&
    Array.isArray(m.ev)&&m.ev.length===9&&
    m.ev.every((v,i)=>Number.isFinite(v)&&v>=-20&&v<=6&&(!i||v>=m.ev[i-1]));
}

const steps=64, floor=-20, ceil=6;
const quantiles=[.012,.08,.22,.38,.5,.62,.78,.95,.996];
export function measureLight({pixels,w,h},s,meta){
  const bins=new Uint32Array((ceil-floor)*steps+1);
  const crop=s.crop||defaultCrop(),map=transformUV(meta,crop,fullRect());
  const m=bradford(s,meta);
  const weights=[0,1,2].map(i=>.2126*m[i]+.7152*m[i+3]+.0722*m[i+6]);
  // Stratify over the visible crop, weighting the central subject a little
  // more heavily. Never measure an 8-bit thumbnail, overlay or filmic output.
  const size=fitSize(crop.w*(crop.turn%2?h:w),crop.h*(crop.turn%2?w:h),192);
  let total=0;
  for(let j=0;j<size.h;j++){
    const v=(j+.5)/size.h;
    for(let i=0;i<size.w;i++){
      const u=(i+.5)/size.w;
      const x=clamp(Math.floor((map[0]*u+map[3]*v+map[6])*w),0,w-1);
      const y=clamp(Math.floor((map[1]*u+map[4]*v+map[7])*h),0,h-1);
      const k=4*(y*w+x);
      const luma=pixels[k]*weights[0]+pixels[k+1]*weights[1]+pixels[k+2]*weights[2];
      if(!Number.isFinite(luma))continue;
      const weight=2+Number((u-.5)**2+(v-.5)**2<.12);
      const bin=Math.round((clamp(Math.log2(Math.max(luma,2**floor)),floor,ceil)-floor)*steps);
      bins[bin]+=weight;
      total+=weight;
    }
  }
  if(!total)throw Error('Не удалось измерить яркость кадра');
  const ev=[];
  for(let k=0,n=0;k<bins.length&&ev.length<quantiles.length;k++){
    n+=bins[k];
    while(ev.length<quantiles.length&&n>=quantiles[ev.length]*total)ev.push(floor+k/steps);
  }
  return {version:1,key:meterKey(s,meta),ev};
}

function smooth(a,b,x){
  const t=clamp((x-a)/(b-a),0,1);
  return t*t*(3-2*t);
}
const grey=Math.log2(.18);
export function autoLight(meter,contrast=0){
  const [dark,low,q22,q38,median,q62,q78,bright,white]=meter.ev;
  // A featureless black frame contains no usable exposure information.
  if(white<=-16)return null;
  const span=smooth(.35,3.5,white-dark);
  const key=(Math.max(q22,median-3)+2*q38+3*median+2*q62+Math.min(q78,median+3))/9;
  const mid=grey-Math.max(key,-10);
  // Protect low/high-key intent and prevent tiny specular highlights from
  // pushing the whole scene towards black. Give broad highlights more say.
  const placement=clamp((Math.log2(.79)-bright)-mid,-2.4,1.5);
  const ev=numberInRange(clamp(.69*mid+.24*span*placement,-2.25,3),'Exposure2012');
  // Predict the same sequential log-space controls as tone.glsl. Contrast
  // participates in the prediction but is never returned as an edit.
  const level=q=>{
    const l=q+ev-grey;
    return l+1.10*contrast/100*Math.tanh(.72*l);
  };
  const shadows=Math.round(span*clamp((-2.95-level(low))*24,-20,58));
  const lift=q=>{
    const t=level(q);
    return t+shadows*.0145*(1-smooth(-4,1.35,t));
  };
  const blacks=Math.round(span*clamp((-5.35-lift(dark))*15,-46,36));
  const response=q=>{
    const s=lift(q);
    return .18*2**(s+blacks*.0205*(1-smooth(-8,-1.05,s)));
  };
  const peak=response(bright),top=response(white);
  const highlights=Math.round(span*clamp(Math.log2(.76/peak)*38+Math.min(0,Math.log2(1.12/top))*10,-78,24));
  const upper=Math.log2(1+Math.max(top-.18,0)/.54);
  const adjusted=top*2**(highlights*.01*(highlights<0?.81*upper:Math.min(upper,.98)));
  const whites=Math.round(span*clamp(Math.log2(.97/adjusted)*35,-60,42));
  return {Exposure2012:ev,Highlights2012:highlights,Shadows2012:shadows,Whites2012:whites,Blacks2012:blacks};
}
