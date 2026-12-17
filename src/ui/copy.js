import {$,$$,escape,button,icon,plural,modal,closeDialog,notify} from './common.js';
import {copyGroups,copyKeys,transferSettings} from '../core/settings.js';

export function settingsDialog(app,paste=false) {
  const saved=app.prefs.clipboard;
  if(paste&&!saved) return notify('Сначала скопируйте настройки кадра');
  const source=paste?saved:app.active;
  if(!source) return notify('Выберите исходный кадр');
  const targets=app.selected;
  if(paste&&!targets.length) return notify('Выберите кадры для применения');
  const chosen=new Set(paste?saved.keys:app.prefs.copyKeys||copyKeys.filter(k=>!copyGroups[0].items.some(i=>i.key===k)));
  const checkbox=i=>'<label><input type="checkbox" data-key="'+i.key+'" '+(chosen.has(i.key)?'checked':'')+'>'+escape(i.label)+'</label>';
  const entry=i=>!i.sub?checkbox(i):
    '<section class="copy-sub"><div class="row"><label><input type="checkbox" data-subset="'+i.key+'">'+escape(i.label)+'</label>'+
    '<button class="copy-fold" type="button" aria-label="Показать параметры · '+escape(i.label)+'" aria-expanded="false"><span></span>'+icon('chevron-down',14)+'</button></div>'+
    '<div class="copy-subitems" hidden>'+i.sub.map(checkbox).join('')+'</div></section>';
  const group=g=>'<section class="copy-group" data-group="'+g.id+'">'+
    '<div class="row"><label><input type="checkbox" data-master="'+g.id+'"><strong>'+g.label+'</strong></label>'+
    '<button type="button" class="copy-fold" aria-label="Показать параметры · '+g.label+'" aria-expanded="'+(['tone','presence'].includes(g.id))+'"><span></span>'+icon('chevron-down',15)+'</button></div>'+
    '<div class="copy-items" '+(['tone','presence'].includes(g.id)?'':'hidden')+'>'+g.items.map(entry).join('')+'</div></section>';
  const body='<div class="copy-source">'+icon('file-image',17)+'<span class="cut">'+escape(source.name)+'</span>'+
    (paste?icon('arrow-right',16)+'<b>'+plural(targets.length)+'</b>':'')+'</div>'+
    '<div class="copy-actions">'+button('all','','Выбрать всё','quiet')+button('none','','Снять всё','quiet')+button('except','','Всё, кроме кадрирования','quiet')+'</div>'+
    '<div class="copy-grid">'+[[0,2,4,6],[1,3,5,7]].map(ids=>'<div>'+ids.map(i=>group(copyGroups[i])).join('')+'</div>').join('')+'</div>';
  const title=paste?'Применить настройки':'Копировать настройки';
  const d=modal({title,body,glyph:paste?'clipboard-paste':'copy',size:'copy-modal',
    footer:'<span id="copyCount" class="muted"></span><span class="grow"></span>'+button('close-dialog','','Отмена','secondary')+
      button('confirm-transfer',paste?'check':'copy',paste?(targets.length>1?'Применить ко всем выбранным':'Применить'):'Копировать','primary')});
  const confirm=$('[data-action=confirm-transfer]',d);
  const boxes=$$('[data-key]',d);
  function refresh(){
    const total=boxes.filter(box=>box.checked).length;
    for(const group of $$('.copy-group,.copy-sub',d)) {
      const all=$$('[data-key]',group),checked=all.filter(box=>box.checked);
      const master=$(':scope > .row input',group);
      master.checked=checked.length===all.length;master.indeterminate=!!checked.length&&!master.checked;
      $('.copy-fold span',group).textContent=checked.length+' / '+all.length;
    }
    $('#copyCount').textContent='Выбрано '+total+' из '+boxes.length;
    confirm.disabled=!total;
  }
  for(const group of $$('.copy-group,.copy-sub',d)) {
    const master=$(':scope > .row input',group);
    master.onchange=()=>{
      for(const el of $$('[data-key]',group)) el.checked=master.checked;
      refresh();
    };
    const fold=$('.copy-fold',group);
    fold.onclick=()=>{
      const panel=$(':scope > .copy-items,:scope > .copy-subitems',group);panel.hidden=!panel.hidden;
      fold.setAttribute('aria-expanded',!panel.hidden);
    };
  }
  for(const b of boxes) b.onchange=refresh;
  for(const name of ['all','none','except']) $('[data-action="'+name+'"]',d).onclick=()=>{
    for(const el of boxes) el.checked=name==='all'||name==='except'&&!el.closest('[data-group="crop"]');
    refresh();
  };
  confirm.onclick=()=>{
    const keys=boxes.filter(el=>el.checked).map(el=>el.dataset.key);
    app.prefs.copyKeys=keys;
    if(paste) {
      const chosen=new Set(keys);
      const changes=targets.map(p=>({id:p.id,before:{state:structuredClone(p.state)},after:{state:transferSettings(p.state,source.state,chosen)}}));
      app.applyChanges(changes,'Применить настройки');
      notify('Настройки применены · '+plural(targets.length),'success');
    } else {
      app.prefs.clipboard={keys,name:source.name,state:structuredClone(source.state)};
      notify('Настройки скопированы · '+source.name,'success');
    }
    app.persistPrefs();app.headerState();closeDialog();
  };
  refresh();
}
