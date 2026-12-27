// Keys shared with Camera Raw remain in the original units, including percentages.
export const colors = ['Red','Orange','Yellow','Green','Aqua','Blue','Purple','Magenta'];
export const colorNames = ['Красный','Оранжевый','Жёлтый','Зелёный','Бирюзовый','Синий','Фиолетовый','Пурпурный'];
export const colorStops = ['#f07972','#eba45d','#dbc75a','#87c880','#6ecacb','#699dea','#ab8be9','#de85c8'];
export const curveKeys = ['', 'Red','Green','Blue'].map(c=>'ToneCurvePV2012'+c);
export const ranges = {};
const names = {};
function slider(key,name,lo=-100,hi=100,initial=0,step=1,unit='') {
  names[key]=name;
  ranges[key]={key,name,lo,hi,initial,step,unit};
  return key;
}
const sliders = dict=>Object.keys(dict).map(key=>slider(key,dict[key]));
const wb = [
  slider('Temperature','Температура',2000,50000,6500,10,'K'),
  slider('Tint','Оттенок',-150,150)
];
const tone = [
  slider('Exposure2012','Экспозиция',-5,5,0,.01,'EV'),
  ...sliders({Contrast2012:'Контраст',Highlights2012:'Света',Shadows2012:'Тени',Whites2012:'Белые',Blacks2012:'Чёрные'})
];
const presence = sliders({Texture:'Текстура',Clarity2012:'Чёткость',Dehaze:'Удаление дымки',Vibrance:'Красочность',Saturation:'Насыщенность'});
const parametric = sliders({ParametricHighlights:'Света',ParametricLights:'Светлые тона',ParametricDarks:'Тёмные тона',ParametricShadows:'Тени'});
const splits = ['Shadow','Midtone','Highlight'].map((k,i)=>slider('Parametric'+k+'Split',['Нижняя граница','Середина','Верхняя граница'][i],1,99,25*(i+1)));
export const mixer = ['HueAdjustment','SaturationAdjustment','LuminanceAdjustment','GrayMixer'].map(prefix=>
  colors.map((color,i)=>slider(prefix+color,colorNames[i])));
export const grades = ['Shadow','Midtone','Highlight','Global'].map((k,i)=>{
  const split=i===0||i===2;
  const base=(split?'SplitToning':'ColorGrade')+k;
  return [
    slider(base+'Hue','Тон',0,360,0,1,'°'),
    slider(base+(split?'Saturation':'Sat'),'Насыщенность',0,100),
    slider('ColorGrade'+k+'Lum','Яркость')
  ];
});
const gradeMix=[slider('ColorGradeBlending','Смешивание',0,100,50), slider('SplitToningBalance','Баланс')];
const sharpen=[
  slider('Sharpness','Резкость',0,150), slider('SharpenRadius','Радиус',.5,3,1,.1),
  slider('SharpenDetail','Детализация',0,100,25), slider('SharpenEdgeMasking','Маскирование',0,100)
];
export const noise=[
  slider('LuminanceSmoothing','Сила шумоподавления',0,100,0,1,'%'),
  slider('DenoiseDetail','Сохранение деталей',0,100,45,1,'%'),
  slider('ColorNoiseReduction','Подавление цветового шума',0,100,0,1,'%')
];
const vignette=[
  slider('PostCropVignetteAmount','Виньетка'),
  slider('PostCropVignetteMidpoint','Средняя точка',0,100,50),
  slider('PostCropVignetteRoundness','Округлость'),
  slider('PostCropVignetteFeather','Растушёвка',0,100,50),
  slider('PostCropVignetteHighlightContrast','Защита светов',0,100)
];
const grain=[slider('GrainAmount','Зерно',0,100),slider('GrainSize','Размер',0,100,25),slider('GrainFrequency','Шероховатость',0,100,50)];
const lens=[slider('VignetteAmount','Виньетка объектива'),slider('VignetteMidpoint','Средняя точка объектива',0,100,50)];
const calibration=[slider('ShadowTint','Тени'),...['Red','Green','Blue'].flatMap(k=>[
  slider(k+'Hue','Тон'),slider(k+'Saturation','Насыщенность')
])];
export const sections={wb,tone,presence,parametric,splits,gradeMix,sharpen,noise,vignette,grain,lens,calibration};
export const identityCurve=()=>[[0,0],[255,255]];
export const defaultCrop=()=>({x:0,y:0,w:1,h:1,turn:0,angle:0,flipX:false,flipY:false,aspect:'free'});
export const defaultNeural=(raw=false)=>({engine:'gpu',model:raw?'airframes-d':'airframes-s',domain:'linear',output:'image',provider:'auto',tile:256,overlap:48,sigma:25});
export const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
export function defaults(meta={}) {
  const s=Object.fromEntries(Object.values(ranges).map(r=>[r.key,r.initial]));
  s.Temperature=meta.kelvin || 6500;
  for(const k of curveKeys) s[k]=identityCurve();
  return Object.assign(s,{ConvertToGrayscale:false,PostCropVignetteStyle:1,neutral:null,crop:defaultCrop(),neural:defaultNeural(meta.raw)});
}
// Fail closed when a new control is added. A custom curve, sharpening,
// denoising or any other non-default adjustment keeps the general renderer.
const allowed=new Set([...sections.tone,'crop','neural']);
export function lightOnly(s,meta){
  const base=defaults(meta);
  return Object.keys(s).every(k=>allowed.has(k)||s[k]===base[k]||
    (Array.isArray(base[k])&&JSON.stringify(base[k])===JSON.stringify(s[k])));
}

export function numberInRange(value,key) {
  const {lo,hi,step,initial}=ranges[key];
  return Number.isFinite(+value)?+clamp(Math.round(+value/step)*step,lo,hi).toFixed(3):initial;
}
export function setNumber(s,key,v) {
  const i=splits.indexOf(key);
  if(i!==-1) v=clamp(v,i?s[splits[i-1]]+1:1,i<2?s[splits[i+1]]-1:99);
  s[key]=numberInRange(v,key);
}
export function displayNumber(k,v,units=true) {
  const r=ranges[k];
  const digits=r.step===.01?2:r.step===.1?1:0;
  return (r.lo<0&&v>0?'+':'')+Number(v).toFixed(digits)+(units&&r.unit?(r.unit==='°'?'':' ')+r.unit:'');
}
function item(key,label,keys=[key]) {return {key,label:label||names[key],keys};}
const groupItems=keys=>keys.map(k=>item(k));
const sub=(key,label,keys,labels)=>({key,label,sub:keys.map((k,i)=>item(k,labels?.[i]))});
export const leaves=group=>group.items.flatMap(x=>x.sub||[x]);
export const copyGroups=[
  ['crop','Кадрирование и поворот',[item('area','Область кадра',['crop.x','crop.y','crop.w','crop.h','crop.aspect']),item('crop.angle','Горизонт'),item('crop.turn','Поворот на 90°'),item('crop.flipX','Отразить по горизонтали'),item('crop.flipY','Отразить по вертикали')]],
  ['wb','Баланс белого',[...groupItems(wb),item('neutral','Нейтральная точка')]],
  ['tone','Свет',groupItems(tone)],
  ['presence','Присутствие',groupItems(presence)],
  ['curve','Тоновая кривая',[...curveKeys.map((k,i)=>item(k,['RGB','Красный','Зелёный','Синий'][i])),...groupItems(parametric),...groupItems(splits)]],
  ['color','Цветокоррекция',[item('ConvertToGrayscale','Чёрно-белый режим'),...mixer.map((ks,i)=>sub('mixer'+i,['HSL · тон','HSL · насыщенность','HSL · яркость','Ч/Б микшер'][i],ks)),...grades.map((ks,i)=>sub('grade'+i,['Тени','Средние тона','Света','Общий тон'][i],ks)),...groupItems(gradeMix),sub('primary','Калибровка',calibration,['Оттенок теней',...['Красный','Зелёный','Синий'].flatMap(c=>[c+' · тон',c+' · насыщенность'])])]],
  ['detail','Детализация и шумоподавление',[...groupItems(sharpen),item('neural','AI Denoise · движок и модель'),...groupItems(noise)]],
  ['effects','Эффекты',[...groupItems(lens),...groupItems(vignette),item('PostCropVignetteStyle','Стиль виньетки'),...groupItems(grain)]]
].map(([id,label,items])=>({id,label,items}));
export const copyKeys=copyGroups.flatMap(g=>leaves(g).map(i=>i.key));
export function transferSettings(target,source,selected) {
  const s=structuredClone(target);
  for (const group of copyGroups) for(const entry of leaves(group)) {
    if (!selected.has(entry.key)) continue;
    for(const k of entry.keys) {
      const [part,field]=k.split('.');
      if (field) s[part][field]=structuredClone(source[part][field]);
      else s[k]=structuredClone(source[k]);
    }
  }
  const ks=sections.splits;
  s[ks[1]]=clamp(s[ks[1]],2,98);
  s[ks[0]]=clamp(s[ks[0]],1,s[ks[1]]-1);
  s[ks[2]]=clamp(s[ks[2]],s[ks[1]]+1,99);
  return s;
}
