import {$,button,closeDialog,disposableURLs,duration,escape,icon,modal,notify,plural,run} from './common.js';
import {check} from './metadata-options.js';
import {option} from './shot.js';
import {snapshot} from '../metadata/records.js';
import {writePackage,needsExportRead} from '../core/package.js';
import {titleStem} from '../core/names.js';
import {hasLocation} from '../metadata/gpx.js';

function scopePhotos(app,key){
  if(key==='selection')return app.selected;
  return app.survey.ordered().filter(p=>!p.pending&&(key==='all'||p.collections?.includes(key)));
}
const chooseFolder=()=>window.showDirectoryPicker({id:'AirFramesReconstruction',mode:'readwrite'});
export function reconstructionDialog(owner){
  const {app}=owner;
  if(owner.busy||owner.choosing)return notify('Дождитесь завершения текущего экспорта.');
  if(!app.project||!app.photos.some(p=>!p.pending))return notify('Добавьте фотографии для экспорта.');
  app.commit();
  const all=app.survey.ready(),selected=app.selected.length;
  const groups=app.project.collections||[],stored=app.prefs.reconstruction||{};
  const prefs={neutral:true,original:true,separate:true,quality:95,mode:'full',longEdge:4096,
    destination:'zip',splitMiB:28,time:'corrected',...stored};
  const disk=!!window.showDirectoryPicker,tracks=app.survey.tracks.length;
  const chosen=selected?'selection':'all';
  const dlg=modal({title:app.catalogOnly?'Экспорт метаданных':'Для 3D-реконструкции',glyph:'box',size:'survey-dialog reconstruction',
    body:'<form id="packageForm" class="survey-stack">'+
      '<div class="survey-grid"><label class="field">Фотографии<select id="scope3D">'+
      option('all','Весь проект · '+all.length,chosen)+(selected?option('selection','Выделенные · '+selected,chosen):'')+
      groups.map(c=>option(c.id,'Коллекция · '+c.name)).join('')+'</select></label>'+
      '<label class="field">Название пакета<input required type="text" maxlength="100" id="title3D" value="'+escape(app.project.name)+'"></label></div>'+
      '<div class="survey-block">'+check('onlyJson','Только JSON, без проявки фотографий',false)+
      '<div class="survey-grid"><label class="field">Вариант съёмки<select id="look3D">'+option('neutral','Нейтральная проявка',prefs.neutral?'neutral':'')+
      option('edited','Текущая обработка',prefs.neutral?'':'edited')+'</select></label>'+
      '<label class="field">Время в EXIF<select id="time3D">'+option('corrected','Скорректированное',prefs.time)+option('original','Исходное',prefs.time)+'</select></label></div>'+
      '<small class="muted" id="lookHint"></small>'+
      '<div class="survey-grid sizes3d"><label class="field">Размер<select id="size3D">'+option('full','Полное разрешение',prefs.mode)+
      option('limit','Длинная сторона',prefs.mode)+'</select></label>'+
      '<label class="field" id="longField">Предел, px<input id="long3D" type="number" min="64" max="100000" value="'+prefs.longEdge+'" required></label>'+
      '<label class="field" id="qualityField">JPEG, %<input id="quality3D" type="number" min="1" max="100" value="'+prefs.quality+'" required></label></div>'+
      '<div class="survey-grid">'+check('names3D','Исходные имена',prefs.original)+check('folders3D','Папки по камерам',prefs.separate)+'</div></div>'+
      '<div class="survey-block location-options">'+check('gps3D','Включить GPS в пакет',false)+
      (tracks?check('track3D','Добавить весь маршрут в track.gpx',false):'')+
      '<small id="gpsHint"></small></div>'+
      '<div class="survey-grid"><label class="field">Назначение<select id="destination3D">'+
      (disk?option('folder','Папка проекта',prefs.destination):'')+option('zip','ZIP',prefs.destination)+option('parts','ZIP по частям',prefs.destination)+'</select></label>'+
      '<label class="field" id="splitField">До, МиБ<input type="number" id="split3D" min="1" max="4095" value="'+prefs.splitMiB+'" required></label>'+
      (disk?check('disk3D','Писать ZIP сразу на диск',!!prefs.stream):'')+'</div>'+
      '<small id="splitHint" hidden>Каждая часть открывается отдельно. Если один файл больше лимита, распакуйте все ZIP в общую папку и откройте «Настройки → Собрать файлы из частей».</small>'+
      '<div class="survey-note" id="packageHint" aria-live="polite"></div></form>',
    footer:button('close-dialog','','Отмена','secondary')+'<button type="submit" form="packageForm" id="begin3D" class="primary">'+icon('download',16)+'<span></span></button>'});
  const form=$('#packageForm'),dest=$('#destination3D'),only=$('#onlyJson'),gps=$('#gps3D'),track=$('#track3D'),stream=$('#disk3D');
  if(app.catalogOnly){only.checked=true;only.disabled=true;}
  let photos=[],stats;
  function update(e){
    const jsonOnly=only.checked,limit=$('#size3D').value==='limit',folder=dest.value==='folder',split=dest.value==='parts';
    if(!stats||e?.target.id==='scope3D'){
      photos=scopePhotos(app,$('#scope3D').value);
      stats={gps:0,estimated:0,unread:0};
      for(const p of photos){
        if(needsExportRead(p))stats.unread++;
        const {gps}=app.survey.position(p);
        if(hasLocation(gps)){stats.gps++;if(gps.estimated)stats.estimated++;}
      }
    }
    $('#time3D').disabled=jsonOnly;
    $('#lookHint').textContent=($('#look3D').value==='neutral'?'Без художественных правок и кадрирования. Ориентация камеры учитывается.':
      'Будут учтены текущие правки, кадрирование и поворот.')+(jsonOnly?' В JSON указываются ожидаемые размеры и пути.':'');
    $('#longField').hidden=$('#long3D').disabled=!limit;
    $('#qualityField').hidden=$('#quality3D').disabled=jsonOnly;
    $('.sizes3d').classList.toggle('three',limit&&!jsonOnly);
    if(track){
      track.disabled=!gps.checked||jsonOnly;
      if(track.disabled)track.checked=false;
    }
    $('#gpsHint').textContent=gps.checked?'С координатами '+stats.gps+' · оценка по треку '+stats.estimated+
      (track?.checked?' · маршрут включает все точки проекта.':'.'):'Геолокация и направление камеры исключены из всех файлов.';
    $('#splitField').hidden=$('#split3D').disabled=!split;
    $('#splitHint').hidden=!split;
    if(stream){
      stream.parentElement.hidden=folder;
      if(split&&e?.target===dest)stream.checked=true;
    }
    const write=folder||stream?.checked;
    $('#begin3D span').textContent=write?'Выбрать папку':split?'Собрать архивы':'Скачать ZIP';
    $('#begin3D').disabled=!photos.length;
    $('#packageHint').innerHTML=photos.length?'<strong>'+plural(photos.length)+'</strong> · '+(jsonOnly?'':'photos/ · ')+
      'metadata.json · cameras.json · groups.json'+(track?.checked?' · track.gpx':'')+
      (stats.unread?'<small>EXIF ещё не прочитан · '+stats.unread+'. '+(jsonOnly?
        'JSON использует только данные каталога. Для обновления выберите «Перечитать EXIF» в меню проекта.':
        'Перед проявкой прочитаем данные из оригиналов.')+'</small>':'')+
      (!write&&photos.length>200?'<small>Для большой серии рекомендуется прямая запись в папку на диске.</small>':''):'В этой коллекции пока нет фотографий.';
  }
  form.onchange=update;
  form.onsubmit=async e=>{
    e.preventDefault();
    if(owner.choosing||owner.busy||!form.reportValidity()||!photos.length)return;
    let handle=null;
    if(dest.value==='folder'||stream?.checked){
      // Keep the current scope, title and privacy choices if the OS picker
      // is cancelled or blocked. Never download a large ZIP without consent.
      owner.choosing=true;
      try{handle=await chooseFolder();}
      catch(error){
        if(!form.isConnected||error.name==='AbortError')return;
        if(dest.value==='folder')dest.value='zip';
        if(stream)stream.checked=false;
        update();
        const note=$('#packageHint');
        const warning=document.createElement('small');
        warning.setAttribute('role','alert');
        warning.textContent='Браузер не разрешил запись в папку. Проверьте параметры и скачайте ZIP или выберите другую папку.';
        note.prepend(warning);
        note.scrollIntoView({block:'nearest'});
        return;
      }finally{owner.choosing=false;}
      if(!form.isConnected)return;
    }
    const values={destination:dest.value,neutral:$('#look3D').value==='neutral',mode:$('#size3D').value,
      original:$('#names3D').checked,separate:$('#folders3D').checked,time:$('#time3D').value,
      quality:$('#quality3D').disabled?prefs.quality:+$('#quality3D').value,
      longEdge:$('#long3D').disabled?prefs.longEdge:+$('#long3D').value,
      splitMiB:dest.value==='parts'?+$('#split3D').value:prefs.splitMiB,stream:!!stream?.checked};
    app.prefs.reconstruction=values;app.persistPrefs();
    const settings={...values,reconstruction:true,title:titleStem($('#title3D').value),jsonOnly:only.checked,
      splitMiB:dest.value==='parts'?values.splitMiB:0,quality:values.quality/100,format:'jpeg',track:!!track?.checked,
      metadata:{exif:true,camera:true,time:values.time,gps:gps.checked,json:true}};
    closeDialog();
    run(()=>owner.start(photos,settings,!!handle,handle));
  };
  update();
}
function links(downloads){
  const urls=disposableURLs();
  modal({title:'Архивы готовы',glyph:'file-archive',size:'survey-dialog',body:
    '<p class="modal-copy">Скачайте все части и распакуйте в одну папку.</p><div class="volume-links">'+downloads.map(({name,blob})=>
      '<a href="'+urls.add(blob)+'" download="'+escape(name)+'">'+icon('download',16)+escape(name)+'</a>').join('')+'</div>',
    footer:button('close-dialog','','Готово','secondary'),onclose:()=>urls.clear()});
}

export async function exportReconstruction(owner,photos,settings,useFolder,handle,download){
  const {app}=owner;
  if(!photos.length)throw Error('Выберите фотографии для экспорта.');
  owner.choosing=true;
  try{
    if(useFolder&&!handle)handle=await chooseFolder();
  }catch(err){
    if(err.name==='AbortError')return;
    if(settings.destination==='folder')throw Error('Разрешите доступ к папке или выберите ZIP без прямой записи.');
    notify('Запись на диск недоступна. Будет собран ZIP для скачивания.');
  }finally{owner.choosing=false;}
  owner.busy=true;owner.cancelled=false;owner.completed=0;owner.total=photos.length;
  owner.controller=new AbortController();
  const start=performance.now();
  const progress=(fraction,note)=>{
    owner.job={title:'Пакет для 3D',done:owner.completed,total:owner.total,progress:fraction,note};
    app.showJobs();
  };
  try{
    app.headerState();progress(0,'Подготовка пакета');
    const context=snapshot(app);
    const {downloads,...result}=await writePackage(owner,photos,context,settings,handle,progress);
    owner.controller.signal.throwIfAborted();
    const time=(performance.now()-start)/1000;
    owner.last={...result,settings,time,fps:photos.length/Math.max(.001,time)};
    if(downloads.length===1)download(downloads[0].name,downloads[0].blob);
    else if(downloads.length)links(downloads);
    const note=result.fragments?' · файлов по частям '+result.fragments+'. Откройте «Настройки → Собрать файлы из частей».':'';
    notify('Пакет готов · '+plural(photos.length)+' · '+duration(time)+note,'success',7000);
    return owner.last;
  }catch(e){
    if(!owner.cancelled)throw e;
    notify('Экспорт остановлен.'+(handle?' Уже записанные файлы остались в выбранной папке.':''));
  }finally{
    owner.busy=false;owner.controller=null;owner.job=null;
    app.showJobs();app.headerState();app.runThumbnails();
  }
}
