import {$,$$,button,modal,bytes,escape} from './common.js';
import {performancePanel} from './performance.js';
import {restoreDialog} from './restore.js';
export function preferences(app) {
  const p=app.prefs;
  const row=(key,label)=>'<label class="checkline"><input type="checkbox" data-pref="'+key+'" '+(p[key]?'checked':'')+'>'+label+'</label>';
  const dialog=modal({title:'Настройки',glyph:'settings',body:
    '<div class="preferences"><h3>Полотно</h3>'+row('dots','Показывать сетку точек')+row('names','Подписи карточек')+row('cardTools','Панель отбора под фото')+row('wheelZoom','Масштабировать колесом без Ctrl')+
    '<label class="column speed">Скорость масштабирования<output>'+p.wheelSpeed+'%</output><input id="wheelSpeed" type="range" min="30" max="220" step="5" value="'+p.wheelSpeed+'"></label>'+
    '<hr><h3>Детальный режим</h3>'+row('filmstrip','Показывать ленту кадров')+
    '<hr>'+button('performance','cpu','Производительность','secondary','',16)+
    '<hr><h3>Локальное хранилище</h3><p>Оригиналы, проекты и история находятся в этом профиле браузера. При очистке данных сайта они удалятся.</p><output id="usage"></output>'+
    button('restore-parts','file-archive','Собрать файлы из частей','secondary','',16)+'</div>',
    footer:button('close-dialog','check','Готово','primary')});
  $('[data-action="restore-parts"]',dialog).onclick=restoreDialog;
  $('[data-action="performance"]',dialog).onclick=()=>performancePanel(app);
  for(const input of $$('[data-pref]',dialog)) input.onchange=()=>{
    p[input.dataset.pref]=input.checked;app.persistPrefs();
    if(app.project) {
      app.board.tools();
      for(const photo of app.photos) app.board.update(photo);
      if(app.page==='detail')app.detail.setup(false);
    }
  };
  $('#wheelSpeed').oninput=e=>{p.wheelSpeed=+e.target.value;$('.speed output').textContent=p.wheelSpeed+'%';app.persistPrefs();};
  const usage=$('#usage',dialog);
  navigator.storage.estimate().then(info=>{
    if(usage.isConnected)usage.textContent='Занято '+bytes(info.usage)+' · лимит около '+(info.quota/1024**3).toLocaleString('ru-RU',{maximumFractionDigits:1})+' ГБ';
  }).catch(()=>{usage.hidden=true;});
}
export function help() {
  const rows=[
    ['Ctrl / ⌘ + F','Найти проект или пресет на главной'],['Ctrl / ⌘ + O','Импортировать фотографии'],['Ctrl / ⌘ + A','Выбрать все видимые кадры'],
    ['Ctrl + колесо','Изменить масштаб под курсором'],['Средняя кнопка','Переместить полотно'],
    ['Shift / Ctrl + клик','Изменить выделение'],['F','Вписать выделение или полотно'],['+ / −','Приблизить или отдалить'],
    ['Пробел','Открыть кадр или вернуться на полотно'],['Пробел + движение','Переместить полотно'],
    ['Esc','Отменить кадрирование или выйти из детального режима'],['Enter','Применить кадрирование'],['← / →','Соседний кадр'],
    ['1 … 5 / 0','Поставить или снять рейтинг'],['P / X / U','Отобрать, отклонить или убрать флаг'],
    ['\\','Удерживать для просмотра исходника'],['C','Кадрирование'],['Ctrl / ⌘ + C','Копировать настройки'],
    ['Ctrl / ⌘ + V','Применить настройки'],['Ctrl / ⌘ + Z','Отменить действие'],['Ctrl / ⌘ + Shift + Z','Повторить действие'],
    ['Ctrl / ⌘ + E','Полный экспорт'],['Ctrl / ⌘ + Shift + E','Быстрый экспорт для веба'],['Shift + движение','Точная настройка ползунка'],
    ['Двойной клик','Сбросить ползунок или удалить точку кривой']
  ];
  modal({title:'Как работать в AirFrames',glyph:'circle-question-mark',size:'help-modal',body:
    '<p class="modal-copy">Двойной клик по снимку открывает детальную проявку. Звёзды, флаги и коллекции под фото относятся к одному кадру. Кнопка рядом с масштабом скрывает панель отбора.</p><dl class="shortcuts">'+
    rows.map(([key,title])=>'<dt>'+escape(title)+'</dt><dd><kbd>'+escape(key)+'</kbd></dd>').join('')+'</dl>',
    footer:button('close-dialog','','Закрыть','secondary')});
}
