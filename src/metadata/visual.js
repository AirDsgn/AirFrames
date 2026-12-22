// Opt-in template matching on small local proxies. A high correlation is
// never promoted to a confirmed relationship without a human decision.
async function plane(blob,bound){
  const bitmap=await createImageBitmap(blob);
  try{
    const scale=Math.min(1,bound/Math.max(bitmap.width,bitmap.height));
    const w=Math.round(bitmap.width*scale),h=Math.round(bitmap.height*scale);
    if(Math.min(w,h)<12)throw Error('Для сравнения нужны более крупные превью.');
    const ctx=new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true});
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(bitmap,0,0,w,h);
    const rgba=ctx.getImageData(0,0,w,h).data;
    return {w,h,pixels:Float32Array.from({length:w*h},(_,i)=>.2126*rgba[i*4]+.7152*rgba[i*4+1]+.0722*rgba[i*4+2])};
  }finally{bitmap.close();}
}
export function matchTemplate(scene,detail,ratio){
  const {w,h,pixels}=scene;
  let best=null;
  const max=Math.min(w,h*detail.w/detail.h);
  const desired=Number.isFinite(ratio)&&ratio>0?w/ratio:max*.42;
  const widths=new Set([.23,.34,.5,.7,.92].map(k=>Math.round(k*max)));
  for(const k of [.85,1,1.15])widths.add(Math.round(Math.min(desired*k,max)));
  for(const width of widths){
    const height=Math.round(width*detail.h/detail.w);
    if(Math.min(width,height)<10||width>w||height>h)continue;
    const nx=Math.min(18,width,detail.w),ny=Math.min(18,height,detail.h),n=nx*ny;
    const indices=new Uint32Array(n),weights=new Float32Array(n);
    let sum=0,energy=0;
    for(let i=0;i<n;i++){
      const u=(i%nx+.5)/nx,v=(Math.floor(i/nx)+.5)/ny;
      indices[i]=Math.floor(v*height)*w+Math.floor(u*width);
      weights[i]=detail.pixels[Math.floor(v*detail.h)*detail.w+Math.floor(u*detail.w)];
      sum+=weights[i];
    }
    for(let i=0;i<n;i++){weights[i]-=sum/n;energy+=weights[i]**2;}
    if(energy<n*16)continue;
    for(let y=0;y<=h-height;y++)for(let x=0;x<=w-width;x++){
      const start=y*w+x;
      let dot=0,avg=0,square=0;
      for(let i=0;i<n;i++){
        const lum=pixels[start+indices[i]];
        dot+=weights[i]*lum;avg+=lum;square+=lum*lum;
      }
      const norm=square-avg*avg/n;if(norm<n*16)continue;
      const corr=Math.min(1,dot/Math.sqrt(energy*norm));
      if(corr>(best?.correlation??0))best={correlation:corr,x:x/w,y:y/h,w:width/w,h:height/h};
    }
  }
  return best;
}
export async function compareDetail({reference,detail,ratio}){
  return matchTemplate(await plane(reference,152),await plane(detail,64),ratio);
}
