import {capture,cameraId,instant,differenceSeconds} from './time.js';
import {distanceM,locationFor} from './gpx.js';
import {sensorFor} from './optics.js';

export const groupDefaults=Object.freeze({interval:45,distance:75,primary:''});
export const groupId=id=>'group-'+id;

export function exposurePosition(p,project,runs){
  const clock=capture(p,project);
  return {...clock,gps:locationFor(p.meta,runs,clock.utcMs)};
}

function focalLength(p,project){
  const m=p.meta;
  if(m.equivalent>0)return m.equivalent;
  if(!m.focal)return null;
  const s=sensorFor(m,project);
  return s.width?m.focal*Math.hypot(36,24)*Math.max(1,m.digitalZoom||1)/Math.hypot(s.width,s.height):m.focal;
}
function alongTrack(a,b){
  return a?.trackId&&a.trackId===b?.trackId&&a.segment===b.segment&&a.runStart===b.runStart&&
    Number.isFinite(a.metres)&&Number.isFinite(b.metres)?Math.abs(a.metres-b.metres):null;
}
// Links survive a change to a clock rule or removal of a track. Always
// show current evidence in the inspector, including for manual links.
export function evidence(detail,overview){
  const a=detail.corrected,b=overview.corrected;
  return {
    seconds:a&&b&&(a.offset==null)===(b.offset==null)?Math.abs(differenceSeconds(a,b)):null,
    distanceM:distanceM(detail.gps,overview.gps),
    routeM:alongTrack(detail.gps,overview.gps)
  };
}
function score(detail,overview,config){
  const gap=Math.abs(detail.ms-overview.ms)/1000;
  if(gap>config.interval||detail.domain!==overview.domain)return null;
  const a=detail.gps,b=overview.gps,d=distanceM(a,b);
  const route=alongTrack(a,b);
  if(d!=null&&d>config.distance||route!=null&&route>config.distance*1.6)return null;
  const steps=Math.abs(detail.order-overview.order);
  const ratio=overview.focal&&detail.focal?detail.focal/overview.focal:null;
  // Scores order a short list of neighbours. These are not probabilities.
  let weight=4*(1-gap/config.interval)+1/(1+steps);
  if(detail.ms>=overview.ms)weight+=.24;
  if(d!=null)weight+=1-d/config.distance;
  if(route!=null)weight+=.6*(1-route/(config.distance*1.6));
  if(ratio!=null)weight+=Math.max(-1,Math.min(1,Math.log2(ratio)));
  if(detail.camera!==overview.camera)weight+=.35;
  if(detail.lens&&overview.lens&&detail.lens!==overview.lens)weight+=.2;
  return {weight,seconds:gap,distanceM:d,routeM:route,referencePhotoId:overview.id,status:'suggested',method:'neighbours'};
}

// One sort and two sweeps. Even a 50k-shot burst with identical clocks
// evaluates at most four candidates per detail. Never compare all pairs.
export function suggestGroups(photos,project,runs,options={}){
  const config={...groupDefaults,...options};
  if(!(config.interval>0&&config.distance>0))throw Error('Проверьте интервал и расстояние.');
  const rows=[],locked=new Set(),excluded=new Set(),ids=new Set(photos.map(p=>p.id));
  let shortest=Infinity,longest=0;
  for(const p of photos){
    const link=p.association;
    if(link?.status==='excluded'){excluded.add(p.id);continue;}
    if(link?.status==='confirmed'&&ids.has(link.referencePhotoId))locked.add(link.referencePhotoId);
    const {corrected,utcMs,gps}=exposurePosition(p,project,runs);
    if(!corrected)continue;
    const focal=focalLength(p,project);
    if(focal){shortest=Math.min(shortest,focal);longest=Math.max(longest,focal);}
    const ms=utcMs??instant({...corrected,offset:0});
    rows.push({id:p.id,camera:cameraId(p.meta),lens:p.meta.lens,ms,domain:utcMs==null?'wall':'utc',focal,gps,
      part:Number(corrected.fraction.padEnd(9,'0').slice(3)),order:p.order,
      confirmed:link?.status==='confirmed'&&ids.has(link.referencePhotoId)});
  }
  rows.sort((a,b)=>a.domain.localeCompare(b.domain)||a.ms-b.ms||a.part-b.part||a.order-b.order);
  let last=null;
  const split=longest>shortest*1.3?Math.sqrt(shortest*longest):null;
  for(let i=0;i<rows.length;i++){
    const r=rows[i];r.order=i;
    if(r.confirmed)continue;
    r.ref=locked.has(r.id)||(config.primary?r.camera===config.primary:split?
      r.focal!=null&&r.focal<=split:!last||r.domain!==last.domain||r.ms-last.ms>config.interval*1000||
      distanceM(r.gps,last.gps)>config.distance);
    if(r.ref)last=r;
  }
  const changes=new Map();
  for(const p of photos)if(p.association?.status==='suggested')changes.set(p.id,null);
  const sweep=(start,step)=>{
    let first,second;
    for(let i=start;i>=0&&i<rows.length;i+=step){
      const row=rows[i];
      if(row.ref){second=first;first=row;continue;}
      if(row.confirmed)continue;
      for(const other of [first,second]){
        if(!other||excluded.has(other.id))continue;
        const candidate=score(row,other,config);
        if(candidate&&candidate.weight>(changes.get(row.id)?.weight??-Infinity))changes.set(row.id,candidate);
      }
    }
  };
  sweep(0,1);sweep(rows.length-1,-1);
  return changes;
}

// Only include relationships whose two endpoints are actually being exported.
// Rebuild the reference set from live IDs after a deletion or a scoped export.
export function activeGroups(photos){
  const ids=new Map(photos.map(p=>[p.id,p.association])),groups=new Map(),membership=new Map();
  for(const [id,link] of ids){
    const ref=link?.referencePhotoId;
    if(!ref||id===ref||!ids.has(ref)||ids.get(ref)?.referencePhotoId||ids.get(ref)?.status==='excluded')continue;
    if(!['confirmed','suggested'].includes(link.status))continue;
    if(!groups.has(ref))groups.set(ref,{id:groupId(ref),referencePhotoId:ref,members:[]});
    const group=groups.get(ref);
    group.members.push({photoId:id,status:link.status,method:link.method||'manual'});
    membership.set(id,{groupId:group.id,referencePhotoId:ref,associationStatus:link.status});
    membership.set(ref,{groupId:group.id,referencePhotoId:null,associationStatus:'reference'});
  }
  return {groups:Array.from(groups.values()),membership};
}
