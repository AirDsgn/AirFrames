import {ranges,curveKeys,clamp,numberInRange} from '../core/settings.js';
const crs='http://ns.adobe.com/camera-raw-settings/1.0/';
const rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const bool=(v)=>/^(true|1)$/i.test(v);
function readCurve(data) {
  if (!Array.isArray(data) || data.length < 2 || data.length>256) throw new Error('Ожидается от 2 до 256 точек кривой');
  const pts=data.map(p=>p.trim().split(/\s*,\s*|\s+/).map(Number));
  if (!pts.every(([x,y,...rest],i)=>!rest.length&&x>=0&&x<=255&&y>=0&&y<=255&&(!i||pts[i-1][0]<x)))
    throw new Error('Проверьте порядок и диапазон точек кривой');
  return pts;
}
export function parseXMP(xml,filename='Стиль.xmp') {
  if(xml.length>8000000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Недопустимое описание XML');
  const doc=new DOMParser().parseFromString(xml,'application/xml');
  if(doc.querySelector('parsererror')) throw new Error('Не удалось прочитать XML');
  const tags=Object.create(null);
  for (const desc of doc.getElementsByTagNameNS(rdf,'Description')) {
    if(desc.parentElement?.localName!=='RDF') continue;
    for(const attr of desc.attributes) if(attr.namespaceURI===crs) tags[attr.localName]=attr.value;
    for(const child of desc.children) {
      if(child.namespaceURI!==crs) continue;
      const items=[...child.getElementsByTagNameNS(rdf,'li')];
      const first=items.find(el=>el.getAttribute('xml:lang')==='x-default')||items[0]||child;
      tags[child.localName]=curveKeys.includes(child.localName)?items.map(li=>li.textContent):first.textContent.trim();
    }
  }
  const values={};
  for (let [k,v] of Object.entries(tags)) {
    if(Object.hasOwn(ranges,k)) {
      if(!Number.isFinite(Number(v))) throw new Error('Некорректное значение '+k);
      values[k]=numberInRange(v,k);
    } else if (curveKeys.includes(k)) values[k]=readCurve(v);
    else if(k==='ConvertToGrayscale') values[k]=bool(v);
    else if(k==='PostCropVignetteStyle') values[k]=clamp(Math.round(+v||0),1,3);
  }
  if (!Object.keys(values).length) throw new Error('В файле нет поддерживаемых настроек Camera Raw');
  const name=(tags.Name||filename.replace(/\.xmp$/i,'')).replace(/^123PRESETS\s+/i,'').slice(0,120);
  return {name,id:tags.UUID||crypto.randomUUID(),tags,values};
}
export function applyXMP(current,preset,meta={}) {
  const {tags,values}=preset;
  const s=structuredClone(current);
  if(tags.WhiteBalance==='As Shot') {s.Temperature=meta.kelvin||6500;s.Tint=0;s.neutral=null;}
  Object.assign(s,structuredClone(values));
  if (tags.Temperature||tags.Tint) s.neutral=null;
  if(+tags.IncrementalTemperature) s.Temperature=numberInRange(s.Temperature+Number(tags.IncrementalTemperature)*50,'Temperature');
  if(+tags.IncrementalTint) s.Tint=numberInRange(s.Tint+Number(tags.IncrementalTint),'Tint');
  if (tags.LuminanceSmoothing!==undefined) s.neural.engine='gpu';
  if (bool(tags.HasCrop) && ['CropLeft','CropRight','CropTop','CropBottom'].every(k=>Number.isFinite(+tags[k]))) {
    const x=clamp(+tags.CropLeft,0,.99),y=clamp(+tags.CropTop,0,.99);
    s.crop={...s.crop,aspect:'free',x,y,w:clamp(tags.CropRight-x,.01,1-x),h:clamp(tags.CropBottom-y,.01,1-y),angle:clamp(+tags.CropAngle||0,-45,45)};
  }
  return s;
}
export async function builtinPresets() {
  return Promise.all(Array.from({length:10},async(_,index)=>{
    const file='Mono Magic V'+(index+1)+'.xmp';
    const response=await fetch(new URL('./presets/'+file,import.meta.url));
    if(!response.ok) throw new Error('Не найден '+file);
    return {...parseXMP(await response.text(),file),builtin:true};
  }));
}
