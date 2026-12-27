// Only the board's reduction runs here. The native crop and source
// dimensions remain authoritative for the editor, sampler and export.
export function indexDNG(gpu,d,pixels,a,frame,size){
  const mono=a[45]===1;
  const width=mono?frame.w:a[44],height=mono?frame.h:a[48];
  const red=mono?0:[0,1,2,3].find(i=>!(a[43]>>(i*2)&3));
  if(red===undefined||!width||!height||width*height>48_000_000||
    Math.max(width,height)>gpu.maxSize||size.w>frame.w||size.h>frame.h)return null;
  const sensor=gpu.texture(width,height,'mono',
    new Uint16Array(d.HEAPU8.buffer,pixels,width*height));
  let view;
  try{
    view=gpu.pass('index',sensor,{sensor,extent:[frame.w,frame.h],outputSize:[size.w,size.h],
      origin:[a[36],a[37]],redAt:[red%2,red>>1],rawMono:mono},size.w,size.h);
    gpu.check();
    return Object.assign(view,{encoding:1,gain:frame.scale,matrix:frame.matrix,gamma:1,
      orientation:frame.orientation,meta:frame.meta});
  }catch(error){
    gpu.destroy(view);throw error;
  }finally{gpu.destroy(sensor);}
}
