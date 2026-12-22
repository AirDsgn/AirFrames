import {inputUV,transformUV,fullRect,sizeOf} from '../engine/geometry.js';
import {cameraId} from './time.js';

// Active sensor dimensions in millimetres. Do not derive a sensor from a
// 35 mm equivalent or from LibRaw's sensorW/sensorH (those are photosites).
export const profiles=[
  {match:/^(?:RICOH\s+)?GR IV MONOCHROME$/i,width:23.3,height:15.5,monochrome:true},
  {match:/^(?:PENTAX\s+)?K-3 MARK III MONOCHROME$/i,width:23.3,height:15.5,monochrome:true}
];
const valid=n=>Number.isFinite(n)&&n>0&&n<=250;
export function sensorFor(meta,project){
  const id=cameraId(meta),manual=project?.survey?.sensors?.[id];
  const profile=profiles.find(p=>p.match.test(meta?.model?.trim().replace(/\s+/g,' ')));
  const monochrome=manual?.monochrome??meta?.monochrome??profile?.monochrome??null;
  if(valid(manual?.width)&&valid(manual?.height))
    return {width:manual.width,height:manual.height,source:'manual',monochrome};
  if(profile)return {width:profile.width,height:profile.height,source:'profile',monochrome};
  // Focal-plane resolution can refer to a scaled image or a preview. Offer
  // it as a hint, but require confirmation before using it for camera rays.
  return {width:null,height:null,source:null,monochrome};
}
const degrees=rad=>rad*180/Math.PI;
const round=v=>Number.isFinite(v)?Math.round(v*1e6)/1e6:null;
function angle(a,b){
  const dot=a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  return round(degrees(Math.acos(Math.max(-1,Math.min(1,dot/(Math.hypot(...a)*Math.hypot(...b)))))));
}
export function geometryFor(meta,crop,project,output=sizeOf(meta,crop)){
  const sensor=sensorFor(meta,project);
  const tag=meta.sourceOrientation??meta.orientation??1;
  const turned=tag>=5;
  const nativeWidth=turned?meta.height:meta.width,nativeHeight=turned?meta.width:meta.height;
  const mapping=transformUV(meta,crop,fullRect(),tag);
  const zoom=Math.max(1,meta.digitalZoom||1);
  const geo={
    originalWidth:nativeWidth,originalHeight:nativeHeight,
    displayWidth:meta.width,displayHeight:meta.height,
    orientationOriginal:meta.sourceOrientation??null,orientationOutput:1,
    crop:{x:crop.x,y:crop.y,width:crop.w,height:crop.h,aspect:crop.aspect},
    rotationDeg:crop.turn*90,straightenDeg:crop.angle,mirrorX:!!crop.flipX,mirrorY:!!crop.flipY,
    digitalZoomRatio:meta.digitalZoom??null,outputToSensorUV:mapping,
    fieldModel:null,focalPixelsX:null,focalPixelsY:null,principalPointPx:null,
    activeWidthMm:null,activeHeightMm:null
  };
  const result={sensor,geometry:geo,horizontalFovDeg:null,verticalFovDeg:null,equivalentMm:meta.equivalent??null};
  if(!sensor.width||!sensor.height||!(meta.focal>0))return result;
  let sw=sensor.width/zoom,sh=sensor.height/zoom;
  // A crop set in the camera is applied before the crop in the editor.
  // Ignore small discrepancies between quoted sensor sizes and pixel ratios.
  const ratio=nativeWidth/nativeHeight;
  if(Math.abs(ratio/(sw/sh)-1)>.015){
    sw=Math.min(sw,sh*ratio);sh=Math.min(sh,sw/ratio);
    geo.aspectAssumption='centered-active-area';
  }
  const focal=meta.focal;
  const ray=(u,v)=>{
    const [x,y]=inputUV(meta,crop,u,v,tag);
    return [(x-.5)*sw,(y-.5)*sh,focal];
  };
  result.horizontalFovDeg=angle(ray(0,.5),ray(1,.5));
  result.verticalFovDeg=angle(ray(.5,0),ray(.5,1));
  if(!result.equivalentMm)result.equivalentMm=round(focal*Math.hypot(36,24)/Math.hypot(sw,sh));
  // Invert the affine UV transform for a principal point that may lie outside
  // an asymmetric crop. Focal lengths in pixels are initial estimates only.
  const [a,b,,c,d,,tx,ty]=mapping,det=a*d-b*c;
  const x=.5-tx,y=.5-ty;
  Object.assign(geo,{fieldModel:'rectilinear-estimate',activeWidthMm:round(sw),activeHeightMm:round(sh),
    focalPixelsX:round(focal*output.w/Math.hypot(a*sw,b*sh)),focalPixelsY:round(focal*output.h/Math.hypot(c*sw,d*sh)),
    principalPointPx:[round(output.w*(d*x-c*y)/det),round(output.h*(a*y-b*x)/det)]});
  return result;
}
