import {$,button,bytes,cameraData,closeDialog,escape,icon,modal,notify,plural,run} from './common.js';
import {adjustClock,cameraId,cameraLabel,capture,clockLabel,deltaLabel,differenceSeconds,ruleKey,sessionOf,zoneMinutes,zoneString} from '../metadata/time.js';
import {sensorFor,geometryFor} from '../metadata/optics.js';
import {hasLocation} from '../metadata/gpx.js';
import {sizeOf} from '../engine/geometry.js';

export const option=(key,label,active)=>'<option value="'+escape(key)+'" '+(key===active?'selected':'')+'>'+escape(label)+'</option>';
const field=(label,id,options)=>'<label class="field">'+label+'<select id="'+id+'">'+options+'</select></label>';
const number=(label,id,max,step=1,min=0)=>'<label class="field">'+label+'<input required id="'+id+'" type="number" min="'+min+'" max="'+max+'" step="'+step+'"></label>';
const fmt=(value,unit='',decimals=2)=>Number.isFinite(value)?value.toLocaleString('ru',{maximumFractionDigits:decimals})+unit:null;
const section=(label,rows)=>'<section><h3>'+label+'</h3><dl class="metadata">'+rows.filter(([,v])=>v!=null&&v!=='').map(([name,v])=>
  '<dt>'+escape(name)+'</dt><dd>'+escape(v)+'</dd>').join('')+'</dl></section>';
const cancel=()=>button('close-dialog','','Отмена','secondary');
const safeValue=(id,values)=>values.includes(id)?id:values[0];
const sourceNames={exif:'EXIF','embedded-exif':'EXIF превью',rw2:'заголовок RW2',
  'electronic-level':'уровень камеры','lens-id':'код объектива',
  apex:'расчёт APEX',libraw:'LibRaw',manual:'вручную',profile:'профиль',xmp:'XMP'};
function cameras(survey){
  const groups=new Map();
  for(const p of survey.ready()){
    const id=cameraId(p.meta);
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id).push(p);
  }
  return groups;
}
const cameraOptions=(groups,active)=>[...groups].map(([id,rows])=>option(id,cameraLabel(rows[0].meta)+' · '+rows.length,active)).join('');

export function clocks(survey){
  const {app}=survey,groups=cameras(survey),keys=[...groups.keys()];
  keys.sort((a,b)=>Number(groups.get(b).some(p=>p.meta.clock))-Number(groups.get(a).some(p=>p.meta.clock)));
  const pair=app.selection.size===2?app.selected:[];
  const pairKeys=pair.map(p=>cameraId(p.meta));
  const reference=safeValue(survey.config.primary,keys.slice().sort((a,b)=>{
    const m=id=>groups.get(id)[0].meta;
    return (m(a).equivalent||m(a).focal||Infinity)-(m(b).equivalent||m(b).focal||Infinity);
  }));
  const target=pairKeys.find(id=>id!==reference)||
    (app.active&&cameraId(app.active.meta)!==reference?cameraId(app.active.meta):keys.find(id=>id!==reference))||reference;
  const dlg=modal({title:'Синхронизация камер',glyph:'clock',size:'survey-dialog sync-clocks',
    body:'<form id="timeForm" class="survey-stack">'+field('Основная камера','mainCamera',cameraOptions(groups,reference))+
      field('Настроить часы','clockCamera',cameraOptions(groups,target))+
      field('Применить к снимкам','clockSession','')+
      '<div class="clock-grid">'+field('Знак','clockSign',option('-','−','-')+option('+','+'))+
      number('Часы','clockHours',87600)+number('Минуты','clockMinutes',59)+number('Секунды','clockSeconds',59.999,.001)+'</div>'+
      '<div class="survey-grid zone-row"><label class="field">Смещение UTC<input id="clockZone" type="text" autocomplete="off" maxlength="6" aria-describedby="zoneHelp"></label>'+
      '<span id="zoneHelp" class="muted">Например, +03:00. Пустое поле сохранит пояс из EXIF.</span></div>'+
      '<output class="survey-note" id="clockPreview" aria-live="polite"></output>'+
      '<div class="survey-row">'+button('derive-time','git-compare-arrows','По двум кадрам','secondary','',16)+
      '<span id="pairFeedback" class="muted"></span></div></form>',
    footer:button('reset-clock','rotate-ccw','Сбросить','quiet','',16)+'<span class="grow"></span>'+cancel()+
      '<button form="timeForm" class="primary" data-action="save-clock">'+icon('check',16)+'Применить</button>'});
  const camera=$('#clockCamera'),session=$('#clockSession'),primary=$('#mainCamera'),zone=$('#clockZone'),form=$('#timeForm');
  const hours=$('#clockHours'),minutes=$('#clockMinutes'),seconds=$('#clockSeconds'),sign=$('#clockSign');
  const preview=$('#clockPreview'),pairButton=$('[data-action="derive-time"]',dlg),feedback=$('#pairFeedback');
  const rules=survey.config.clocks||{};
  const key=()=>ruleKey(camera.value,session.value);
  const source=()=>groups.get(camera.value).filter(p=>!session.value||sessionOf(p)===session.value);
  let resetting=false;
  function split(delta){
    sign.value=delta<=0?'-':'+';
    const units=Math.round(Math.abs(delta)*1000);
    hours.value=Math.floor(units/3600000);
    minutes.value=Math.floor(units%3600000/60000);
    seconds.value=units%60000/1000;
  }
  function values(){
    const secondsTotal=hours.valueAsNumber*3600+minutes.valueAsNumber*60+seconds.valueAsNumber;
    const z=zone.value.trim(),u=zoneMinutes(z);
    zone.setCustomValidity(z&&u==null?'Укажите смещение от −14:00 до +14:00.':'');
    return {seconds:Math.round(secondsTotal*1000)/1000*(sign.value==='-'?-1:1)||0,zone:u};
  }
  const pairShots=()=>[pair.find(p=>cameraId(p.meta)===primary.value),pair.find(p=>cameraId(p.meta)===camera.value)];
  function render(){
    const v=values(),rows=source();
    const [ref,other]=pairShots();
    const ok=ref&&other&&ref!==other&&(!session.value||sessionOf(other)===session.value)&&ref.meta.clock&&other.meta.clock;
    pairButton.disabled=!ok;
    feedback.textContent=ok?'Эталон · '+ref.name+' → '+other.name:'Выделите два снимка одного события с разных камер на полотне.';
    if(!form.checkValidity()){preview.textContent='Проверьте поправку и смещение UTC.';return;}
    const applicable=rows.filter(p=>session.value||!Object.hasOwn(rules,ruleKey(camera.value,sessionOf(p))));
    const pick=ok&&applicable.includes(other)?other:app.active&&applicable.includes(app.active)&&app.active.meta.clock?
      app.active:applicable.find(p=>p.meta.clock);
    const count=applicable.reduce((n,p)=>n+!!p.meta.clock,0);
    preview.innerHTML='<div class="survey-row"><strong>'+deltaLabel(v.seconds)+'</strong><span class="cut">'+(pick?escape(pick.name):'Нет кадров со временем')+'</span></div>'+
      (pick?'<dl class="metadata"><dt>EXIF</dt><dd>'+clockLabel(pick.meta.clock)+'</dd><dt>Результат</dt><dd>'+clockLabel(adjustClock(pick.meta.clock,v))+'</dd></dl>':'')+
      '<small>'+plural(count)+' со временем'+(rows.length>applicable.length?' · с отдельной поправкой сессии '+(rows.length-applicable.length):'')+
      (resetting&&session.value?' · будет применено правило камеры':'')+'</small>';
  }
  function fill(rule){
    split(rule.seconds||0);zone.value=zoneString(rule.zone)||'';render();
  }
  function loadRule(){
    resetting=false;
    fill(rules[key()]||rules[camera.value]||{});
  }
  function loadSessions(){
    const sessions=new Map();
    for(const p of groups.get(camera.value)){
      const id=sessionOf(p);
      if(!sessions.has(id))sessions.set(id,{name:p.sessionLabel||'Предыдущий импорт',count:0});
      sessions.get(id).count++;
    }
    session.innerHTML=option('','Все сессии без отдельной поправки')+
      [...sessions].map(([id,v],i)=>option(id,(i+1)+'. '+v.name+' · '+v.count+(rules[ruleKey(camera.value,id)]?' · своя поправка':''))).join('');
    const other=pairShots()[1];
    if(other&&rules[ruleKey(camera.value,sessionOf(other))])session.value=sessionOf(other);
    loadRule();
  }
  form.oninput=()=>{resetting=false;render();};
  camera.onchange=loadSessions;
  session.onchange=loadRule;
  primary.onchange=()=>{
    if(pairKeys.includes(primary.value)&&new Set(pairKeys).size===2){
      camera.value=pairKeys.find(id=>id!==primary.value);loadSessions();
    }else render();
  };
  pairButton.onclick=()=>run(()=>{
    const [ref,other]=pairShots();
    values();if(!zone.reportValidity())return;
    if(!session.value&&rules[ruleKey(camera.value,sessionOf(other))]){
      session.value=sessionOf(other);loadRule();
    }
    const base=adjustClock(other.meta.clock,{zone:values().zone});
    const difference=differenceSeconds(capture(ref,app.project).corrected,base);
    if(Math.abs(difference)>=87601*3600)throw Error('Проверьте даты двух выбранных кадров.');
    resetting=false;split(difference);render();
  });
  $('[data-action=reset-clock]',dlg).onclick=()=>{resetting=true;fill(session.value?rules[camera.value]||{}:{});};
  form.onsubmit=e=>{
    e.preventDefault();
    const v=values();if(!form.reportValidity())return;
    const clocks={...rules};
    if(resetting||(!session.value&&!v.seconds&&v.zone==null))delete clocks[key()];
    else clocks[key()]=v;
    survey.change({clocks,primary:primary.value},'Синхронизация камер');
    closeDialog();notify('Часы обновлены. Привязка к трекам пересчитана.','success');
  };
  loadSessions();
}

export function sensorDialog(survey,photo){
  const groups=cameras(survey),keys=[...groups.keys()];
  if(!keys.length)return notify('Сначала добавьте фотографии.');
  const id=safeValue(photo&&cameraId(photo.meta),keys);
  const dlg=modal({title:'Профили камер',glyph:'camera',size:'survey-dialog sensors',
    body:'<form id="sensorForm" class="survey-stack">'+field('Камера проекта','profileId',cameraOptions(groups,id))+
      '<div class="survey-grid">'+number('Ширина матрицы, мм','sensorW',250,'any',.1)+number('Высота матрицы, мм','sensorH',250,'any',.1)+'</div>'+
      field('Тип сенсора','sensorKind',option('','По имеющимся данным')+option('mono','Монохромный')+option('color','Цветной'))+
      '<output id="sensorPreview" class="survey-note"></output>'+
      '<p class="muted">Укажите размер активной области до цифрового кропа. Используется физическое фокусное расстояние объектива. Профиль действует в этом проекте.</p></form>',
    footer:button('clear-profile','rotate-ccw','Сбросить','quiet')+'<span class="grow"></span>'+cancel()+
      '<button id="saveProfile" form="sensorForm" class="primary">'+icon('check',16)+'Применить</button>'});
  const models=$('#profileId'),w=$('#sensorW'),h=$('#sensorH'),kind=$('#sensorKind'),out=$('#sensorPreview'),form=$('#sensorForm');
  const sensors={...survey.config.sensors};
  const sample=()=>photo&&cameraId(photo.meta)===models.value?photo:groups.get(models.value)[0];
  const patch=()=>({...sensors,[models.value]:{width:w.valueAsNumber,height:h.valueAsNumber,
    monochrome:kind.value===''?null:kind.value==='mono'}});
  const preview=()=>{
    const p=sample(),candidate=geometryFor(p.meta,p.state.crop,{survey:{sensors:patch()}});
    const v=sensorFor(p.meta,survey.app.project),hint=p.meta.planeSize;
    const unknown=models.value==='unknown';
    $('#saveProfile').disabled=unknown;
    out.innerHTML='<strong>'+(v.source==='manual'?'Свой профиль':v.source?'Профиль камеры':'Нет профиля')+'</strong> · '+escape(p.name)+
      '<br>'+(candidate.horizontalFovDeg?'Угол обзора · '+fmt(candidate.horizontalFovDeg,'°')+' × '+fmt(candidate.verticalFovDeg,'°'):
      'Для расчёта нужны данные матрицы и объектива.')+
      (hint?'<small>Оценка по разрешению фокальной плоскости · '+fmt(hint.width)+' × '+fmt(hint.height)+' мм</small>':'')+
      (unknown?'<small>Нет модели камеры. Общая поправка для неизвестных камер недоступна.</small>':'');
  };
  const load=()=>{
    const v=sensorFor(sample().meta,survey.app.project);
    w.value=v.width??'';h.value=v.height??'';kind.value=v.monochrome==null?'':v.monochrome?'mono':'color';
    $('[data-action=clear-profile]',dlg).disabled=!sensors[models.value];
    preview();
  };
  const commit=values=>{survey.change({sensors:values},'Профиль камеры');closeDialog();notify('Профиль камеры обновлён.');};
  form.oninput=preview;models.onchange=load;
  form.onsubmit=e=>{e.preventDefault();if(form.reportValidity()&&models.value!=='unknown')commit(patch());};
  $('[data-action=clear-profile]',dlg).onclick=()=>{delete sensors[models.value];commit(sensors);};
  load();
}

export function photoDetails(survey,p){
  const m=p.meta,{original,corrected,seconds,gps,zone}=survey.position(p);
  const size=sizeOf(m,p.state.crop);
  const {sensor,geometry:geo,equivalentMm:equiv,horizontalFovDeg:h,verticalFovDeg:v}=geometryFor(m,p.state.crop,survey.app.project);
  const bearing=ref=>ref==='T'?' · истинный север':ref==='M'?' · магнитный север':'';
  const origin=k=>sourceNames[m.sources?.[k]]||null;
  const tagged=(value,key)=>value&&origin(key)?value+' · '+origin(key):value;
  const inGroup=survey.app.byId(p.association?.referencePhotoId);
  const source=gps?.source==='gpx-interpolated'?'≈ GPX · интерполяция'+(gps.gapSeconds!=null?' за '+fmt(gps.gapSeconds,' с'):' из EXIF'):
    gps?.source==='gpx-sample'?'≈ GPX · точка трека'+(gps.via==='exif'?' из EXIF':''):
    gps?.source==='exif'?(gps.processingMethod==='MANUAL'?'EXIF · ручная метка':origin('gps')||'EXIF'):null;
  return '<div class="shot-info">'+section('Файл',[
    ['Имя',p.name],['Оригинал',p.originalName||p.name],['ID',p.id],
    ['Сессия',p.sessionLabel||'Предыдущий импорт'],['Хранение',p.sourceHandle?'Связанная папка':'Копия в каталоге'],
    ['Исходный кадр',geo.originalWidth+' × '+geo.originalHeight+' · '+bytes(m.size)],
    ['После правок',size.w+' × '+size.h+' px'],['Ориентация EXIF',m.sourceOrientation??'Нет данных'],
    ['Связь',inGroup?inGroup.name+(p.association.status==='confirmed'?' · подтверждена':' · предложена'):null]
  ])+section('Камера и оптика',[
    ['Камера',tagged(cameraLabel(m),'model')],['Производитель',m.make],['Объектив',tagged(m.lens,'lens')],['Марка объектива',m.lensMake],
    ['Съёмка',cameraData(m).join(' · ')],['Экспокоррекция',fmt(m.exposureBias,' EV')],
    ['Эквивалент 35 мм',equiv?fmt(equiv,' мм')+' · '+(m.equivalent?origin('equivalent')||'EXIF':'расчёт'):null],
    ['Матрица',sensor.width?fmt(sensor.width)+' × '+fmt(sensor.height,' мм')+' · '+sourceNames[sensor.source]:'Размер неизвестен'],
    ['Тип',sensor.monochrome==null?null:sensor.monochrome?'Монохромная':'Цветная'],
    ['Цифровой зум',fmt(m.digitalZoom,'×')],['Угол Г × В',h?'≈ '+fmt(h,'°')+' × '+fmt(v,'°'):'Недостаточно данных'],
    ['Поворот',fmt(geo.rotationDeg+geo.straightenDeg,'°')],['Главная точка, px',geo.principalPointPx?.map(n=>fmt(n)).join(' × ')]
  ])+section('Время съёмки',[
    ['Оригинал',clockLabel(original)],['Поправка',original?deltaLabel(seconds):null],['Пояс вручную',zoneString(zone)],
    ['С учётом поправки',original?clockLabel(corrected):null]
  ])+section('Геопривязка',[
    ['Координаты',hasLocation(gps)?gps.latitude.toFixed(7)+', '+gps.longitude.toFixed(7):'Нет координат'],
    ['Источник',source],['Высота над морем',fmt(gps?.altitudeM,' м')],['Точность',fmt(gps?.accuracyM,' м')],
    ['Погрешности точек',gps?.endpointAccuracyM?.every(Number.isFinite)?gps.endpointAccuracyM.map(n=>fmt(n,' м')).join(' / '):null],
    ['Время GPS',gps?.gpsTime],['DOP',fmt(gps?.dop)],['HDOP',fmt(gps?.hdop)],['Скорость',fmt(gps?.speedMps,' м/с')],
    ['Курс движения',gps?.courseDeg==null?null:fmt(gps.courseDeg,'°')+bearing(gps.courseRef)],
    ['Азимут камеры',m.azimuth==null?'Нет данных':tagged(fmt(m.azimuth,'°')+bearing(m.azimuthRef),'azimuth')],
    ['Наклон',tagged(fmt(m.pitch,'°'),'pitch')],['Крен',tagged(fmt(m.roll,'°'),'roll')]
  ])+section('Проявка',[
    ['Формат',m.format+(m.bits?' · '+m.bits+' бит':'')],['Декодер',m.codec],['Сенсор',m.sensorW&&m.sensorW+' × '+m.sensorH],
    ['Сжатие RAW',m.rawLoader==='sony_arw6_load_raw()'?'Sony ARW 6':m.rawLoader==='sony_ljpeg_load_raw()'?'Sony Lossless JPEG':null],
    ['Уровни сенсора',m.white?m.black+' – '+m.white:null],['Баланс камеры',m.raw&&!m.previewOnly&&m.kelvin?'≈ '+m.kelvin+' K':null],
    ['Профиль ICC',m.iccMode==='chrm'?'PNG · первичные цвета cHRM':m.iccMode==='unreadable'?'Профиль не читается · принят sRGB':m.icc?(m.profile||'Встроенный')+
      (m.iccMode==='matrix'?' · матрица и TRC':m.iccMode==='browser'?' · браузер':' · Little CMS'):null],['Рабочее пространство','Линейное Rec.709 · D65 · RGBA32F']
  ])+'</div>';
}
export function photoInfo(survey,p){
  const dlg=modal({title:'Сведения о кадре',glyph:'info',size:'survey-dialog shot-dialog',body:photoDetails(survey,p),
    footer:button('read','refresh-cw','Перечитать EXIF','quiet','',15)+button('sensors','camera','Матрица','quiet','',15)+
      button('clocks','clock','Часы','quiet','',15)+'<span class="grow"></span>'+button('close-dialog','','Закрыть','secondary')});
  $('[data-action=read]',dlg).onclick=()=>{closeDialog();run(()=>survey.refresh([p]));};
  $('[data-action=sensors]',dlg).onclick=()=>sensorDialog(survey,p);
  $('[data-action=clocks]',dlg).onclick=()=>clocks(survey);
}
