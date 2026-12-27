import {defaults,defaultCrop,clamp,sections,mixer,grades,curveKeys} from '../core/settings.js';
import {I,transpose,bradford,makeLUT,lanczosTable} from './math.js';
import {sizeOf,fitSize,transformUV,fullRect,webGeometry} from './geometry.js';
import {createGPU} from './gpu.js';
import {PreviewStages} from './stages.js';

export async function createRenderer(options) { return new Renderer(await createGPU(undefined,options)); }
const any=(s,keys)=>keys.some(k=>s[k]!==0);
const controls=(s,keys)=>keys.map(k=>s[k]/100);
// Every possible code of a JPEG/WebP input has a known exact transfer value.
// RAW and higher-depth inputs use completely separate shader branches.
const transfer=Float32Array.from({length:256},(_,i)=>{
  const v=i/255;
  return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
});
function frameMap(rect,w,h){
  return [rect.x*w/rect.w,rect.y*h/rect.h,rect.w/w,rect.h/h];
}
// An axis-aligned crop may be evaluated as an integer lattice in all eight
// sensor orientations. Arbitrary fractional crops and horizon corrections
// keep the continuous UV path. No decision depends on rounded tile origins.
export function coverageMap(map,source,crop,w,h) {
  if(crop.angle!==0)return null;
  const size=[source.w,source.h];
  const pts=[0,1,3,4,6,7].map(i=>map[i]*size[i%3]);
  if(!pts.every(x=>Math.abs(x-Math.round(x))<1e-6))return null;
  const [xx,xy,yx,yy,x,y]=pts.map(Math.round);
  const extent=[Math.abs(xx+xy),Math.abs(yx+yy)];
  if(extent[0]<w||extent[1]<h||extent[0]*w>2147000000||extent[1]*h>2147000000)return null;
  const stepX=[Math.sign(xx),Math.sign(xy)],stepY=[Math.sign(yx),Math.sign(yy)];
  const firstPixel=[x+Math.min(0,stepX[0]+stepY[0]),y+Math.min(0,stepX[1]+stepY[1])];
  return {extent,stepX,stepY,firstPixel,outputSize:[w,h]};
}
export function samplingGrid(map,source,crop,w,h) {
  const dx=Math.hypot(map[0]*source.w,map[1]*source.h)/w;
  const dy=Math.hypot(map[3]*source.w,map[4]*source.h)/h;
  const grid=[dx,dy].map(scale=>clamp(Math.ceil(scale-.00001),1,10));
  const aligned=crop.angle===0 && dx>.999 && dy>.999 &&
    ((dx>1.03&&dy>1.03)||(Math.abs(dx-1)<1e-5&&Math.abs(dy-1)<1e-5&&
      Math.abs(map[6]*source.w-Math.round(map[6]*source.w))<.001&&Math.abs(map[7]*source.h-Math.round(map[7]*source.h))<.001));
  return {grid,aligned};
}
export class Renderer {
  constructor(gpu) {
    this.gpu=gpu;
    this.stages=new PreviewStages(gpu);
    this.lut=gpu.texture(1024,1,'float',makeLUT(defaults()));
    this.lutKey='';
  }
  updateLUT(s) {
    const key=JSON.stringify([...curveKeys,...sections.splits,...sections.parametric].map(k=>s[k]));
    if (this.lutKey===key) return;
    this.lutKey=key;
    const gl=this.gpu.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D,this.lut.tex);
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,1024,1,gl.RGBA,gl.FLOAT,makeLUT(s));
  }
  ingest(source,crop,rect,w,h,striped=false,onRows=null) {
    const map=transformUV(source.meta,crop,rect,source.orientation);
    const {grid,aligned}=samplingGrid(map,source,crop,w,h);
    const coverage=coverageMap(map,source,crop,w,h);
    const apply=(name,params)=>striped?this.gpu.stripedPass(name,source,params,w,h,onRows):this.gpu.pass(name,source,params,w,h);
    if(coverage&&source.encoding===0&&source.format==='byte'&&!source.layerSize)
      return apply('raster',{...coverage,grid,transfer});
    const integer=source.format==='uint';
    const program=source.format==='mono'?(source.layerSize?'monoLayers':'mono16'):
      source.layerSize?(integer?'layers16':'layers'):
      integer?(source.encoding===1?'camera16':'sensor'):
      source.encoding===2?'linearUV':
      source.encoding===0&&source.format==='byte'?'rasterUV':'ingest';
    const params={
      sensor:source,tiles:source,layerSize:source.layerSize,sourceSize:[source.w,source.h],
      uvMap:transformUV(source.meta,crop,fullRect(),source.orientation),
      camera:transpose(source.matrix||I),gain:source.gain||1,gammaExp:source.gamma||1,
      encoding:source.format==='byte'&&source.encoding===0?4:source.encoding,
      transfer,response:source.response||this.lut,frameMap:frameMap(rect,w,h),grid,aligned,
      coverage:!!coverage,...(coverage||{extent:[w,h],outputSize:[w,h],firstPixel:[0,0],stepX:[1,0],stepY:[0,1]})
    };
    return apply(program,params);
  }
  async indexedProxy(source,bound,onRows) {
    const {width,height}=source.meta,{w,h}=fitSize(width,height,bound);
    const texture=await this.ingest(source,defaultCrop(),fullRect(),w,h,true,onRows);
    return Object.assign(texture,{encoding:2,meta:source.meta,orientation:1});
  }
  makeProxy(source,bound=1280) {
    const size=sizeOf(source.meta), {w,h}=fitSize(size.w,size.h,bound);
    const t=this.ingest(source,defaultCrop(),fullRect(),w,h);
    return Object.assign(t,{encoding:2,meta:source.meta,orientation:1});
  }
  structure(t){
    const gpu=this.gpu;
    const moments=gpu.pass('tensor',t);
    let row;
    try {row=gpu.pass('coherence',moments,{vertical:false});}
    finally{gpu.release(moments);}
    try{return gpu.pass('coherence',row,{vertical:true});}
    finally{gpu.release(row);}
  }
  // Both endpoints of the A/B split share identical geometry and scene encoding.
  toneParams(src,s,meta,rect) {
    return {
      adaptation:transpose(bradford(s,meta)),
      lensMap:transformUV(meta,s.crop,fullRect()),frameMap:frameMap(rect,src.w,src.h),
      light:[s.Exposure2012,s.Contrast2012/100,s.Highlights2012/100,s.Shadows2012/100],
      ends:[s.Whites2012/100,s.Blacks2012/100,s.VignetteAmount/100,s.VignetteMidpoint/100],
      scene:!!meta.raw
    };
  }
  tone(src,s,meta,rect) {
    return this.gpu.pass('tone',src,this.toneParams(src,s,meta,rect));
  }
  async develop(source,s,{w,h,rect=fullRect(),network=null,cacheKey='',progress=null,before=false,noiseBefore=false,scene=null}={}) {
    const gpu=this.gpu,meta=source.meta;
    const size=sizeOf(meta,s.crop);
    const pixelScale=Math.min(w/(rect.w*size.w),h/(rect.h*size.h));
    const stages=cacheKey?this.stages.begin(source,cacheKey):null;
    let current=scene?gpu.retain(scene):stages?.get('scene');
    if(!current){
      current=this.ingest(source,s.crop,rect,w,h);
      stages?.keep('scene',current);
    }
    let compare=null;
    const replace=next=>{gpu.release(current);current=next;};
    const run=(name,params)=>replace(gpu.pass(name,current,params));
    try {
      if(before) compare=this.tone(current,{...defaults(meta),crop:s.crop},meta,rect);
      if(noiseBefore)compare=await this.develop(source,{...s,LuminanceSmoothing:0,ColorNoiseReduction:0},{w,h,rect,scene:current}).then(v=>v.target);
      const denoise=controls(s,sections.noise);
      const denoiseOn=denoise[0]||denoise[2];
      const noiseKey=stages&&denoiseOn?JSON.stringify([denoise,s.neural]):'';
      const cacheFiltered=stages&&denoiseOn&&s.neural.engine==='gpu';
      const filtered=cacheFiltered&&stages.get('filtered',noiseKey);
      if(filtered)replace(filtered);
      else if(denoiseOn) {
        let structure=stages?.get('structure');
        if(!structure){
          structure=this.structure(current);
          if(stages&&structure.size<=stages.limit/4)stages.keep('structure',structure);
        }
        try {
          if(s.neural.engine==='onnx') {
            if(!network) throw new Error('Недоступен модуль ONNX');
            const origin=frameMap(rect,w,h).slice(0,2);
            const clean=await network.infer(gpu,current,{...s.neural,origin},cacheKey,progress);
            try {run('network',{clean,structure,controls:denoise});}
            finally {if(!cacheKey)gpu.destroy(clean);}
          } else {
            for(const spacing of [1,2,4]){
              const regression=gpu.pass('guided',current,{spacing,controls:denoise});
              try {run('denoise',{spacing,controls:denoise,regression,structure});}
              finally {gpu.release(regression);}
            }
          }
        } finally {gpu.release(structure);}
        if(cacheFiltered)stages.keep('filtered',current,noiseKey);
      }
      const curvesOn=curveKeys.some(k=>s[k].some(([x,y])=>x!==y))||any(s,sections.parametric);
      const mixOn=mixer.some(keys=>any(s,keys)),gradeOn=grades.some(keys=>any(s,keys.slice(1)));
      const calibrationOn=any(s,sections.calibration);
      const advancedColor=s.ConvertToGrayscale||curvesOn||mixOn||gradeOn||calibrationOn;
      const colorOn=advancedColor||s.Vibrance||s.Saturation;
      const localOn=s.Texture||s.Clarity2012||s.Dehaze;
      const toneOn=meta.raw||s.neutral||s.Temperature!==meta.kelvin||s.Tint||any(s,sections.tone)||s.VignetteAmount;
      // Consecutive point operations may share one highp invocation.
      // Any spatial stage keeps its own intervening RGBA32F target.
      const combined=toneOn&&colorOn&&!localOn&&!advancedColor;
      if(toneOn&&!combined)replace(this.tone(current,s,meta,rect));
      if(localOn) {
        // The pyramid depends on incoming light, not on how its bands
        // are subsequently mixed. A strength drag only remixes the bands.
        const key=stages?JSON.stringify([noiseKey,toneOn?this.toneParams(current,s,meta,rect):null,pixelScale]):'';
        let pyramid=stages?.get('pyramid',key);
        try {
          if(!pyramid){
            for(let level=0;level<4;level++){
              const spacing=Math.max(1,Math.round((1<<level)*Math.min(1,pixelScale)));
              const next=gpu.pass('pyramid',pyramid||current,{level,spacing});
              gpu.release(pyramid);
              pyramid=next;
            }
            stages?.keep('pyramid',pyramid,key);
          }
          run('local',{pyramid,strength:[s.Texture/100,s.Clarity2012/100,s.Dehaze/100],pixelScale});
        }finally {gpu.release(pyramid);}
      }
      if(colorOn) {
        if(curvesOn) this.updateLUT(s);
        run(combined?'basic':'color',{
          ...(combined?this.toneParams(current,s,meta,rect):{}),
          lut:this.lut,curvesOn,mixOn,monochrome:s.ConvertToGrayscale,gradeOn,calibrationOn,
          bands:Array.from({length:8},(_,i)=>mixer.map(keys=>s[keys[i]]/100)).flat(),
          grades:grades.flatMap(([a,b,c])=>[s[a]/360,s[b]/100,s[c]/100]),
          primaryShift:[s.RedHue/100,s.GreenHue/100,s.BlueHue/100],
          primarySat:[s.RedSaturation/100,s.GreenSaturation/100,s.BlueSaturation/100],
          shade:s.ShadowTint/100,chroma:[s.Vibrance/100,s.Saturation/100,s.SplitToningBalance/100,s.ColorGradeBlending/100]
        });
      }
      if(s.Sharpness) run('sharpen',{sharp:[s.Sharpness/70,Math.max(.58,s.SharpenRadius*pixelScale),s.SharpenDetail/100,s.SharpenEdgeMasking/100]});
      if(s.GrainAmount||s.PostCropVignetteAmount) run('finish',{
        film:controls(s,sections.grain),edge:controls(s,sections.vignette.slice(0,4)),
        protection:[s.PostCropVignetteHighlightContrast/100,s.PostCropVignetteStyle],
        frameMap:frameMap(rect,w,h),pixels:[size.w,size.h]
      });
      return {target:current,compare};
    } catch(err) {gpu.release(current);gpu.release(compare);throw err;}
  }
  output(source,{compare=source,split=0,w=source.w,h=source.h,format='byte',warnings=0,encode=true}={}) {
    return this.gpu.pass('output',source,{original:compare||source,split,flip:false,warnings,encode,oneToOne:w===source.w&&h===source.h},w,h,format);
  }
  async bitmap(source,options={}) {
    // The card, loupe and cropper can request very different heights in
    // rapid succession. Snapshot the final sRGB pass at its own dimensions
    // instead of transferring a canvas back buffer shared with thumbnails.
    // Row zero of this FBO is already the top row of ImageData.
    const target=this.output(source,options);
    let pixels;
    try {pixels=this.gpu.read(target);}
    finally {this.gpu.release(target);}
    const bytes=new Uint8ClampedArray(pixels.buffer,pixels.byteOffset,pixels.byteLength);
    return createImageBitmap(new ImageData(bytes,target.w,target.h),{colorSpaceConversion:'none'});
  }
  display(source,{compare=source,split=0,w=source.w,h=source.h,warnings=0,screenSharp=false}={}) {
    const gpu=this.gpu;
    if(gpu.canvas.width!==w) gpu.canvas.width=w;
    if(gpu.canvas.height!==h) gpu.canvas.height=h;
    // The quick exporter is always 1:1 here. Encode the sharpened texel
    // directly to the display buffer, skipping an entire float round trip.
    if(screenSharp)gpu.draw(source.format==='red'?'screenSharpMono':'screenSharp',null,
      {src:source,sharp:[.32,.88,.32,.06]});
    else gpu.draw('output',null,{src:source,original:compare||source,split,flip:true,warnings,encode:true,oneToOne:w===source.w&&h===source.h});
    gpu.check();
    return gpu.canvas;
  }
  histogram(source) {
    const gpu=this.gpu;
    const {w,h}=fitSize(source.w,source.h,300,215);
    const small=this.output(source,{w,h});
    let bytes;
    try {bytes=gpu.read(small);}finally{gpu.release(small);}
    const bins=new Uint32Array(1024);
    for(let i=0;i<bytes.length;i+=4) {
      const r=bytes[i],g=bytes[i+1],b=bytes[i+2];
      bins[r]++;bins[256+g]++;bins[512+b]++;bins[768+Math.round(.2126*r+.7152*g+.0722*b)]++;
    }
    return bins;
  }
  sample(source,crop,x,y) {
    const {w,h}=sizeOf(source.meta,crop);
    const t=this.ingest(source,crop,{x:x-2.5/w,y:y-2.5/h,w:5/w,h:5/h},5,5);
    let data;
    try {data=this.gpu.read(t);}finally{this.gpu.release(t);}
    const rgb=[0,0,0];
    for(let i=0;i<data.length;i+=4) for(let k=0;k<3;k++) rgb[k]+=data[i+k]/25;
    return rgb;
  }
  focus(source,crop) {
    const gpu=this.gpu,{w,h}=sizeOf(source.meta,crop);
    const dest=webGeometry(source.meta,crop,'exact').crop;
    const sx=dest.w/crop.w,sy=dest.h/crop.h;
    const across=sx<sy,span=Math.min(sx,sy);
    if(span>=1-1e-10)return [.5,.5];
    const small=fitSize(w,h,256);
    const axis=across?small.w:small.h;
    // Quarter-pixel steps, endpoints and the precise geometric centre.
    const intervals=2*Math.max(1,Math.ceil((1-span)*axis*2));
    const t=this.ingest(source,crop,fullRect(),small.w,small.h);
    let line,score;
    try {
      line=gpu.pass('saliency',t,{across},axis,1);
      score=gpu.pass('window',line,{span,intervals},intervals+1,1);
      const data=gpu.read(score);
      let high=0,position=.5;
      for(let i=0;i<data.length;i+=4){
        if(data[i]>high){high=data[i];position=data[i+1];}
      }
      return across?[position,.5]:[.5,position];
    }finally{gpu.release(t);gpu.release(line);gpu.release(score);}
  }
  convolve(t,vertical,n,scale,origin,offset,keepScalar=false){
    const {gpu}=this;
    const table=lanczosTable(n,scale,origin,Math.round(origin*scale-offset));
    const kernels=gpu.texture(table.w,table.h,'float',table.pixels);
    const mono=t.format==='red';
    try{return gpu.pass(mono?'lanczosMono':'lanczos',t,{vertical,kernels},
      vertical?t.w:n,vertical?n:t.h,mono&&(!vertical||keepScalar)?'red':'float');}
    finally{gpu.destroy(kernels);}
  }
  // The caller transfers ownership of the native-resolution tile here.
  resize(t,w,h,scaleX,scaleY,dx,dy,screenSharp,ox=0,oy=0,keepScalar=false) {
    const gpu=this.gpu;
    const replace=next=>{gpu.release(t);t=next;};
    try {
      while(Math.min(scaleX,scaleY)>2) {
        replace(gpu.pass('halve',t,{},Math.ceil(t.w/2),Math.ceil(t.h/2),t.format==='red'?'red':'float'));
        scaleX/=2;scaleY/=2;dx/=2;dy/=2;
      }
      if(t.w!==w||Math.abs(scaleX-1)>.000001||Math.abs(dx)>.000001)
        replace(this.convolve(t,false,w,scaleX,ox,dx));
      if(t.format==='red'||t.h!==h||Math.abs(scaleY-1)>.000001||Math.abs(dy)>.000001)
        replace(this.convolve(t,true,h,scaleY,oy,dy,keepScalar));
      if(screenSharp) replace(gpu.pass('sharpen',t,{sharp:[.32,.88,.32,.06]}));
      return t;
    } catch(error) {gpu.release(t);throw error;}
  }
  dispose() { this.stages.clear();this.gpu.dispose(); }
}
