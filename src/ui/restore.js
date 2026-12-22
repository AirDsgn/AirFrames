import {$,button,bytes,disposableURLs,explain,icon,modal,plural} from './common.js';
import {partSets,restoreFile} from '../core/restore.js';

export function restoreDialog(){
  const urls=disposableURLs(),abort=new AbortController(),{signal}=abort;
  const direct=typeof window.showDirectoryPicker==='function';
  const dialog=modal({title:'Собрать файлы из частей',glyph:'file-archive',size:'survey-dialog restore-dialog',
    body:'<div class="survey-stack"><p class="modal-copy">Распакуйте все ZIP одной серии в общую папку. AirFrames найдёт файлы .afparts.json и проверит размер и контрольную сумму каждого результата.</p>'+
      '<input type="file" hidden webkitdirectory multiple id="partFiles">'+
      (direct?'<label class="check-line"><input id="joinDisk" type="checkbox" checked>Сохранить рядом с фрагментами</label>':'')+
      '<section class="survey-note"><div id="joinStatus" role="status"></div>'+
      '<progress hidden max="1" aria-label="Сборка файлов"></progress><small id="joinHelp"></small></section>'+
      '<div class="volume-links" id="joinItems" hidden></div></div>',
    footer:button('close-dialog','','Закрыть','secondary')+
      button('pick-parts','folder-open','Выбрать папку','primary','id="joinPick"',16)+
      button('join-parts','check','Собрать','primary','id="joinStart" hidden',16),
    onclose:()=>{abort.abort();urls.clear();}});
  const input=$('#partFiles'),disk=$('#joinDisk'),pick=$('#joinPick'),start=$('#joinStart');
  const back=$('.modal-footer [data-action="close-dialog"]',dialog);
  const list=$('#joinItems'),status=$('#joinStatus'),hint=$('#joinHelp'),progress=$('progress',dialog);
  let sets=[];
  function label(text){
    $('span',back).textContent=text;
    back.setAttribute('aria-label',text);
  }
  function working(busy){
    if(signal.aborted)return;
    if(disk)disk.disabled=busy;
    pick.disabled=busy;
    start.disabled=busy;
    progress.hidden=!busy;
    if(busy)progress.removeAttribute('value');
    label(busy?'Остановить':'Закрыть');
  }
  function clear(){
    urls.clear();
    sets=[];
    input.value='';
    list.hidden=true;
    list.replaceChildren();
    start.hidden=true;
    pick.className='primary';
    status.textContent=disk?.checked?'Сборка в выбранной папке':'Сборка для скачивания';
    hint.textContent=disk?.checked?'Новые файлы появятся после подтверждения. Существующие файлы и фрагменты останутся на месте.':
      'Папка останется без изменений. Скачайте готовые файлы по ссылкам и положите рядом с фрагментами.';
  }
  function problem(error){
    if(signal.aborted||error.name==='AbortError')return;
    status.textContent='Не удалось прочитать набор';
    hint.textContent=explain(error);
  }
  async function scan(source){
    working(true);
    status.textContent='Поиск фрагментов…';
    hint.textContent='';
    try{
      sets=await partSets(source,signal,n=>{hint.textContent='Проверено файлов и папок · '+n;});
      if(!sets.length){
        status.textContent='Фрагменты не найдены';
        hint.textContent='Если в распакованной серии нет файлов .afparts.json, дополнительная сборка не нужна.';
        return;
      }
      status.textContent='К сборке · '+plural(sets.length,'файл','файла','файлов');
      hint.textContent=sets.slice(0,3).map(s=>s.path).join(' · ')+(sets.length>3?' …':'');
      pick.className='secondary';
      start.hidden=false;
      start.disabled=false;
      start.focus({preventScroll:true});
    }catch(e){problem(e);}
    finally{working(false);}
  }
  clear();
  if(disk)disk.onchange=clear;
  input.onchange=()=>{if(input.files?.length)scan(input.files);};
  pick.onclick=async()=>{
    clear();
    if(!disk?.checked){input.click();return;}
    let dir;
    pick.disabled=disk.disabled=true;
    try{
      dir=await window.showDirectoryPicker({id:'AirFramesFragments',mode:'readwrite'});
    }catch(e){
      if(e.name==='AbortError'||signal.aborted)return;
      disk.checked=false;
      clear();
      status.textContent='Запись в папку недоступна';
      hint.textContent='Нажмите «Выбрать папку» ещё раз для сборки со скачиванием. Оригиналы останутся на месте.';
      return;
    }finally{pick.disabled=disk.disabled=false;}
    if(!signal.aborted)await scan(dir);
  };
  start.onclick=async()=>{
    if(!sets.length)return;
    working(true);
    progress.value=0;
    start.hidden=true;
    pick.className='primary';
    let written=0,downloads=0,existing=0,errors=0;
    for(const [i,set] of sets.entries()){
      if(signal.aborted)return;
      status.textContent='Сборка · '+(i+1)+' из '+sets.length;
      hint.textContent=set.path;
      try{
        const result=await restoreFile(set,signal,f=>{progress.value=(i+f)/sets.length;});
        if(signal.aborted)return;
        if(result.blob){
          const a=document.createElement('a');
          a.download=set.name;
          a.href=urls.add(result.blob);
          a.innerHTML=icon('download',16);
          a.append(set.path+' · '+bytes(result.blob.size));
          list.append(a);list.hidden=false;
          downloads++;
        }else if(result.existing)existing++;
        else written++;
      }catch(e){
        if(signal.aborted)return;
        const message=document.createElement('p');
        message.className='form-error';
        message.textContent=set.path+' · '+explain(e);
        list.append(message);list.hidden=false;
        errors++;
      }
      progress.value=(i+1)/sets.length;
    }
    status.textContent=[written&&'Сохранено · '+written,downloads&&'К скачиванию · '+downloads,
      existing&&'Уже собраны · '+existing,errors&&'Ошибок · '+errors].filter(Boolean).join('   /   ');
    hint.textContent=downloads?'Скачайте каждый файл до закрытия окна. Переместите его в указанную папку серии.':
      errors?'Проверьте файлы ниже. После исправления выберите папку ещё раз.':'Проверка завершена. Все фрагменты сохранены.';
    working(false);
  };
}
