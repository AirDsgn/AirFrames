// Local, schema-independent handling of the two GPX namespaces and their
// vendor extensions. Do not follow schemaLocation, URLs or external entities.
import {readClock,instant} from './time.js';

const rad=Math.PI/180;
const wrap=x=>(x%360+540)%360-180;
export function distanceM(a,b){
  if(!hasLocation(a)||!hasLocation(b))return null;
  const dx=wrap(b.longitude-a.longitude)*rad,dy=(b.latitude-a.latitude)*rad;
  const h=Math.sin(dy/2)**2+Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*Math.sin(dx/2)**2;
  return 12742017.6*Math.asin(Math.sqrt(Math.min(1,h)));
}
export const hasLocation=g=>Number.isFinite(g?.latitude)&&Math.abs(g.latitude)<=90&&
  Number.isFinite(g?.longitude)&&Math.abs(g.longitude)<=180;
const inRange=(s,min,max)=>{
  if(s==null||!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[Ee][-+]?\d+)?$/.test(String(s).trim()))return null;
  const n=Number(s);
  return Number.isFinite(n)&&n>=min&&n<=max?n:null;
};
const children=(e,n)=>Array.from(e.children).filter(c=>c.localName===n&&c.namespaceURI===e.namespaceURI);
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

const extensions=new Set(['speed','course','bearing','heading','accuracy','horizontalaccuracy','hacc','gpsaccuracy',
  'hdop','vdop','pdop']);
function point(node){
  const fields=Object.create(null);
  for(const c of node.children){
    if(c.localName==='extensions'){
      for(const t of c.getElementsByTagName('*')){
        const key=t.localName.toLowerCase();
        if(!t.childElementCount&&extensions.has(key))fields[key]??=t.textContent.trim();
      }
    }else if(!c.childElementCount&&c.namespaceURI===node.namespaceURI)fields[c.localName]=c.textContent.trim();
  }
  const latitude=inRange(node.getAttribute('lat'),-90,90),longitude=inRange(node.getAttribute('lon'),-180,180);
  const ms=instant(readClock(fields.time));
  if(latitude==null||longitude==null||ms==null||fields.fix?.toLowerCase()==='none')return null;
  const courseDeg=inRange(fields.course??fields.bearing??fields.heading,0,360);
  return {ms,latitude,longitude,altitudeM:inRange(fields.ele,-12000,100000),
    speedMps:inRange(fields.speed,0,1e4),courseDeg:courseDeg===360?0:courseDeg,
    accuracyM:inRange(fields.accuracy??fields.horizontalaccuracy??fields.hacc??fields.gpsaccuracy,0,1e6),
    hdop:inRange(fields.hdop,0,1000),vdop:inRange(fields.vdop,0,1000),pdop:inRange(fields.pdop,0,1000)};
}

export async function parseTrack(file,project,signal,progress){
  signal?.throwIfAborted();
  if(file.size>32*1024*1024)throw Error('GPX больше 32 МиБ. Разделите маршрут по дням или сегментам.');
  const data=await file.text();
  if(/<!(?:DOCTYPE|ENTITY)\b/i.test(data))throw Error('GPX с внешними определениями не поддерживается.');
  const doc=new DOMParser().parseFromString(data,'application/xml'),root=doc.documentElement;
  const version=root.getAttribute('version');
  if(doc.querySelector('parsererror')||root.localName!=='gpx'||!['1.0','1.1'].includes(version))
    throw Error('Ожидается корректный GPX версии 1.0 или 1.1.');
  const segments=[],runs=[];
  for(const trk of children(root,'trk')){
    for(const seg of children(trk,'trkseg'))runs.push(children(seg,'trkpt'));
  }
  for(const rte of children(root,'rte'))runs.push(children(rte,'rtept'));
  let rejected=0,count=0,visited=0,min=Infinity,max=-Infinity;
  const total=runs.reduce((s,v)=>s+v.length,0);
  for(const run of runs){
    let segment;
    for(const el of run){
      if(++visited%1536===0){
        progress?.(visited/total);await tick();signal?.throwIfAborted();
      }
      const p=point(el);
      // Missing fixes and non-monotone clocks break continuity. Do not sort
      // a segment in a way that could splice two separate walks together.
      if(!p){rejected++;segment=null;continue;}
      if(!segment||p.ms<=segment.at(-1).ms){segment=[];segments.push(segment);}
      min=Math.min(min,p.ms);max=Math.max(max,p.ms);
      segment.push(p);count++;
    }
  }
  if(!count)throw Error('Нет точек с координатами и временем UTC. Проверьте поля time и часовой пояс.');
  progress?.(1);
  return {id:crypto.randomUUID(),project,name:file.name,version,segments,count,rejected,min,max};
}

export const trackDefaults={enabled:true,maxGap:30,maxSpeed:55};
export function buildTrackIndex(tracks,settings={}){
  const {maxGap,maxSpeed,enabled}={...trackDefaults,...settings};
  const runs=[];
  if(enabled)for(const track of tracks){
    for(let j=0;j<track.segments.length;j++){
      const seg=track.segments[j];
      let part,previous;
      for(let i=0;i<seg.length;i++){
        const p=seg[i],next=seg[i+1];
        const seconds=previous?(p.ms-previous.ms)/1000:null,distance=previous?distanceM(previous,p):null;
        // An isolated excursion with two impossible speeds and two close
        // neighbours is unreliable even at the exact timestamp of the fix.
        // Break the run so we do not interpolate over a rejected point.
        if(previous&&next&&seconds>0&&seconds<=maxGap&&distance>maxSpeed*seconds){
          const after=(next.ms-p.ms)/1000;
          if(after>0&&after<=maxGap&&distanceM(p,next)>maxSpeed*after&&
             distanceM(previous,next)<=maxSpeed*(after+seconds)){
            previous=null;
            continue;
          }
        }
        if(!previous||seconds<=0||seconds>maxGap||distance/seconds>maxSpeed){
          part={id:track.id,segment:j,start:p.ms,end:p.ms,points:[],metres:[]};runs.push(part);
        }
        part.end=p.ms;part.points.push(p);
        part.metres.push(part.metres.length?part.metres.at(-1)+distance:0);
        previous=p;
      }
    }
  }
  runs.sort((a,b)=>a.start-b.start);
  let end=-Infinity;
  for(const run of runs){end=Math.max(end,run.end);run.prefixEnd=end;}
  return runs;
}
function upper(a,n,field){
  let lo=0,hi=a.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(a[mid][field]<=n)lo=mid+1;else hi=mid;
  }
  return lo;
}
function interpolate(run,t){
  const i=upper(run.points,t,'ms')-1;
  const a=run.points[i],b=a.ms===t?a:run.points[i+1];
  const gap=b.ms-a.ms,k=gap?(t-a.ms)/gap:0;
  const mix=(left,right)=>left==null||right==null?null:left+(right-left)*k;
  const course=a.courseDeg==null||b.courseDeg==null?null:(a.courseDeg+wrap(b.courseDeg-a.courseDeg)*k+360)%360;
  return {
    latitude:mix(a.latitude,b.latitude),longitude:gap?wrap(a.longitude+wrap(b.longitude-a.longitude)*k):a.longitude,
    altitudeM:mix(a.altitudeM,b.altitudeM),gpsTime:new Date(t).toISOString(),speedMps:mix(a.speedMps,b.speedMps),
    courseDeg:course,courseRef:course==null?null:'T',datum:'WGS-84',
    accuracyM:gap?null:a.accuracyM,hdop:gap?null:a.hdop,vdop:gap?null:a.vdop,pdop:gap?null:a.pdop,
    endpointAccuracyM:gap?[a.accuracyM,b.accuracyM]:null,
    gapSeconds:gap/1000,trackId:run.id,segment:run.segment,runStart:run.start,
    metres:mix(run.metres[i],run.metres[gap?i+1:i]),
    source:gap?'gpx-interpolated':'gpx-sample',estimated:true
  };
}
export function matchTrack(index,utcMs){
  if(!Number.isFinite(utcMs)||!index?.length)return null;
  let best=null;
  for(let i=upper(index,utcMs,'start')-1;i>=0&&index[i].prefixEnd>=utcMs;i--){
    const run=index[i];if(run.end<utcMs)continue;
    const candidate=interpolate(run,utcMs);
    if(!best||candidate.gapSeconds<best.gapSeconds||
       candidate.gapSeconds===best.gapSeconds&&(candidate.accuracyM??Infinity)<(best.accuracyM??Infinity))
      best=candidate;
  }
  return best;
}
export function locationFor(meta,index,utcMs){
  if(hasLocation(meta?.gps))return meta.gps;
  return matchTrack(index,utcMs)??meta?.gps??null;
}

// Deliberately omit track names, descriptions and arbitrary extensions.
// Each GPX file remains a distinct track. Numeric fields are validated at import.
export function trackBlob(tracks){
  const parts=['<?xml version="1.0" encoding="UTF-8"?>\n<gpx creator="AirFrames" version="1.1" xmlns="http://www.topografix.com/GPX/1/1" xmlns:af="urn:airframes:track:1">\n'];
  const tag=(k,v)=>v==null?'':'<'+k+'>'+v+'</'+k+'>';
  let buffer='';
  for(const trk of tracks){
    // Cross-reference the opaque ID from metadata.json without including
    // the original GPX filename or any user-entered waypoints/notes.
    buffer+='<trk>\n'+(/^[a-f0-9-]{36}$/i.test(trk.id)?tag('name',trk.id)+'\n':'');
    for(const seg of trk.segments){
      buffer+='<trkseg>\n';
      for(const p of seg){
        const ext=tag('af:speed',p.speedMps)+tag('af:course',p.courseDeg)+tag('af:accuracy',p.accuracyM);
        buffer+='<trkpt lat="'+p.latitude+'" lon="'+p.longitude+'">'+tag('ele',p.altitudeM)+tag('time',new Date(p.ms).toISOString())+
          tag('hdop',p.hdop)+tag('vdop',p.vdop)+tag('pdop',p.pdop)+(ext?tag('extensions',ext):'')+'</trkpt>\n';
        if(buffer.length>131072){parts.push(buffer);buffer='';}
      }
      buffer+='</trkseg>\n';
    }
    buffer+='</trk>\n';
  }
  return new Blob([...parts,buffer,'</gpx>\n'],{type:'application/gpx+xml'});
}
