// Called from the export worker only. Keep the final highp image on the
// GPU until the browser's image encoder snapshots the drawing buffer.
// Avoid a JS-side RGBA readback, pixel copy and second canvas upload.
export async function surfaceExport(engine,source,s,options,geometry,progress) {
  const {w,h,crop,focus,size}=geometry;
  const gpu=engine.gpu;
  if(options.format==='tiff'||options.sink||!gpu.canvas.convertToBlob||
     Math.max(w,h,size.w,size.h)>Math.min(gpu.maxSize,4096)||
     Math.max(size.w*size.h,w*h)>3_600_000||
     (s.neural.engine==='onnx'&&(s.LuminanceSmoothing||s.ColorNoiseReduction)))return null;
  let resized;
  try {
    const {target}=await engine.develop(source,{...s,crop},{w:size.w,h:size.h});
    resized=engine.resize(target,w,h,size.w/w,size.h/h,0,0,
      !!options.sharp&&options.mode!=='full');
    const mime='image/'+options.format;
    const canvas=engine.display(resized,{w,h});
    if(gpu.gl.drawingBufferWidth!==w||gpu.gl.drawingBufferHeight!==h)return null;
    // Initiate conversion in the same task as the draw. This canvas is
    // worker-owned and is never shared with a preview or a crop tool.
    const blob=await canvas.convertToBlob({type:mime,quality:options.quality??.88});
    if(blob.type!==mime||!blob.size||gpu.gl.isContextLost())return null;
    progress?.(1);
    return {blob,size:blob.size,w,h,focus,crop,path:'gpu-surface'};
  } catch(e) {
    if(gpu.gl.isContextLost()||e.name==='AbortError')throw e;
    // A runtime may lack conversion from a WebGL surface. Re-run the same
    // float pipeline using the normal tiled serializer in that case.
    return null;
  } finally {
    gpu.release(resized);gpu.trim(48*1024**2);
    gpu.canvas.width=gpu.canvas.height=1;
  }
}
