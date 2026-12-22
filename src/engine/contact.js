import {rawTypes,extension,embeddedPreview} from './decode.js';

// Only an embedded JPEG or an unpacked RGB *thumbnail* reaches this path.
// The camera can put its own EXIF in the JPEG. Retain just display pixels.
export async function orientedPreview(preview,tag,edge=480){
  if(!preview)return null;
  const bitmap=await createImageBitmap(preview);
  try{
    const scale=Math.min(1,edge/Math.max(bitmap.width,bitmap.height));
    const w=Math.max(1,Math.round(bitmap.width*scale)),h=Math.max(1,Math.round(bitmap.height*scale));
    const canvas=new OffscreenCanvas(tag>=5?h:w,tag>=5?w:h);
    const ctx=canvas.getContext('2d');
    ctx.imageSmoothingQuality='high';
    const transforms={2:[-1,0,0,1,w,0],3:[-1,0,0,-1,w,h],4:[1,0,0,-1,0,h],
      5:[0,1,1,0,0,0],6:[0,1,-1,0,h,0],7:[0,-1,-1,0,h,w],8:[0,-1,1,0,0,w]};
    if(transforms[tag])ctx.setTransform(...transforms[tag]);
    ctx.drawImage(bitmap,0,0,w,h);
    return await canvas.convertToBlob({type:'image/webp',quality:.93});
  }finally{bitmap.close();}
}

// A delivery-only preview lane. It never supplies pixels to a tool or to the exporter.
export async function contact(file) {
  const ext=extension(file.name);
  if(rawTypes.includes(ext)) {
    const cover=await embeddedPreview(file);
    return cover?{cover,embedded:true}:null;
  }
  if(!['jpeg','jpg','webp'].includes(ext))return null;
  if(ext!=='webp'){
    const embedded=await embeddedPreview(file);
    if(embedded)return {cover:embedded,embedded:true};
  }
  const head=new Uint8Array(await file.slice(0,12).arrayBuffer());
  const valid=head[0]===255&&head[1]===216||String.fromCharCode(...head.slice(0,4))==='RIFF'&&String.fromCharCode(...head.slice(8))==='WEBP';
  if(!valid)return null;
  // The asynchronous browser codec is restricted to standard JPEG/WebP.
  const b=await createImageBitmap(file,{imageOrientation:'from-image',resizeWidth:320,resizeQuality:'low'});
  const w=b.width,h=b.height;
  let canvas;
  try {
    if(!w||!h||h>2048)return null;
    canvas=new OffscreenCanvas(w,h);
    canvas.getContext('bitmaprenderer').transferFromImageBitmap(b);
    return {cover:await canvas.convertToBlob({type:'image/jpeg',quality:.82}),w,h};
  } finally{
    b.close();
    if(canvas)canvas.width=canvas.height=1;
  }
}
