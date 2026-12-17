import {clamp,curveKeys,sections} from '../core/settings.js';
export const I=[1,0,0,0,1,0,0,0,1];
export const transpose=m=>[m[0],m[3],m[6],m[1],m[4],m[7],m[2],m[5],m[8]];
export const mulVec=(m,v)=>[0,3,6].map(i=>m[i]*v[0]+m[i+1]*v[1]+m[i+2]*v[2]);
const mul=(a,b)=>transpose([0,1,2].flatMap(i=>mulVec(a,[b[i],b[i+3],b[i+6]])));
function inverse(m) {
  const [a,b,c,d,e,f,g,h,i]=m;
  const r=[e*i-f*h,c*h-b*i,b*f-c*e,f*g-d*i,a*i-c*g,c*d-a*f,d*h-e*g,b*g-a*h,a*e-b*d];
  const det=a*r[0]+b*r[3]+c*r[6];
  return r.map(x=>x/det);
}
const rgbXYZ=[.4124564,.3575761,.1804375,.2126729,.7151522,.072175,.0193339,.119192,.9503041];
const xyzRGB=inverse(rgbXYZ);
const B=[.8951,.2664,-.1614,-.7502,1.7135,.0367,.0389,-.0685,1.0296];
const Binv=inverse(B);
const D65=[.95047,1,1.08883];
const xyzUV=([x,y,z])=>[4*x/(x+15*y+3*z),9*y/(x+15*y+3*z)];
const uvXYZ=([u,v])=>[9*u/(4*v),1,(12-3*u-20*v)/(4*v)];
function cct(xyz) {
  const sum=xyz[0]+xyz[1]+xyz[2], n=(xyz[0]/sum-.332)/(xyz[1]/sum-.1858);
  return ((-449*n+3525)*n-6823.3)*n+5520.33;
}
export function asShotKelvin(m,wb) {
  if(!wb.every(x=>x>0)) return 6500;
  const t=cct(mulVec(inverse(m),wb.map(x=>1/x)));
  return t>=2000&&t<25000?Math.round(t/10)*10:6500;
}
// Krystek's rational approximation of the Planckian locus in CIE 1960 UCS.
// Return u',v' (CIE 1976) and translate perpendicular to the locus for tint.
function locus(t) {
  return [(.860117757+1.54118254e-4*t+1.28641212e-7*t*t)/(1+8.42420235e-4*t+7.08145163e-7*t*t),
    1.5*(.317398726+4.22806245e-5*t+4.20481691e-8*t*t)/(1-2.89741816e-5*t+1.61456053e-7*t*t)];
}
function white(t,tint) {
  const [u,v]=locus(t),[a,b]=locus(t+10);
  const delta=tint*.00034/Math.hypot(u-a,v-b);
  return [u+(b-v)*delta,v+(u-a)*delta];
}
function cat(from,to) {
  const a=mulVec(B,from),b=mulVec(B,to);
  const diag=I.map((n,i)=>n?clamp(b[i/4]/Math.max(.015,a[i/4]),.04,25):0);
  return mul(xyzRGB,mul(Binv,mul(diag,mul(B,rgbXYZ))));
}
export function bradford(s,meta={}) {
  const base=s.neutral || {xyz:D65,t:meta.kelvin||6500,tint:0};
  if(!s.neutral&&base.t===s.Temperature&&!s.Tint) return I;
  const ref=white(base.t,base.tint), user=white(s.Temperature,s.Tint);
  const adjusted=xyzUV(base.xyz).map((v,i)=>v+user[i]-ref[i]);
  const src=uvXYZ([clamp(adjusted[0],.08,.41),clamp(adjusted[1],.2,.6)]);
  return cat(src,D65);
}
export function neutralFromSample(rgb,meta) {
  const xyz=mulVec(rgbXYZ,rgb);
  if(xyz[1]<.0001 || !xyz.every(x=>Number.isFinite(x)&&x>0)) throw new Error('Для баланса белого выберите нейтральный участок посветлее');
  const value=xyz.map(x=>x/xyz[1]), uv=xyzUV(value), d=xyzUV(D65);
  const target=white(meta?.kelvin||6500,0).map((v,i)=>v+uv[i]-d[i]);
  let best=Infinity,t=6500,tint=0;
  for(let k=2000;k<=50000;k+=10) {
    const [u,v]=white(k,0),[x,y]=white(k,1);
    const q=clamp(Math.round(((target[0]-u)*(x-u)+(target[1]-v)*(y-v))/((x-u)**2+(y-v)**2)),-150,150);
    const err=(target[0]-u-q*(x-u))**2+(target[1]-v-q*(y-v))**2;
    if(err<best){best=err;t=k;tint=q;}
  }
  return {Temperature:t,Tint:tint,neutral:{xyz:value,t,tint}};
}

// Fritsch–Carlson. Recompute slopes for every curve edit; the LUT is sampled linearly.
export function spline(points) {
  const n=points.length, d=[], m=[];
  for(let i=0;i<n-1;i++) d.push((points[i+1][1]-points[i][1])/(points[i+1][0]-points[i][0]));
  m[0]=d[0];m[n-1]=d[n-2];
  for(let i=1;i<n-1;i++) m[i]=d[i-1]*d[i]<=0?0:(d[i]+d[i-1])/2;
  for(let i=0;i<n-1;i++) {
    if(!d[i]) { m[i]=m[i+1]=0;continue; }
    const len=Math.hypot(m[i]/d[i],m[i+1]/d[i]);
    if(len>3) {m[i]*=3/len;m[i+1]*=3/len;}
  }
  return x=>{
    if(x<=points[0][0]) return points[0][1];
    if(x>=points[n-1][0]) return points[n-1][1];
    let i=0;
    while(i<n-2 && x>points[i+1][0]) i++;
    const a=points[i],b=points[i+1],h=b[0]-a[0],t=(x-a[0])/h;
    const u=1-t;
    return (1+2*t)*u*u*a[1]+t*u*u*h*m[i]+(3-2*t)*t*t*b[1]-(t*t*u)*h*m[i+1];
  };
}
export function parametricCurve(s) {
  const ends=[0,...sections.splits.map(k=>s[k]/100),1];
  const amounts=sections.parametric.map(k=>s[k]/100).reverse();
  const nodes=[[0,0]];
  for(let i=0;i<4;i++) {
    const x=(ends[i]+ends[i+1])/2;
    const y=x+amounts[i]*Math.min(.17,(ends[i+1]-ends[i])*.46);
    nodes.push([x,y]);
  }
  nodes.push([1,1]);
  return spline(nodes);
}
export function makeLUT(s) {
  const curves=curveKeys.map(k=>spline(s[k]));
  const param=parametricCurve(s), data=new Float32Array(4096);
  for(let i=0;i<1024;i++) for(let k=0;k<4;k++) {
    const x=i/1023;
    data[i*4+k]=curves[k]((k===0?param(x):x)*255)/255;
  }
  return data;
}


// Geometry-only filter coefficients, never image samples. A phase table
// avoids evaluating the same sinc pair on every row of a large photograph.
export function lanczosTable(count,scale,outputOrigin,inputOrigin) {
  const width=Math.max(1,scale);
  const radius=Math.ceil(3*width),rows=Math.ceil(2*radius/4);
  const pixels=new Float32Array(count*(rows+1)*4);
  const taps=new Float64Array(radius*2);
  for(let col=0;col<count;col++){
    const centre=(outputOrigin+col+.5)*scale-.5;
    const first=Math.floor(centre)-radius+1;
    pixels[col*4]=first-inputOrigin;
    let sum=0;
    for(let k=0;k<taps.length;k++){
      const x=(first+k-centre)/width;
      const a=x*Math.PI;
      const weight=Math.abs(x)>=3?0:Math.abs(x)<1e-9?1:3*Math.sin(a)*Math.sin(a/3)/(a*a);
      taps[k]=weight;sum+=weight;
    }
    for(let k=0;k<taps.length;k++)
      pixels[4*(((k>>2)+1)*count+col)+(k&3)]=taps[k]/sum;
  }
  return {w:count,h:rows+1,pixels};
}
