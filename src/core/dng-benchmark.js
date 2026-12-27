import {calibrationKey} from './acceleration.js';

// Measure full-file work, including I/O, reconstruction, upload, colour,
// scaling and a genuine JPEG, in a separate serial worker. The first pass
// of each pipeline warms the driver, colour tables and encoder. Reverse
// order for the second pair to reduce cache / thermal bias.
const light={Exposure2012:.46,Contrast2012:21,Highlights2012:-52,Shadows2012:34,Whites2012:-22,Blacks2012:-15};
const options={mode:'long',format:'jpeg',quality:.88,sharp:true,metadata:{exif:false}};

export function chooseEngine(cpuMs,gpuMs,equal){
  // Prefer the well bounded CPU path when the difference is noise.
  return equal&&gpuMs>0&&gpuMs<cpuMs*.93?'webgpu':'compatible';
}

export function rememberSample(samples,test){
  if(!test.key||!test.gpuMs)return samples;
  const {key,engine,cpuMs,gpuMs,equal}=test;
  return [{key,engine,cpuMs,gpuMs,equal},...(Array.isArray(samples)?samples:[]).filter(s=>s.key!==key)].slice(0,12);
}

export async function testDNG(pool,profile,input,progress){
  if(!/\.dng$/i.test(input.name))throw Error('Выберите оригинал DNG');
  if(profile.free!==null&&profile.free<1400)throw Error('Слишком мало свободной памяти. Закройте другие приложения и повторите проверку.');
  progress('Читаем оригинал');
  const {file,meta,state}=await pool.run('sample',input);
  const name=input.name;
  const report={width:meta.width,height:meta.height,key:calibrationKey(profile,meta)};
  const run=async(gpu,label)=>{
    progress(label);
    // Exercise the identical read path for catalog originals and selected
    // files. The private worker evicts each result before the next run.
    const source=input.id&&!input.file&&!input.folderId?{id:input.id}:{id:crypto.randomUUID(),file};
    const payload={...source,meta,name,state:{...state,...light},options,compute:gpu};
    const at=performance.now();
    const result=await pool.run('export',payload);
    const ms=performance.now()-at;
    if(!result.blob?.size||result.blob.type!=='image/jpeg')throw Error('Не удалось проверить JPEG');
    // Hash comparison is outside the measured interval.
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await result.blob.arrayBuffer()))).join('.');
    return {ms,hash,timing:result.timing};
  };
  const cpu=await run(false,'Подготовка · процессор и WebGL2');
  report.output=cpu.timing.web?'Быстрый экспорт':'Экспорт для веба';
  const reason=cpu.timing.mono?'Монохромный DNG обходится без цветовой интерполяции.':
    profile.software?'WebGL2 работает программно. Проверьте параметры ускорения и драйвер.':
    !profile.available?'В этом окне нет доступа к WebGPU.':
    profile.free!==null&&profile.free<3000?'Для сравнения нужно около 3 ГБ свободной памяти.':
    meta.width*meta.height>48_000_000?'Этот кадр больше лимита WebGPU в 48 Мп.':'';
  const gpu=reason?null:await run(true,'Проверка WebGPU и 16-битного цвета');
  if(!gpu?.timing.gpu){
    const a=await run(false,'Измеряем экспорт · процессор и WebGL2');
    return {...report,cpuMs:a.ms,reason:reason||gpu?.timing.reason||'Для этого DNG используется обычная обработка LibRaw.'};
  }
  let cpuMs=0,gpuMs=0,equal=gpu.hash===cpu.hash;
  let step=0;
  for(const useGPU of [false,true,true,false]){
    const r=await run(useGPU,++step+' из 4 · '+(useGPU?'WebGPU':'Процессор')+' и WebGL2');
    if(useGPU&&!r.timing.gpu)return {...report,cpuMs:cpu.ms,reason:r.timing.reason||'Проверка WebGPU прервана'};
    if(useGPU)gpuMs+=r.ms/2;
    else cpuMs+=r.ms/2;
    equal=equal&&r.hash===cpu.hash;
  }
  return {...report,cpuMs,gpuMs,equal,engine:chooseEngine(cpuMs,gpuMs,equal),adapter:gpu.timing.gpu.adapter};
}
