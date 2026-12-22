// These tiny display-only samples are derived from a finished, oriented
// preview. Never use contact-sheet pixels as input to the editing graph.
export const tileWidth=20,tileHeight=14;
export async function contactTile(thumb){
  if(!thumb)return null;
  let bitmap;
  try{
    bitmap=await createImageBitmap(thumb,{resizeWidth:tileWidth,resizeHeight:tileHeight,resizeQuality:'low'});
    const ctx=new OffscreenCanvas(tileWidth,tileHeight).getContext('2d');
    ctx.drawImage(bitmap,0,0,tileWidth,tileHeight);
    return new Uint32Array(ctx.getImageData(0,0,tileWidth,tileHeight).data.buffer);
  }catch{return null;}
  finally{bitmap?.close();}
}
