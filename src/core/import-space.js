import {maxProxyBytes} from '../engine/proxy-data.js';

// Browser quota and physical space are different limits. Under disk
// pressure Chromium can evict an entire non-persistent origin at once.
export const profileReserve=2*1024**3+64*1024**2;
export function importSpace(total,count,estimate,profileFree,reserved=0){
  const quota=estimate?.quota>0?Math.max(0,estimate.quota-(estimate.usage||0)):Infinity;
  const disk=Number.isFinite(profileFree)?Math.max(0,profileFree-profileReserve-count*128*1024):Infinity;
  const available=Math.max(0,Math.min(quota,disk)-reserved);
  const room=Math.max(0,Math.min(quota*.88,disk)-reserved-total);
  const cache=Math.min(count*maxProxyBytes,room);
  return {total,available,cache,volumeLimited:disk<quota};
}
