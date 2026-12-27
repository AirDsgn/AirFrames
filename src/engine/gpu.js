import {I} from './math.js';
import {isSoftware} from '../core/acceleration.js';

const shaderNames=['triangle','common','ingest','raster','tone','pyramid','local','tensor','coherence','guided','denoise','network','color','basic','sharpen','finish','halve','lanczos','viewport','output','saliency','window','light','index'];
// The texture format and the transfer function are constant over a draw.
// Specialize the common paths so unused ICC lookups and nonlinear branches
// are eliminated by the shader compiler, even on software GL drivers.
const variants={
  sensor:['INTEGER_INPUT'],
  layers:['LAYERS'],
  layers16:['LAYERS','INTEGER_INPUT'],
  camera16:['INTEGER_INPUT','DIRECT_CAMERA'],
  mono16:['INTEGER_INPUT','DIRECT_CAMERA','MONO_INPUT'],
  monoLayers:['LAYERS','INTEGER_INPUT','DIRECT_CAMERA','MONO_INPUT'],
  rasterUV:['DIRECT_SRGB8'],
  linearUV:['DIRECT_LINEAR'],
  lightFractional:['INTEGER_INPUT','FRACTIONAL'],
  lightTable:['LIGHT_TABLE'],
  lightMono:['LIGHT_MONO'],
  screenSharp:['SCREEN_SHARP'],
  screenSharpMono:['SCREEN_SHARP','MONO_INPUT'],
  lanczosMono:['MONO_INPUT']
};
let sources;
async function shaderFiles(){
  return Object.fromEntries(await Promise.all([...shaderNames,'area','sample'].map(async key=>{
    const res=await fetch(new URL('../shaders/'+key+'.glsl',import.meta.url));
    if(!res.ok) throw new Error('GLSL · '+key+' · '+res.status);
    return [key,await res.text()];
  })));
}
export async function createGPU(canvas=new OffscreenCanvas(1,1),{lazy=false}={}) {
  sources??=shaderFiles().catch(error=>{sources=null;throw error;});
  return new GPU(canvas,await sources,lazy);
}
export class GPU {
  constructor(canvas,files,lazy=false) {
    this.canvas=canvas;
    const gl=this.gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false,
      preserveDrawingBuffer:false,powerPreference:'high-performance'});
    if(!gl || !gl.getExtension('EXT_color_buffer_float'))
      throw new DOMException('Для проявки нужны WebGL 2 и EXT_color_buffer_float. Включите аппаратное ускорение в браузере.','WebGLUnavailable');
    this.linear=!!gl.getExtension('OES_texture_float_linear');
    const ext=gl.getExtension('WEBGL_debug_renderer_info');
    this.renderer=ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);
    this.software=isSoftware(this.renderer);
    this.maxSize=gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.programs={};
    this.pool=[];
    this.bytes=0;
    this.peak=0;
    this.freeBytes=0;
    this.allocations=new Set();
    this.framebuffer=gl.createFramebuffer();
    gl.disable(gl.DITHER);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
    gl.pixelStorei(gl.PACK_ALIGNMENT,1);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,gl.NONE);
    this.vao=gl.createVertexArray();gl.bindVertexArray(this.vao);
    this.files=files;
    this.vertex=this.compile(gl.VERTEX_SHADER,files.triangle,'triangle');
    if(!lazy)this.preparePrograms([...shaderNames.slice(2),...Object.keys(variants)]);
  }
  preparePrograms(names) {
    const {gl,files,vertex}=this;
    const programs=[];
    for(const name of names) {
      if(this.programs[name])continue;
      const defines=variants[name]||[];
      const header='#version 300 es\n'+(this.linear?'':'#define MANUAL_LINEAR\n')+
        defines.map(k=>'#define '+k+'\n').join('');
      const file=name.startsWith('screenSharp')?'sharpen':name.startsWith('light')?'light':name==='lanczosMono'?'lanczos':defines.length?'ingest':name;
      const source=files[file].replace(/#include <(area|tone|color|sample)>/g,(_,key)=>files[key]);
      const fragment=this.compile(gl.FRAGMENT_SHADER,header+files.common+'\n#line 1\n'+source,name);
      const program=gl.createProgram();
      gl.attachShader(program,vertex);
      gl.attachShader(program,fragment);
      gl.linkProgram(program);
      programs.push({program,fragment,name});
    }
    for(const {program,fragment,name} of programs) {
      if(!gl.getProgramParameter(program,gl.LINK_STATUS)) {
        throw new Error('GLSL '+name+' · '+[gl.getShaderInfoLog(vertex),gl.getShaderInfoLog(fragment),gl.getProgramInfoLog(program)].filter(Boolean).join('\n'));
      }
      const setters=[];
      const count=gl.getProgramParameter(program,gl.ACTIVE_UNIFORMS);
      let unit=0;
      for(let i=0;i<count;i++){
        const u=gl.getActiveUniform(program,i);
        const loc=gl.getUniformLocation(program,u.name);
        const key=u.name.replace(/\[0\]$/,'');
        let fn;
        switch(u.type) {
          case gl.FLOAT:fn=v=>gl.uniform1f(loc,v);break;
          case gl.FLOAT_VEC2:fn=v=>gl.uniform2fv(loc,v);break;
          case gl.FLOAT_VEC3:fn=v=>gl.uniform3fv(loc,v);break;
          case gl.FLOAT_VEC4:fn=v=>gl.uniform4fv(loc,v);break;
          case gl.INT_VEC2:fn=v=>gl.uniform2iv(loc,v);break;
          case gl.INT:case gl.BOOL:fn=v=>gl.uniform1i(loc,v);break;
          case gl.FLOAT_MAT3:fn=v=>gl.uniformMatrix3fv(loc,false,v);break;
          case gl.SAMPLER_2D_ARRAY:case gl.UNSIGNED_INT_SAMPLER_2D_ARRAY:
          case gl.UNSIGNED_INT_SAMPLER_2D:
          case gl.SAMPLER_2D:{
            const id=unit++;
            fn=t=>{gl.activeTexture(gl.TEXTURE0+id);gl.bindTexture(t.layerSize?gl.TEXTURE_2D_ARRAY:gl.TEXTURE_2D,t.tex);gl.uniform1i(loc,id);};
            break;
          }
          default:throw new Error('GLSL · '+key);
        }
        setters.push({key,fn});
      }
      this.programs[name]={program,setters};
      gl.deleteShader(fragment);
    }
  }
  compile(type,code,name) {
    const gl=this.gl,s=gl.createShader(type);
    if(!s) throw new Error('Не удалось создать шейдер '+name);
    gl.shaderSource(s,code);
    gl.compileShader(s);
    return s;
  }
  stats() {
    return {renderer:this.renderer,maxSize:this.maxSize,linear:this.linear,
      programs:Object.keys(this.programs).length,active:this.bytes-this.freeBytes,pooled:this.freeBytes,peak:this.peak};
  }
  texture(w,h,format='float',pixels=null) {
    const gl=this.gl;
    const bitmap=typeof ImageBitmap!=='undefined'&&pixels instanceof ImageBitmap;
    const mono=format==='mono',integer=mono||format==='uint';
    const scalar=format==='red';
    const bytes=mono?2:scalar||format==='byte'||format==='srgb'?4:integer?8:16;
    const size=w*h*bytes;
    let tex;
    try {
      if(!(w>0&&h>0&&w<=this.maxSize&&h<=this.maxSize)) throw new Error('Размер текстуры '+w+'×'+h+' превышает лимит '+this.maxSize);
      tex=gl.createTexture();
      if(!tex) throw new Error('Видеопамять недоступна');
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D,tex);
      const filter=integer||scalar||(!this.linear&&format==='float')?gl.NEAREST:gl.LINEAR;
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,filter);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,filter);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      const internal=scalar?gl.R32F:mono?gl.R16UI:integer?gl.RGBA16UI:format==='srgb'?gl.SRGB8_ALPHA8:format==='byte'?gl.RGBA8:gl.RGBA32F;
      gl.texStorage2D(gl.TEXTURE_2D,1,internal,w,h);
      if(pixels) {
        if(bitmap)gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        else gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,w,h,scalar?gl.RED:mono?gl.RED_INTEGER:integer?gl.RGBA_INTEGER:gl.RGBA,
          integer?gl.UNSIGNED_SHORT:format==='byte'||format==='srgb'?gl.UNSIGNED_BYTE:gl.FLOAT,pixels);
        this.check();
      }
    } catch(error){
      if(tex)gl.deleteTexture(tex);
      throw error;
    } finally {if(bitmap)pixels.close();}
    const entry={tex,w,h,size,format,free:false};
    this.allocations.add(entry);
    this.bytes+=size;
    this.peak=Math.max(this.bytes,this.peak);
    return entry;
  }
  async layered(frame) {
    const {w,h,pixels,bitmap}=frame,gl=this.gl;
    const limit=Math.min(4096,this.maxSize);
    const width=Math.ceil(w/Math.ceil(w/limit)),height=Math.ceil(h/Math.ceil(h/limit));
    const count=Math.ceil(w/width)*Math.ceil(h/height);
    const mono=!!frame.monoPlane;
    const format=mono?'mono':bitmap?'byte':pixels instanceof Float32Array?'float':'uint';
    const size=count*width*height*(mono?2:format==='byte'?4:format==='float'?16:8);
    const tex=gl.createTexture(),target=gl.TEXTURE_2D_ARRAY;
    let layer=0;
    try {
      if(!tex)throw new Error('Видеопамять недоступна');
      if(count>gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS))throw new Error('Размер кадра превышает число слоёв видеокарты');
      gl.bindTexture(target,tex);
      gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texStorage3D(target,1,mono?gl.R16UI:format==='uint'?gl.RGBA16UI:format==='float'?gl.RGBA32F:gl.RGBA8,width,height,count);
      if(!bitmap) gl.pixelStorei(gl.UNPACK_ROW_LENGTH,w);
      for(let y=0;y<h;y+=height) for(let x=0;x<w;x+=width) {
        const cw=Math.min(w-x,width),ch=Math.min(h-y,height);
        if(bitmap) {
          const tile=await createImageBitmap(bitmap,x,y,cw,ch);
          try { gl.texSubImage3D(target,0,0,0,layer,cw,ch,1,gl.RGBA,gl.UNSIGNED_BYTE,tile); }
          finally { tile.close(); }
        } else {
          gl.texSubImage3D(target,0,0,0,layer,cw,ch,1,mono?gl.RED_INTEGER:format==='uint'?gl.RGBA_INTEGER:gl.RGBA,
            mono||format==='uint'?gl.UNSIGNED_SHORT:gl.FLOAT,pixels,(y*w+x)*(mono?1:4));
        }
        layer++;
      }
      this.check();
    } catch(err) {gl.deleteTexture(tex);throw err;}
    finally { gl.pixelStorei(gl.UNPACK_ROW_LENGTH,0);bitmap?.close(); }
    const entry={tex,w,h,size,format,free:false,layerSize:[width,height]};
    this.allocations.add(entry);
    this.bytes+=size;
    this.peak=Math.max(this.peak,this.bytes);
    return entry;
  }
  async upload(frame) {
    const isFloat=frame.pixels instanceof Float32Array;
    const format=frame.monoPlane?'mono':frame.bitmap?'byte':isFloat?'float':'uint';
    const t=frame.w>this.maxSize||frame.h>this.maxSize?await this.layered(frame):this.texture(frame.w,frame.h,format,frame.bitmap||frame.pixels);
    if(frame.response){
      try {t.response=this.texture(256,frame.response.length/1024,'float',frame.response);}
      catch(error){this.destroy(t);throw error;}
    }
    return Object.assign(t,{encoding:frame.response?5:frame.raw?1:isFloat?2:frame.gamma?3:0,
      matrix:frame.matrix||I,gain:frame.scale||1,gamma:frame.gamma||1,orientation:frame.orientation||1,meta:frame.meta});
  }
  acquire(w,h,format='float') {
    const i=this.pool.findIndex(t=>t.w===w&&t.h===h&&t.format===format);
    if(i<0) return this.texture(w,h,format);
    const [t]=this.pool.splice(i,1);
    t.free=false;
    this.freeBytes-=t.size;
    return t;
  }
  // A cached image and the active pass each own a reference. A texture
  // must never return to the transient pool while either owner can read it.
  retain(t) {
    if(!t?.tex||t.free)throw new Error('Попытка удержать освобождённую текстуру');
    t.extraRefs=(t.extraRefs||0)+1;
    return t;
  }
  release(t) {
    if(!t?.tex||t.free) return;
    if(t.extraRefs>0){t.extraRefs--;return;}
    t.free=true;this.pool.push(t);this.freeBytes+=t.size;
    this.trim(128*1024**2);
  }
  trim(limit=0) {
    while(this.freeBytes>limit && this.pool.length) this.destroy(this.pool[0]);
  }
  destroy(t) {
    if(!t?.tex) return;
    if(t.free) {
      this.pool.splice(this.pool.indexOf(t),1);
      this.freeBytes-=t.size;
    }
    if(t.response){this.destroy(t.response);t.response=null;}
    this.gl.deleteTexture(t.tex);
    this.allocations.delete(t);
    t.tex=null;this.bytes-=t.size;
  }
  bind(t) {
    const gl=this.gl;
    if(!t) {gl.bindFramebuffer(gl.FRAMEBUFFER,null);return;}
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t.tex,0);
    if(!t.verified) {
      const status=gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if(status!==gl.FRAMEBUFFER_COMPLETE) throw new Error('Framebuffer · '+status);
      t.verified=true;
    }
  }
  draw(name,out,values) {
    const gl=this.gl;
    if(!this.programs[name])this.preparePrograms([name]);
    const {program,setters}=this.programs[name];
    this.bind(out);
    gl.viewport(0,0,out?.w||this.canvas.width,out?.h||this.canvas.height);
    gl.useProgram(program);
    for(const {key,fn} of setters) {
      const value=values[key];
      if(value===undefined) throw new Error('Нет параметра '+name+'.'+key);
      if(out&&value===out) throw new Error('Конфликт чтения и записи '+name);
      fn(value);
    }
    gl.drawArrays(gl.TRIANGLES,0,3);
    return out;
  }
  pass(name,src,params={},w=src.w,h=src.h,format='float') {
    const output=this.acquire(w,h,format);
    try {return this.draw(name,output,{src,...params});}
    catch(error){this.destroy(output);throw error;}
  }
  async fence() {
    const gl=this.gl,sync=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
    if(!sync)throw new Error('Не удалось синхронизировать WebGL');
    gl.flush();
    try {
      for(;;) {
        const status=gl.clientWaitSync(sync,0,0);
        if(status===gl.WAIT_FAILED)throw new Error('Ошибка синхронизации WebGL');
        if(status!==gl.TIMEOUT_EXPIRED)return;
        await new Promise(resolve=>{setTimeout(resolve,2);});
      }
    } finally {gl.deleteSync(sync);}
  }
  async stripedPass(name,src,params,w,h,onRows) {
    const gl=this.gl;
    // The software driver shares the browser's compositor queue. Limit a
    // submitted batch by *input* sample count, leaving room for UI frames.
    const [gx,gy]=params.grid;
    const samples=this.software?(name==='raster'?1572864:524288):6*1024**2;
    const rows=Math.max(1,Math.floor(samples/(w*gx*gy)));
    if(rows>=h)return this.pass(name,src,params,w,h);
    const output=this.acquire(w,h);
    gl.enable(gl.SCISSOR_TEST);
    try {
      for(let y=0;y<h;y+=rows) {
        gl.scissor(0,y,w,Math.min(rows,h-y));
        this.draw(name,output,{src,...params});
        if(y+rows<h) {
          await this.fence();
          onRows?.(y+rows,h);
        }
      }
      return output;
    } catch(error){this.destroy(output);throw error;}
    finally{gl.disable(gl.SCISSOR_TEST);}
  }
  read(t,x=0,y=0,w=t.w,h=t.h) {
    const gl=this.gl;
    this.bind(t);
    const bytes=t.format==='byte';
    const data=bytes?new Uint8Array(w*h*4):new Float32Array(w*h*4);
    gl.readPixels(x,y,w,h,gl.RGBA,bytes?gl.UNSIGNED_BYTE:gl.FLOAT,data);
    this.check();
    return data;
  }
  check() {
    const code=this.gl.getError();
    if(code!==this.gl.NO_ERROR || this.gl.isContextLost()) throw new Error('WebGL · '+code+(this.gl.isContextLost()?' · контекст потерян':''));
  }
  dispose() {
    for(const t of this.allocations) this.destroy(t);
    for(const {program} of Object.values(this.programs)) this.gl.deleteProgram(program);
    this.gl.deleteFramebuffer(this.framebuffer);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteShader(this.vertex);
  }
}
