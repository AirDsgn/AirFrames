import {$,button,escape,icon,modal,plural,explain} from './common.js';
import {photoInput,WorkerPool} from '../core/pool.js';
import {exclusive,refreshHardware,modes,calibrationKey} from '../core/acceleration.js';
import {testDNG,rememberSample} from '../core/dng-benchmark.js';

const num=(n,dec=1)=>n.toLocaleString('ru-RU',{minimumFractionDigits:dec,maximumFractionDigits:dec});
const gb=n=>num(n/1024)+' ГБ';
const ms=n=>n<.5?'<1 мс':n>999?num(n/1000,2)+' с':num(n,0)+' мс';
const item=(label,value)=>'<dt>'+escape(label)+'</dt><dd>'+escape(value)+'</dd>';

export function speedButton(){
  return button('performance','cpu','Производительность','iconbtn speed-button'+(exclusive()?' ultra':''));
}
function adapterName(profile){
  const name=profile.renderer;
  if(!name)return 'Доступ к WebGL2 закрыт';
  if(/swiftshader/i.test(name))return 'SwiftShader';
  if(profile.software)return 'Программная графика';
  const card=name.replace(/^ANGLE \([^,]+,\s*/,'').replace(/\s*[(](R|TM)[)]/gi,'')
    .replace(/\s*[(]0x.*$|\s*Direct3D.*|,.*$/i,'').trim();
  return card||name;
}

function reportBlock(data){
  if(!data)return '';
  const live=data.seconds===undefined;
  const t=live?(performance.now()-data.start)/1000:data.seconds;
  const n=data.frames;
  const rate=n/Math.max(.01,t);
  const exporting=data.kind==='export';
  const name=exporting?'Экспорт':'Импорт';
  const heading=live?'В работе':data.aborted?'Прервано':'Завершено';
  const stages=exporting?
    [['read','Чтение'],['raw','RAW на ЦП'],['develop','Проявка¹'],['encode','JPEG / WebP¹'],['write','Запись']]:
    [['read','Чтение'],['raw','RAW на ЦП'],['develop','Превью'],['store','Копирование']];
  const detail=n?stages.filter(([key])=>data[key]>0).map(([key,label])=>item(label,ms(data[key]/n))).join(''):'';
  const note=data.reason|| (data.switched?'Переход на ЦП по времени серии':data.limited?'Снижена нагрузка на память':'');
  const memory=data.minimum<data.count?data.count+' → '+data.minimum:String(data.count);
  let notes=[];
  if(data.gpu)notes.push('WebGPU · '+plural(data.gpu));
  if(data.cpu)notes.push('RAW на ЦП · '+plural(data.cpu));
  if(data.mono)notes.push('Моно · '+plural(data.mono));
  if(data.linked)notes.push('Из камеры · '+plural(data.linked));
  if(data.gpuIndex)notes.push('Превью на GPU · '+plural(data.gpuIndex));
  else if(data.fastIndex)notes.push('Индекс DNG · '+plural(data.fastIndex));
  if(data.web)notes.push('Свет · '+plural(data.web));
  return '<section class="speed-report"><div class="row"><h4>'+name+'</h4><small>'+heading+'</small></div>'+
    '<strong>'+num(rate,2)+'</strong> фото/с<p>'+plural(n)+' · '+num(t)+' с</p>'+
    (notes.length?'<div class="speed-tags">'+notes.map(v=>'<span>'+escape(v)+'</span>').join('')+'</div>':'')+
    '<dl>'+item('Параллельно',memory)+'</dl>'+
    (detail?'<dl class="speed-stages">'+detail+(data.direct?item('Прямое чтение',String(data.direct)):'')+'</dl>':'')+
    (note?'<p class="fallback">'+escape(note)+'</p>':'')+'</section>';
}
function resultBlock(result){
  const {cpuMs,gpuMs,equal,engine,reason}=result;
  const text=!gpuMs?reason:!equal?'JPEG различаются. Для этой матрицы оставили обработку RAW на процессоре.':
    engine==='webgpu'?'JPEG совпали. В авторежиме выбран WebGPU для этого размера DNG.':
    'JPEG совпали. Выигрыш WebGPU меньше 7%. В авторежиме выбрана обработка RAW на процессоре.';
  return '<div class="speed-time"><span>ЦП + WebGL2<b>'+ms(cpuMs)+'</b></span>'+
    (gpuMs?'<span>WebGPU + WebGL2<b>'+ms(gpuMs)+'</b></span>':'')+
    '<span>'+result.width+' × '+result.height+'<b>'+num(1000/(engine==='webgpu'?gpuMs:cpuMs),2)+' фото/с</b></span></div>'+
    '<p>'+escape(text)+'</p>';
}
function card(profile){
  const {renderer,ultra,arc,software,free,physical,cores}=profile;
  const hardware=!!renderer&&!software&&!/^Web(Kit )?GL(?: Renderer)?$/i.test(renderer);
  const status=!renderer?'Только каталог':software?'Программный WebGL2':hardware?'WebGL2':'WebGL2 · адаптер скрыт';
  const cpu=ultra?'Core Ultra 7 155H · ':'';
  const ram=physical?' · свободно '+gb(free)+' из '+gb(physical):'';
  const device=cpu+plural(cores,'поток','потока','потоков')+ram;
  return '<div class="row"><strong title="'+escape(renderer)+'">'+escape(adapterName(profile))+'</strong>'+
    '<span class="speed-status '+(hardware?'enabled':'')+'">'+status+'</span></div>'+
    '<p>'+escape(device)+'</p>'+
    (hardware&&arc?'<p>Графика Intel Arc использует общую оперативную память.</p>':'');
}

export async function performancePanel(app){
  const current=app.project&&app.active;
  const selected=current?.meta?.format==='DNG'&&!current.pending?current:null;
  let timer,pool;
  const dialog=modal({title:'Производительность',glyph:'cpu',size:'speed-modal',
    body:'<div class="speed-panel">'+
      '<section id="speedCard">Проверяем графику…</section>'+
      '<section><label class="row speed-select">Обработка DNG<select id="dngEngine" disabled>'+
      '<option value="auto">Авто</option><option value="webgpu">Приоритет WebGPU</option>'+
      '<option value="compatible">Совместимость</option></select></label>'+
      '<p id="speedNote"></p></section>'+
      '<section id="speedRecent" hidden><h3>Последние операции</h3><div id="speedData"></div>'+
      '<button type="button" id="speedDetails" aria-expanded="false" aria-controls="speedData">'+
      icon('chevron-down',15)+'Время на кадр</button><p id="speedCaption" class="speed-stages"></p></section>'+
      '<section class="speed-test"><h3>Проверка на вашем DNG</h3>'+
      '<p>Один снимок, шесть настроек света, JPEG 1920 px по длинной стороне. Экспорт в память, без записи файла и изменений проекта.</p>'+
      '<input type="file" id="testFile" accept=".dng" hidden>'+
      (selected?'<span class="speed-file cut">'+escape(selected.name)+'</span>':'')+
      '<div class="row speed-test-actions">'+(selected?button('test-selected','zap','Проверить кадр','primary','disabled',16):'')+
      button('test-dng','folder-input',selected?'Другой DNG':'Выбрать DNG',selected?'secondary':'primary','disabled',16)+'</div>'+
      '<div id="speedResult" aria-live="polite"></div></section></div>',
    footer:(exclusive()?'<span class="muted">155H Exclusive Edition</span><span class="grow"></span>':'')+
      button('close-dialog','check','Готово','primary'),
    onclose:()=>{clearInterval(timer);pool?.close();}});
  const panel=$('.speed-panel',dialog),hardware=$('#speedCard',panel);
  const select=$('#dngEngine',panel),note=$('#speedNote',panel),result=$('#speedResult',panel),input=$('#testFile',panel);
  const recent=$('#speedRecent',panel),list=$('#speedData',panel);
  const details=$('#speedDetails',recent);
  details.onclick=()=>details.setAttribute('aria-expanded',String(recent.classList.toggle('show-stages')));
  const buttons=[...panel.querySelectorAll('.speed-test button')];
  const busy=()=>app.imports.size>0||app.exporter.busy||app.exporter.choosing;
  const refresh=()=>{
    const a=app.liveImport||app.importReport,b=app.liveExport||app.exportReport;
    recent.hidden=!(a||b);
    list.innerHTML=reportBlock(a)+reportBlock(b);
    details.hidden=!a?.frames&&!b?.frames;
    $('#speedCaption',panel).textContent=b?.encode?'¹ Время вывода включает ожидание графики. Этапы могут выполняться параллельно.':'';
    for(const btn of buttons)btn.disabled=busy()||!!pool||!app.glRenderer;
    if(!pool)result.textContent=busy()?'Проверка доступна после завершения текущей серии.':'';
    if(!busy())clearInterval(timer);
  };
  refresh();
  if(busy())timer=setInterval(refresh,650);
  try{
    await app.canDevelop();
    if(!panel.isConnected)return;
    const profile=await refreshHardware(app);
    if(!panel.isConnected)return;
    hardware.innerHTML=card(profile);
    select.value=profile.choice;
    select.disabled=!app.glRenderer;
    select.options[1].disabled=!profile.available||profile.software;
    const hint=()=>{
      const sample=selected&&app.prefs.dngCalibration?.find?.(s=>s.key===calibrationKey(profile,selected.meta));
      const eligible=profile.available&&!profile.software;
      note.textContent=!app.glRenderer?'Для проявки нужен WebGL2 с поддержкой float.':
        select.value==='compatible'?'Декодирование и цветовая интерполяция на ЦП. Проявка через WebGL2.':
        !eligible?'Аппаратный WebGPU недоступен. Для DNG используется процессор.':
        profile.free!==null&&profile.free<3000?'Памяти для WebGPU сейчас мало. При экспорте приложение проверит её снова.':
        sample?.equal===false?'Результаты WebGPU и процессора различаются. Для этой матрицы используется ЦП.':
        select.value==='webgpu'?'Пробуем WebGPU для цветных DNG. При ошибке обработку завершит процессор.':
        sample?'Выбор по результатам проверки для этого кадра · '+(sample.engine==='webgpu'?'WebGPU':'ЦП')+'.':
        profile.tuned?'При экспорте цветных DNG доступен WebGPU. Число одновременных кадров зависит от памяти.':
        'Приоритет у процессора. Проверка на вашем снимке поможет выбрать WebGPU.';
    };
    select.onchange=()=>{
      if(!modes.includes(select.value))return;
      app.prefs.dngEngine=select.value;app.persistPrefs();hint();
    };
    hint();refresh();
    const test=async source=>{
      if(pool||busy()||!panel.isConnected)return;
      pool=new WorkerPool(1,'Проверка DNG');
      for(const btn of buttons)btn.disabled=true;
      select.disabled=true;
      const progress=label=>{
        if(!panel.isConnected)throw new DOMException('Остановлено','AbortError');
        result.innerHTML='<div class="row">'+icon('cpu',16)+escape(label)+'</div>';
        result.scrollIntoView({block:'nearest'});
      };
      try{
        const p=await refreshHardware(app);
        if(!panel.isConnected)return;
        const report=await testDNG(pool,p,{...source,gpuIndex:p.tuned&&p.choice!=='compatible'&&(p.free===null||p.free>=2400)},progress);
        if(!panel.isConnected)return;
        if(report.gpuMs){
          app.prefs.dngCalibration=rememberSample(app.prefs.dngCalibration,report);
          app.persistPrefs();
          hint();
        }
        result.innerHTML=resultBlock(report);
        result.scrollIntoView({block:'nearest'});
      }catch(e){
        if(panel.isConnected)result.textContent=explain(e);
      }finally{
        pool.close();pool=null;
        for(const btn of buttons)btn.disabled=busy();
        select.disabled=false;
      }
    };
    if(selected)$('[data-action="test-selected"]',panel).onclick=()=>test(photoInput(selected));
    $('[data-action="test-dng"]',panel).onclick=()=>input.click();
    input.onchange=()=>{
      const file=input.files[0];input.value='';
      if(file)test({name:file.name,file});
    };
  }catch(e){hardware.textContent=explain(e);}
}
