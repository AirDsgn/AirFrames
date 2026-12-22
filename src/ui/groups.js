import {$,button,escape,icon,modal,notify,plural,run,disposableURLs} from './common.js';
import {indexing} from '../core/pool.js';
import {cameraId,cameraLabel,capture,clockLabel,sortPhotos} from '../metadata/time.js';
import {activeGroups,evidence,groupDefaults,suggestGroups} from '../metadata/groups.js';
import {option} from './shot.js';

const labels={confirmed:'Подтверждено',suggested:'Предложение',excluded:'Исключено',reference:'Общий план',open:'Без связи'};
const human=n=>Math.round(n*10)/10;
const pageSize=24;

export function groupDialog(survey){
  const app=survey.app,photos=sortPhotos(survey.ready(),app.project,'time');
  if(photos.length<2)return notify('Добавьте хотя бы два снимка для сопоставления.');
  const config={...groupDefaults,primary:survey.config.primary||'',...survey.config.group};
  const cameras=new Map(),indices=new Map();
  photos.forEach((p,i)=>{cameras.set(cameraId(p.meta),cameraLabel(p.meta));indices.set(p.id,i);});
  const urls=disposableURLs();
  let focus=app.active||photos[0],ref,revision=0,offset=0,members,shown=[];
  const dlg=modal({title:'Общие планы и детали',glyph:'layers',size:'survey-dialog links-dialog',
    onclose:()=>{revision++;urls.clear();},
    body:'<div class="survey-stack"><form id="linkRules">'+
      '<label class="field">Камера общего плана<select id="wideCamera">'+option('','Авто · по фокусному')+
      [...cameras].map(([id,name])=>option(id,name,config.primary)).join('')+'</select></label>'+
      '<label class="field">Время, с<input id="maxInterval" type="number" min="1" max="86400" required value="'+config.interval+'"></label>'+
      '<label class="field">Радиус, м<input id="maxDistance" type="number" min="1" max="50000" required value="'+config.distance+'"></label>'+
      '<button class="secondary" type="submit" data-action="suggest">'+icon('scan-search',16)+'Найти связи</button></form>'+
      '<p id="linkSummary" class="survey-note"></p>'+
      '<div class="link-area"><div class="link-left"><label class="field">Кадры<select id="linkFilter">'+
      option('all','Все')+Object.entries(labels).map(([key,value])=>option(key,value)).join('')+'</select></label>'+
      '<input type="search" id="findDetail" aria-label="Поиск детали" placeholder="Имя детали">'+
      '<div id="linkList"></div><div class="survey-row link-pages">'+button('links-prev','chevron-left','Предыдущие кадры')+
      '<small id="linkPage"></small>'+button('links-next','chevron-right','Следующие кадры')+'</div></div>'+
      '<div class="survey-stack" id="linkEditor"><div class="link-pair"></div>'+
      '<div class="survey-grid"><label class="field">Найти другой план<input id="findWide" type="search" placeholder="По имени файла"></label>'+
      '<label class="field">Общий план<select id="linkTarget"></select></label></div>'+
      '<div id="linkNote" class="muted"></div><div class="survey-row link-actions">'+
      button('visual-match','scan-search','Сравнить','secondary','',16)+button('exclude-link','x','Исключить','quiet','',15)+
      button('confirm-link','check','Подтвердить','primary','',16)+'</div></div></div></div>',
    footer:'<span class="muted">Предложения ждут проверки. Отменить изменение можно по Ctrl Z.</span><span class="grow"></span>'+
      button('close-dialog','','Готово','secondary')});
  const el=k=>$('[data-action="'+k+'"]',dlg);
  const filter=$('#linkFilter'),search=$('#findDetail'),wide=$('#findWide'),target=$('#linkTarget'),pair=$('.link-pair'),note=$('#linkNote');
  const status=p=>members.get(p.id)?.associationStatus||(p.association?.status==='excluded'?'excluded':'open');
  const reference=p=>status(p)==='reference';
  const info=p=>clockLabel(capture(p,app.project).corrected);
  function draw(){
    urls.clear();revision++;
    const picture=(p,title)=>'<figure><small>'+title+'</small><div>'+(p?.thumb?'<img alt="" src="'+urls.add(p.thumb)+'">':icon('image',28))+
      '</div><figcaption class="cut">'+escape(p?.name||'Выберите план')+'</figcaption><small class="cut">'+(p?escape(info(p)):'')+'</small></figure>';
    const link=focus?.association,isRef=focus&&reference(focus);
    const first=isRef?photos.find(p=>p.association?.referencePhotoId===focus.id):null;
    pair.innerHTML=picture(isRef?focus:ref,'Общий план')+picture(first||focus,'Деталь');
    el('confirm-link').disabled=isRef||!ref||link?.status==='confirmed'&&ref.id===link.referencePhotoId;
    el('visual-match').disabled=!focus?.thumb||!ref?.thumb;
    el('exclude-link').disabled=!!isRef;
    $('span',el('exclude-link')).textContent=link?.status==='excluded'?'Вернуть':'Исключить';
    target.disabled=wide.disabled=!!isRef;
    let hint='Выберите общий план и подтвердите связь. При смене плана старая связь будет заменена.';
    if(isRef)hint='Это общий план. Для его замены выберите связанную деталь в списке слева.';
    else if(ref&&link?.referencePhotoId===ref.id){
      hint=labels[link.status]+' · '+(link.method==='manual'?'ручной выбор':'соседние кадры');
      const now=evidence(survey.position(focus),survey.position(ref));
      if(now.seconds!=null)hint+=' · '+human(now.seconds)+' с';
      if(now.distanceM!=null)hint+=' · ≈ '+human(now.distanceM)+' м';
      if(now.routeM!=null)hint+=' · по треку ≈ '+human(now.routeM)+' м';
      const rules=survey.config.group||config;
      if(link.status==='suggested'&&(now.seconds==null||now.seconds>rules.interval||
         now.distanceM>rules.distance||now.routeM>rules.distance*1.6))hint+='. Условия изменились. Повторите поиск.';
    }else if(!ref)hint='Подходящих общих планов нет. Можно изменить условия поиска или вернуть исключённый кадр.';
    note.textContent=hint;
  }
  function choices(){
    if(!focus)return;
    const request=wide.value.trim().toLowerCase(),current=focus.association?.referencePhotoId;
    const values=[],center=indices.get(focus.id);
    const push=p=>{
      if(!p||p.id===focus.id||p.association?.referencePhotoId||p.association?.status==='excluded'||request&&!p.name.toLowerCase().includes(request))return;
      values.push(p);
    };
    if(!reference(focus)){
      if(current)push(app.byId(current));
      for(let i=1;i<photos.length&&values.length<60;i++){
        for(const p of [photos[center-i],photos[center+i]])if(p?.id!==current)push(p);
      }
    }
    target.innerHTML=values.map(p=>option(p.id,p.name+' · № '+(indices.get(p.id)+1),current)).join('')||option('','Нет совпадений');
    ref=app.byId(target.value);
    draw();
  }
  function list(keep=false){
    shown=photos.filter(p=>(filter.value==='all'||filter.value===status(p))&&p.name.toLowerCase().includes(search.value.trim().toLowerCase()));
    if(keep&&shown.includes(focus))offset=Math.floor(shown.indexOf(focus)/pageSize)*pageSize;
    if(offset>=shown.length)offset=Math.max(0,Math.floor((shown.length-1)/pageSize)*pageSize);
    const page=shown.slice(offset,offset+pageSize);
    if(!page.includes(focus))focus=page[0];
    $('#linkList').innerHTML=page.map(p=>'<button class="link-item" type="button" data-shot="'+indices.get(p.id)+'" aria-pressed="'+(p===focus)+'">'+
      '<span class="cut">'+escape(p.name)+'</span><small>'+labels[status(p)]+'</small></button>').join('')||'<p class="muted">Нет совпадений</p>';
    el('links-prev').disabled=offset===0;el('links-next').disabled=offset+pageSize>=shown.length;
    $('#linkPage').textContent=page.length?(offset+1)+'–'+(offset+page.length)+' / '+shown.length:'0';
    $('#linkEditor').hidden=!focus;wide.value='';
    if(focus)choices();else {revision++;urls.clear();}
  }
  function refresh(first=false){
    const result=activeGroups(photos);
    members=result.membership;
    const s=photos.filter(p=>status(p)==='suggested'),c=photos.filter(p=>status(p)==='confirmed').length;
    $('#linkSummary').textContent='Общих планов '+result.groups.length+' · предложений '+s.length+' · подтверждено '+c+
      '. Поиск по времени, порядку, оптике и координатам.';
    if(first){filter.value=s.length?'suggested':'all';search.value='';focus=s[0]||focus;offset=0;}
    list(true);
  }
  function update(changes,label){
    const rows=[];
    for(const [id,association] of changes){
      const p=app.byId(id);if(!p)continue;
      rows.push({id,before:{association:p.association||null},after:{association}});
    }
    if(rows.length)app.applyChanges(rows,label);
  }
  $('#linkRules').onsubmit=e=>{
    e.preventDefault();
    const cfg={primary:$('#wideCamera').value,interval:$('#maxInterval').valueAsNumber,distance:$('#maxDistance').valueAsNumber};
    const changes=suggestGroups(photos,app.project,survey.runs,cfg);
    survey.change({group:cfg});
    update(changes,'Подобрать общие планы');
    refresh(true);
  };
  search.oninput=filter.onchange=()=>{offset=0;list();};
  $('#linkList').onclick=e=>{
    const btn=e.target.closest('[data-shot]');if(!btn)return;
    focus=photos[+btn.dataset.shot];wide.value='';
    for(const row of btn.parentElement.children)row.setAttribute('aria-pressed',row===btn);
    choices();
  };
  el('links-prev').onclick=()=>{offset=Math.max(0,offset-pageSize);list();};
  el('links-next').onclick=()=>{offset+=pageSize;list();};
  wide.oninput=choices;
  target.onchange=()=>{ref=app.byId(target.value);draw();};
  el('confirm-link').onclick=()=>{
    if(!ref||!focus||focus===ref||reference(focus)||ref.association?.referencePhotoId)return;
    const prior=focus.association;
    const base=prior?.referencePhotoId===ref.id?prior:{method:'manual',referencePhotoId:ref.id};
    update([[focus.id,{...base,status:'confirmed'}]],'Подтвердить связь');
    refresh();
  };
  el('exclude-link').onclick=()=>{
    if(!focus||reference(focus))return;
    const restore=focus.association?.status==='excluded';
    update([[focus.id,restore?null:{status:'excluded'}]],restore?'Вернуть в подбор':'Исключить из подбора');
    refresh();
  };
  el('visual-match').onclick=()=>run(async()=>{
    const ticket=revision;
    note.textContent='Сопоставляем яркость фрагментов на локальных превью…';
    el('visual-match').disabled=true;
    try{
      const ratio=(focus.meta.equivalent||focus.meta.focal)/(ref.meta.equivalent||ref.meta.focal);
      const {match}=await indexing.run('visual',{reference:ref.thumb,detail:focus.thumb,ratio},{key:'visual'});
      if(ticket!==revision)return;
      $('.link-mark',pair)?.remove();
      if(!match||match.correlation<.54){note.textContent='Убедительного совпадения нет. Проверьте кадры вручную.';return;}
      const img=$('img',pair),mark=document.createElement('i');
      const scale=Math.min(img.clientWidth/img.naturalWidth,img.clientHeight/img.naturalHeight);
      const width=img.naturalWidth*scale,height=img.naturalHeight*scale;
      mark.className='link-mark';Object.assign(mark.style,{left:((img.clientWidth-width)/2+match.x*width)+'px',
        top:((img.clientHeight-height)/2+match.y*height)+'px',width:match.w*width+'px',height:match.h*height+'px'});
      img.parentNode.append(mark);
      note.textContent='Возможная область отмечена рамкой. Корреляция яркости '+match.correlation.toFixed(2)+'. Проверьте вручную, особенно при повторяющихся фасадах.';
    }finally{if(ticket===revision)el('visual-match').disabled=false;}
  });
  refresh();
}
