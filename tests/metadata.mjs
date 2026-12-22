// Node >= 22.12. No network, native decoder or dependency installation needed.
import assert from 'node:assert/strict';
import {defaultCrop} from '../src/core/settings.js';
import {webGeometry,rotateCrop} from '../src/engine/geometry.js';
import {geometryFor} from '../src/metadata/optics.js';
import {readClock,cameraId,sortPhotos,differenceSeconds,ruleKey,capture,adjustClock,stamp,instant} from '../src/metadata/time.js';
import {suggestGroups,activeGroups,evidence} from '../src/metadata/groups.js';
import {matchTemplate} from '../src/metadata/visual.js';
import {buildTrackIndex,locationFor,matchTrack,distanceM} from '../src/metadata/gpx.js';

const near=(actual,expected,epsilon=.06)=>assert.ok(Number.isFinite(actual)&&Math.abs(actual-expected)<epsilon,actual+' ≠ '+expected);
const w={model:'RICOH GR IV Monochrome',width:6192,height:4128,focal:18.3,sourceOrientation:1};
const t={model:'PENTAX K-3 Mark III Monochrome',width:6192,height:4128,focal:77,sourceOrientation:1};
const crop=defaultCrop();
assert.equal(cameraId({...t,make:'RICOH IMAGING COMPANY, LTD.'}),cameraId({...t,make:'PENTAX'}));
for(const [meta,h,v] of [[w,65,45.9],[t,17.2,11.5]]){
  for(let orientation=1;orientation<=8;orientation++){
    const turned=orientation>=5;
    const m={...meta,sourceOrientation:orientation,width:turned?4128:6192,height:turned?6192:4128};
    const a=geometryFor(m,crop);
    near(a.horizontalFovDeg,turned?v:h);near(a.verticalFovDeg,turned?h:v);
    assert.equal(a.sensor.monochrome,true);
    const b=geometryFor(m,rotateCrop(crop));
    near(b.horizontalFovDeg,turned?h:v);near(b.verticalFovDeg,turned?v:h);
    const small=geometryFor(m,{...crop,x:.25,y:.25,w:.5,h:.5,flipX:true});
    near(small.horizontalFovDeg,geometryFor({...m,digitalZoom:2},crop).horizontalFovDeg);
    assert.ok(geometryFor(m,{...crop,x:.5,w:.5}).horizontalFovDeg<small.horizontalFovDeg);
    assert.ok(geometryFor(m,{...crop,angle:-8}).horizontalFovDeg<a.horizontalFovDeg);
    const f=webGeometry(m,crop,'limit',undefined,1920);
    assert.equal(Math.max(f.w,f.h),1920);
    const k=geometryFor(m,crop,{},f);
    near(k.horizontalFovDeg,a.horizontalFovDeg);
    near(k.geometry.principalPointPx[0],f.w/2);
  }
}
assert.equal(webGeometry(w,crop,'limit',undefined,8100).w,6192);
assert.equal(geometryFor({...w,model:'Test'},crop).horizontalFovDeg,null);
near(geometryFor({...w,model:'Test'},crop,{survey:{sensors:{test:{width:23.3,height:15.5}}}}).horizontalFovDeg,65);

const clock=(at,sub='008',zone='+03:00')=>readClock('2026:12:19 14:55:'+String(at).padStart(2,'0'),sub,zone);
const project={survey:{sort:'time',clocks:{[cameraId(t)]:{seconds:-37}}}};
const photo=(id,m,clock,sessionId='batch')=>({id:String(id),order:id,name:id+'.jpg',meta:{...m,clock},sessionId});
const shots=[photo(1,w,clock(1)),photo(2,t,clock(38)),photo(3,t,clock(49)),photo(4,w,clock(31)),photo(5,t,null),
  photo(6,t,clock(55,'100010001')),photo(7,t,clock(55,'100010000')),photo(8,t,clock(1,'1',null))];
assert.equal(readClock('2026:02:29 00:00:00'),null);
assert.equal(readClock('2024:11:01 21:19:85'),null);
assert.equal(differenceSeconds(clock(1),clock(38)),-37);
assert.equal(differenceSeconds(clock(1),clock(38,'008','+04:00')),3563);
assert.throws(()=>differenceSeconds(clock(1),clock(2,'',null)));
assert.equal(stamp(adjustClock(clock(59,'999111'),{seconds:.123,zone:-210})),'2026-12-19T14:56:00.122111-03:30');
assert.equal(stamp(capture(shots[1],project).corrected),'2026-12-19T14:55:01.008+03:00');
assert.equal(stamp(capture(shots[1],structuredClone(project)).original),'2026-12-19T14:55:38.008+03:00');
project.survey.clocks[ruleKey(cameraId(t),'tomorrow')]={seconds:14,zone:180};
assert.equal(capture({...shots[1],sessionId:'tomorrow'},project).seconds,14);
assert.deepEqual(sortPhotos(shots,project).map(p=>p.order),[1,2,3,7,6,4,8,5]);
assert.equal(sortPhotos(shots,project,'import'),shots);
assert.equal(sortPhotos(shots,project,'focal')[1],shots[3]);
assert.equal(shots[2].order,3);

const zero=instant(clock(0,'000')),pt=(s,x,y=10)=>({ms:zero+s*1000,latitude:x,longitude:y,altitudeM:s,courseDeg:s?10:350});
const track={id:'a',segments:[[pt(0,1),pt(10,1.0001),pt(60,1.0002)],[pt(61,1.0002),pt(62,5)]]};
const runs=buildTrackIndex([track]);
assert.equal(runs.length,4);
for(const s of [-1,11,59,60.5,61.5,63])assert.equal(matchTrack(runs,zero+s*1000),null);
const mid=matchTrack(runs,zero+5000);
near(mid.latitude,1.00005,1e-10);near(mid.courseDeg,0);near(mid.altitudeM,5);
assert.equal(mid.estimated,true);assert.equal(mid.source,'gpx-interpolated');assert.equal(mid.azimuth,undefined);
assert.equal(matchTrack(runs,zero).source,'gpx-sample');
assert.equal(matchTrack(runs,null),null);
assert.equal(locationFor({gps:{latitude:0,longitude:0}},runs,zero).latitude,0);
assert.equal(matchTrack(buildTrackIndex([track],{enabled:false}),zero),null);
near(distanceM(pt(0,1),pt(0,1.0001)),11.12);
const crossing=buildTrackIndex([{id:'date',segments:[[pt(0,0,179.999),pt(10,0,-179.999)]]}]);
near(Math.abs(matchTrack(crossing,zero+5000).longitude),180);
const spike=buildTrackIndex([{id:'jump',segments:[[pt(0,1),pt(5,10),pt(10,1.0001),pt(20,1.0002)]]}]);
for(const t of [2,5,7])assert.equal(matchTrack(spike,zero+t*1000),null);
assert.equal(matchTrack(spike,zero+15000).source,'gpx-interpolated');
const latest=evidence({corrected:clock(2),gps:mid},{corrected:clock(8),gps:matchTrack(runs,zero)});
assert.equal(latest.seconds,6);near(latest.routeM,5.56);
assert.deepEqual(evidence({},{}),{seconds:null,routeM:null,distanceM:null});
const opts={primary:cameraId(w),interval:30,distance:70};
const proposed=suggestGroups(shots,project,[],opts);
assert.equal(proposed.get('2').referencePhotoId,'1');
assert.equal(proposed.get('3').referencePhotoId,'1');
assert.equal(proposed.get('6').referencePhotoId,'4');
assert.equal(proposed.has('8'),false);
assert.equal(proposed.has('5'),false);
assert.equal(suggestGroups(shots,project,[],{...opts,interval:4}).has('3'),false);
for(const p of shots)p.association=proposed.get(p.id);
shots[1].association.status='confirmed';
shots[2].association={status:'excluded'};
const again=suggestGroups(shots,project,[],opts);
assert.ok(!again.has('2')&&!again.has('3'));
assert.equal(activeGroups(shots).groups.length,2);
assert.equal(activeGroups(shots.slice(1,3)).groups.length,0);
shots[3].meta.gps=pt(0,65);shots[0].meta.gps=pt(0,10);shots[5].meta.gps=pt(0,47);
assert.equal(suggestGroups(shots,project,[],opts).get('6'),null);
const plane=(w,h,fn)=>({w,h,pixels:Float32Array.from({length:w*h},(_,i)=>fn(i%w,Math.floor(i/w)))});
const f=(x,y)=>(x*17+y*23+x*y*19)%256;
const match=matchTemplate(plane(80,60,f),plane(40,30,(x,y)=>f(x+15,y+10)),2);
near(match.x,15/80,1e-6);near(match.y,10/60,1e-6);near(match.correlation,1,1e-5);
assert.equal(matchTemplate(plane(80,60,f),plane(40,30,()=>0),2),null);
console.log('OK · optics, UTC, subsecond ordering, corrections, GPX, grouping, local template matching');
if(process.argv.includes('--large')){
  for(const count of [10000,50000]){
    const series=Array.from({length:count},(_,i)=>photo(i,i%5?w:t,clock(i%60)));
    const start=performance.now(),list=sortPhotos(series,project),sorted=performance.now();
    const result=suggestGroups(list,project,[],{...opts,interval:60});
    console.log({count,sortedMs:Math.round(sorted-start),groupedMs:Math.round(performance.now()-sorted),suggestions:result.size});
    assert.equal(result.size,count/5);
  }
  // A continuous walk spanning midnight, two independently imported cards,
  // different offsets (including a half hour) and a one-minute GPS outage.
  const count=50000,base=Date.parse('2026-12-19T14:00:00Z'),points=[],cards=[[],[]];
  const startGap=21000,endGap=21064;
  for(let i=0;i<=count;i+=4){
    if(i>startGap&&i<endGap)continue;
    points.push({ms:base+i*1000,latitude:5+i*.000009,longitude:1});
  }
  for(let i=0;i<count;i++){
    const zoom=i%4!==0,zone=zoom?330:180;
    const wall=new Date(base+(i+zone*60+(zoom?37:0))*1000).toISOString().slice(0,19);
    cards[Number(zoom)].push(photo(i,zoom?t:w,readClock(wall,'250',zoom?'+05:30':'+03:00')));
  }
  const input=cards[1].concat(cards[0]),start=performance.now();
  const track=buildTrackIndex([{id:'walk',segments:[points]}]);
  assert.equal(track.length,2);
  const ordered=sortPhotos(input,project);
  let matches=0;
  for(let i=0;i<count;i++){
    const p=ordered[i];
    assert.equal(p.id,String(i));
    const ms=capture(p,project).utcMs;
    assert.equal(ms,base+i*1000+250);
    const pos=matchTrack(track,ms);
    if(i>=startGap&&i<endGap)assert.equal(pos,null);
    else{
      matches++;
      assert.ok(pos.estimated);
      near(pos.latitude,5+(i+.25)*.000009,1e-9);
    }
  }
  const links=suggestGroups(ordered,project,track,opts);
  assert.equal(links.size,37500);
  for(const [id,link] of links){
    assert.equal(Number(link.referencePhotoId)%4,0);
    assert.equal(link.status,'suggested');
    // Just before the outage only the previous overview has evidence
    // along the route. At the end there is no following overview at all.
    if(+id===startGap-1||+id===count-1){
      assert.equal(+link.referencePhotoId,+id-3);
      assert.equal(link.seconds,3);
      assert.ok(link.routeM<3.1);
    }else assert.ok(link.seconds<=2);
  }
  console.log({walkMs:Math.round(performance.now()-start),matches,missing:count-matches,suggested:links.size});
}
