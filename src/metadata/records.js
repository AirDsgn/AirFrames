// Versioned interchange records. Every field here is intentional. Never
// serialize project objects (they may contain file handles, notes or blobs).
import {cameraId,sessionOf,stamp,zoneString} from './time.js';
import {geometryFor,sensorFor} from './optics.js';
import {exposurePosition,activeGroups} from './groups.js';
import {policyFor} from './exif.js';

export const schemaVersion='1.0.0';
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
export function snapshot(app){
  return {project:{id:app.project.id,survey:structuredClone(app.project.survey||{})},
    tracks:app.survey.tracks.slice(),runs:app.survey.runs};
}
export function atExport(photo,context,metadata){
  const {corrected,gps}=exposurePosition(photo,context.project,context.runs);
  return {corrected,gps:metadata.gps?gps:null};
}
export function cameraRecord(meta,project){
  const s=sensorFor(meta,project);
  const id=cameraId(meta);
  return {id:id==='unknown'?null:id,make:meta.make??null,model:meta.model??null,
    sensorWidthMm:s.width,sensorHeightMm:s.height,sensorSource:s.source,monochrome:s.monochrome};
}
export function photoRecord(p,out,ctx){
  const {project,runs,policy,membership}=ctx;
  const m=p.meta,showTime=policy.time!=='none',showCamera=policy.camera;
  const c=exposurePosition(p,project,runs),gps=policy.gps?c.gps:null;
  const camera=showCamera?cameraRecord(m,project):null;
  const g=geometryFor(showCamera?m:{width:m.width,height:m.height,sourceOrientation:m.sourceOrientation,orientation:m.orientation},
    out.crop,showCamera?project:{},{w:out.width,h:out.height});
  const geo=g.geometry;
  geo.source=m.previewOnly?(m.headerBytes?'libraw-header':'embedded-exif'):'decoder';
  const link=membership.get(p.id);
  const sources={};
  if(showCamera){
    for(const k of ['make','model','lensMake','lens','aperture','exposure','iso','exposureBias','focal','equivalent','digitalZoom','roll','pitch','monochrome'])
      if(m.sources?.[k])sources[k]=m.sources[k];
    if(!sources.equivalent&&g.equivalentMm)sources.equivalent='computed';
    if(g.sensor.source)sources.sensor=g.sensor.source;
    if(g.sensor.monochrome!=null&&!sources.monochrome)sources.monochrome=g.sensor.source;
    if(geo.fieldModel)sources.fov='computed';
  }
  if(showTime&&c.original){
    sources.clock=m.sources?.clock??'exif';
    sources.timeCorrected=c.seconds||c.zone!=null?'manual-offset':'original';
  }
  if(gps?.source)sources.gps=gps.source;
  if(gps?.via)sources.gpsVia=gps.via;
  if(policy.gps&&m.sources?.azimuth)sources.azimuth=m.sources.azimuth;
  if(m.sources?.sourceOrientation)sources.orientation=m.sources.sourceOrientation;
  const track=gps?.trackId?{id:gps.trackId,segment:gps.segment,gapSeconds:gps.gapSeconds,
    endpointAccuracyM:gps.endpointAccuracyM??null}:null;
  return {
    id:p.id,sessionId:sessionOf(p),originalFileName:p.originalName||p.name,currentFileName:p.displayName||p.name,
    exportedFileName:out.name,relativePath:out.path||out.name,
    cameraId:camera?.id??null,cameraMake:camera?.make??null,cameraModel:camera?.model??null,
    lensMake:showCamera?m.lensMake??null:null,lensModel:showCamera?m.lens??null:null,
    focalLengthMm:showCamera?m.focal??null:null,equivalentMm:g.equivalentMm,
    apertureFNumber:showCamera?m.aperture??null:null,exposureSeconds:showCamera?m.exposure??null:null,
    exposureBiasEV:showCamera?m.exposureBias??null:null,iso:showCamera?m.iso??null:null,
    monochrome:camera?.monochrome??null,sensorWidthMm:camera?.sensorWidthMm??null,sensorHeightMm:camera?.sensorHeightMm??null,
    originalWidth:geo.originalWidth,originalHeight:geo.originalHeight,exportedWidth:out.width,exportedHeight:out.height,
    horizontalFovDeg:g.horizontalFovDeg,verticalFovDeg:g.verticalFovDeg,geometry:geo,
    captureTimeOriginal:showTime?stamp(c.original):null,captureTimeCorrected:showTime?stamp(c.corrected):null,
    captureTimeExported:!showTime||!policy.exif||ctx.jsonOnly?null:stamp(policy.time==='corrected'?c.corrected:c.original),
    clockOffsetSeconds:showTime&&c.original?c.seconds:null,utcOffsetOverride:showTime&&c.original?zoneString(c.zone):null,
    captureInstantUtc:showTime&&c.utcMs!=null?new Date(c.utcMs).toISOString():null,
    latitude:gps?.latitude??null,longitude:gps?.longitude??null,altitudeM:gps?.altitudeM??null,
    gpsTime:showTime?gps?.gpsTime??null:null,gpsSource:gps?.source??null,gpsAccuracyM:gps?.accuracyM??null,
    gpsEstimated:gps?.source?(gps.estimated??(gps.processingMethod==='MANUAL'?true:null)):null,
    gpsDatum:gps?.datum??null,gpsProcessingMethod:gps?.processingMethod??null,
    dop:gps?.dop??null,hdop:gps?.hdop??null,vdop:gps?.vdop??null,pdop:gps?.pdop??null,
    speedMps:gps?.speedMps??null,courseDeg:gps?.courseDeg??null,courseReference:gps?.courseRef??null,track,
    azimuthDeg:policy.gps?m.azimuth??null:null,azimuthReference:policy.gps?m.azimuthRef??null:null,
    pitchDeg:showCamera?m.pitch??null:null,rollDeg:showCamera?m.roll??null:null,cameraHeightM:null,
    groupId:link?.groupId??null,referencePhotoId:link?.referencePhotoId??null,
    associationStatus:link?.associationStatus??(p.association?.status==='excluded'?'excluded':null),sources
  };
}

export function manifest(photos,context,settings){
  const policy=policyFor(settings.metadata),{groups,membership}=activeGroups(photos);
  const cameras=new Map();
  if(policy.camera)for(const p of photos){
    const id=cameraId(p.meta);
    if(id!=='unknown'&&!cameras.has(id))cameras.set(id,cameraRecord(p.meta,context.project));
  }
  const header={schemaVersion,projectId:context.project.id};
  return {...context,policy,header,groups,membership,cameras:Array.from(cameras.values()),jsonOnly:!!settings.jsonOnly,
    metadata:{...header,imagesWritten:!settings.jsonOnly,photoCount:photos.length,
      processing:settings.neutral?'neutral':'edited',format:settings.format,
      timeMode:policy.time,geolocationIncluded:policy.gps,
      trackIncluded:!!(policy.gps&&settings.track&&context.tracks.length)}};
}

// Yield UTF-8 in small segments. A directory/ZIP sink can write and discard
// each segment. The portable build uses Blob parts when no file handle exists.
export async function* jsonChunks(header,key,rows,encode,signal,progress){
  let buffer=JSON.stringify(header).slice(0,-1)+',\n"'+key+'":[\n';
  for(let i=0;i<rows.length;i++){
    signal?.throwIfAborted();
    buffer+=(i?',\n':'')+JSON.stringify(encode?encode(rows[i],i):rows[i]);
    if(buffer.length>131072){
      yield buffer;buffer='';
    }
    if(i%192===191){progress?.((i+1)/rows.length);await tick();}
  }
  signal?.throwIfAborted();
  yield buffer+'\n]}\n';
  progress?.(1);
}
export async function jsonBlob(iterable){
  const parts=[];
  for await(const chunk of iterable)parts.push(chunk);
  return new Blob(parts,{type:'application/json'});
}
export function metadataChunks(ctx,items,results,signal,progress){
  return jsonChunks(ctx.metadata,'photos',items,(p,i)=>photoRecord(p,results[i],ctx),signal,progress);
}
