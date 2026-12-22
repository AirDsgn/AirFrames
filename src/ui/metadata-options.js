import {$,icon} from './common.js';
import {policyFor} from '../metadata/exif.js';

export const check=(id,label,checked)=>'<label class="check-line"><input id="'+id+'" type="checkbox" '+(checked?'checked':'')+'>'+label+'</label>';
export function metadataOptions(app,mode){
  const stored=app.project.survey?.output?.[mode];
  const settings={...app.prefs[mode+'Metadata'],...stored};
  const value=policyFor(settings),publicMode=settings.public??(mode==='web');
  const choice=(id,label)=>'<option value="'+id+'" '+(value.time===id?'selected':'')+'>'+label+'</option>';
  return '<details id="metaOptions" class="meta-options"><summary>'+icon('badge-info',16)+'Метаданные<span id="metaSummary"></span></summary>'+
    '<div class="meta-lines">'+check('keepExif','Сохранять EXIF',value.exif)+check('keepCamera','Камера, объектив и параметры съёмки',value.camera)+
    '<label class="field">Время съёмки<select id="keepTime">'+choice('original','Исходное время')+choice('corrected','Скорректированное время')+choice('none','Удалить время')+'</select></label>'+
    check('keepGps','Сохранять GPS-координаты',value.gps)+check('forPublic','Убрать геолокацию для публикации',publicMode)+
    check('withJson','Добавить отдельный metadata.json',value.json)+
    '<small class="muted">Серийные номера и встроенные миниатюры исключены. JSON учитывает выбранные поля. Если время включено, в JSON будут обе даты.</small></div></details>';
}
export function bindMetadata(host,onchange){
  const get=id=>$('#'+id,host);
  const value=()=>({exif:get('keepExif').checked,camera:get('keepCamera').checked,
    time:get('keepTime').value,gps:get('keepGps').checked,public:get('forPublic').checked,json:get('withJson').checked});
  const sync=e=>{
    if(e?.target===get('keepGps')&&e.target.checked)get('forPublic').checked=false;
    if(e?.target===get('forPublic')&&e.target.checked)get('keepGps').checked=false;
    const p=policyFor(value()),off=!p.exif&&!p.json;
    for(const id of ['keepCamera','keepTime','keepGps','forPublic'])get(id).disabled=off;
    get('metaSummary').textContent=off?'Без EXIF':[p.exif?'EXIF':'',p.json?'JSON':'',p.gps?'с GPS':'без GPS'].filter(Boolean).join(' · ');
    get('metaSummary').classList.toggle('with-gps',!off&&p.gps);
    onchange?.(p);
  };
  get('metaOptions').onchange=sync;sync();
  return value;
}
export function rememberMetadata(app,mode,settings){
  // A grant for one project should never silently publish another project's route.
  const {gps,public:publicMode,...general}=settings;
  app.prefs[mode+'Metadata']=general;
  const output={...app.survey.config.output,[mode]:{gps,public:publicMode}};
  app.survey.change({output});
}
