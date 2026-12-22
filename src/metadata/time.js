// A camera clock is a wall time. Never let the viewer's time zone change a shot.
// Integer ms drive GPX, the remaining digits still break ties in burst order.
const pad=n=>String(n).padStart(2,'0');
export function zoneMinutes(input){
  if(input==='Z')return 0;
  const m=/^([+-])(\d{2}):?(\d{2})$/.exec(String(input??'').trim());
  if(!m||+m[2]>14||+m[3]>59||(+m[2]===14&&+m[3]))return null;
  return (m[1]==='-'?-1:1)*(+m[2]*60 + +m[3]);
}
export function zoneString(minutes){
  if(!Number.isInteger(minutes)||Math.abs(minutes)>840)return null;
  const n=Math.abs(minutes);
  return (minutes<0?'-':'+')+pad(Math.floor(n/60))+':'+pad(n%60);
}
export function readClock(date,sub,zone){
  const m=/^(\d{4})[:-](\d{2})[:-](\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?\s*(Z|[+-]\d\d:?\d\d)?$/.exec(String(date??'').trim());
  if(!m||+m[1]<1000||+m[6]>59)return null;
  const iso=m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':'+m[5]+':'+m[6];
  const t=Date.parse(iso+'Z');
  if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,19)!==iso)return null;
  let fraction=String(sub??m[7]??'').trim();
  if(!/^\d{1,9}$/.test(fraction))fraction='';
  return {wall:iso,fraction,offset:zoneMinutes(zone??m[8])};
}
export function stamp(clock){
  if(!clock)return null;
  return clock.wall+(clock.fraction?'.'+clock.fraction:'')+(zoneString(clock.offset)??'');
}
export function instant(clock){
  if(!clock||clock.offset==null)return null;
  return Date.parse(clock.wall+'Z')+Number(clock.fraction.padEnd(3,'0').slice(0,3))-clock.offset*60000;
}
export function adjustClock(original,rule={}){
  if(!original)return null;
  const delta=Number.isFinite(rule.seconds)?Math.round(rule.seconds*1000):0;
  const offset=Number.isInteger(rule.zone)?rule.zone:original.offset;
  if(!delta)return {...original,offset};
  const t=Date.parse(original.wall+'Z')+Number(original.fraction.padEnd(3,'0').slice(0,3))+delta;
  const iso=new Date(t).toISOString();
  const digits=delta%1000?Math.max(3,original.fraction.length):original.fraction.length;
  return {wall:iso.slice(0,19),fraction:(iso.slice(20,23)+original.fraction.slice(3)).slice(0,digits),offset};
}
export function differenceSeconds(reference,other){
  if(!reference||!other)throw Error('Для пары нужны две даты съёмки.');
  if((reference.offset==null)!==(other.offset==null))throw Error('Укажите часовой пояс для снимка без смещения UTC.');
  const value=c=>instant({...c,offset:c.offset??0});
  return (value(reference)-value(other))/1000;
}
export const clockLabel=c=>c?stamp(c).replace('T',' ')+(c.offset==null?' · без UTC':''):'Время не записано';
export const deltaLabel=n=>(n>0?'+':'')+n.toLocaleString('ru',{maximumFractionDigits:3})+' с';
export function cameraLabel(meta={}){
  const make=meta?.make?.trim()||'',model=meta?.model?.trim()||'';
  return model&&make&&(model.toLowerCase().startsWith(make.split(/\s+/)[0].toLowerCase())||
    /^RICOH(?:\s+IMAGING)?\b/i.test(make)&&/^PENTAX\b/i.test(model))?model:
    [make,model].filter(Boolean).join(' ')||'Камера неизвестна';
}
export function cameraId(meta){
  const s=cameraLabel(meta);
  return s==='Камера неизвестна'?'unknown':s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'')||'unknown';
}
export const sessionOf=p=>p.sessionId||'legacy';
export const ruleKey=(id,session='')=>session?id+'/'+session:id;
export function ruleFor(p,project){
  const id=cameraId(p.meta),rules=project?.survey?.clocks||{};
  const specific=ruleKey(id,sessionOf(p));
  return Object.hasOwn(rules,specific)?rules[specific]:Object.hasOwn(rules,id)?rules[id]:{};
}
export function capture(p,project){
  const rule=ruleFor(p,project);
  const original=p.meta?.clock??null,corrected=adjustClock(original,rule);
  return {original,corrected,utcMs:instant(corrected),seconds:rule.seconds??0,zone:rule.zone??null};
}

export const sorts={import:'Порядок импорта',name:'Имя файла',time:'Время съёмки',camera:'Камера',lens:'Объектив',focal:'Фокусное расстояние'};
const collator=new Intl.Collator('ru',{numeric:true,sensitivity:'base'});
const compare=(a,b)=>a==null?(b==null?0:1):b==null?-1:typeof a==='number'?a-b:collator.compare(a,b);
// Undated photographs and those with floating local times form separate groups.
// Comparing local times to UTC instants would imply an unknown time zone.
export function sortPhotos(photos,project,mode=project?.survey?.sort){
  if(!Object.hasOwn(sorts,mode)||mode==='import')return photos;
  const keys=photos.map(p=>{
    const {meta:m}=p;
    let key;
    if(mode==='time'){
      const {corrected:c,utcMs}=capture(p,project);
      key=!c?[2]:[utcMs==null?1:0,utcMs??instant({...c,offset:0}),Number(c.fraction.padEnd(9,'0').slice(3))];
    }else key=[mode==='name'?p.name:mode==='focal'?m?.focal:mode==='camera'?(m?.model||m?.make?cameraLabel(m):null):m?.lens];
    return {p,key};
  });
  keys.sort((a,b)=>{
    for(let i=0;i<a.key.length;i++){const order=compare(a.key[i],b.key[i]);if(order)return order;}
    return a.p.order-b.p.order;
  });
  return keys.map(item=>item.p);
}
