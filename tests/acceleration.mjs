import assert from 'node:assert/strict';
import {profileOf,planBatch,meterPlan,startStats,checkPressure,computeFor,calibrationKey,batchRouter} from '../src/core/acceleration.js';
import {chooseEngine,rememberSample} from '../src/core/dng-benchmark.js';

const intel='ANGLE (Intel, Intel(R) Arc(TM) Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11)';
const machine={renderer:intel,hardware:{ultra155h:true,physicalMiB:15820,freeMiB:7900,threads:22},
  available:true,mode:'auto',threads:8,ram:8,exclusiveEdition:true};
const standard=profileOf({...machine,exclusiveEdition:false});
const target=profileOf(machine);
const dng={format:'DNG',width:6000,height:4000,rawChannels:3};
const plan=(x,mp=24)=>planBatch(x,'export',175,2,mp,true);
const importing=p=>planBatch(p,'import',189,3,0,true);
const key=calibrationKey(target,dng);
assert.equal(target.cores,22);
assert(target.tuned&&target.ultra&&target.arc&&target.compute);
assert(importing(target).gpuIndexEnabled);
assert.equal(importing(target).count,5);
assert.equal(plan(target).count,4);
const meters=Array.from({length:175},()=>({meta:{...dng,raw:true,size:32_250_000}}));
assert.equal(meterPlan(target,meters,2).count,5);
assert(meterPlan(target,meters,2).gpuIndexEnabled);
assert(!meterPlan(target,meters,2).compute);
assert.equal(meterPlan(target,meters,2,true).count,2);
assert.equal(meterPlan(target,meters.slice(0,1),2).count,1);
assert(!meterPlan(target,[{}],2).gpuIndexEnabled);
assert(!meterPlan(profileOf({...machine,mode:'compatible'}),meters,2).gpuIndexEnabled);
for(const change of [{size:72*1024**2},{format:'ARW'},{width:12000},{raw:false},{width:0}]){
  const mixed=[...meters,{meta:{...meters[0].meta,...change}}];
  assert.equal(meterPlan(target,mixed,2).count,2);
  assert(!meterPlan(target,mixed,2).gpuIndexEnabled);
}
assert.equal(plan(standard).count,3);
assert.equal(plan(target,45).count,2);
assert.equal(plan(target,100).compute,false);
assert.equal(planBatch(target,'export',1,2,24,true).count,1);
assert.equal(planBatch(target,'export',175,2,24,true,true).count,1);
assert(!planBatch(target,'export',175,2,24,false).tune);
for(const renderer of ['Apple SwiftShader','ANGLE (Microsoft Basic Render Driver)','WARP','llvmpipe']){
  const sw=profileOf({...machine,renderer,mode:'webgpu'});
  assert(sw.software&&!sw.tuned&&!sw.compute);
  assert.equal(importing(sw).gpuIndexEnabled,false);
}
const compatible=profileOf({...machine,mode:'compatible'});
assert(!plan(compatible).compute&&!importing(compatible).gpuIndexEnabled);
assert.equal(plan(compatible).count,2);
for(const free of [0,600,2000,2770]){
  const low=profileOf({...machine,hardware:{...machine.hardware,freeMiB:free}});
  assert.equal(plan(low).count,1);
  assert(!plan(low).compute);
}
const noFree=profileOf({...machine,hardware:{ultra155h:true,physicalMiB:15820,threads:22}});
assert.equal(plan(noFree).count,1);
assert.equal(plan(noFree).compute,false);
const noApi=profileOf({...machine,available:false});
assert(!plan(noApi).compute);
assert(importing(noApi).gpuIndexEnabled);
assert.equal(chooseEngine(1000,900,true),'webgpu');
assert.equal(chooseEngine(1000,969,true),'compatible');
assert.equal(chooseEngine(1000,500,false),'compatible');
const slow=rememberSample(null,{key,engine:'compatible',cpuMs:800,gpuMs:960,equal:true});
const fast=rememberSample(slow,{key,engine:'webgpu',cpuMs:800,gpuMs:430,equal:true});
assert.equal(fast.length,1);
assert(computeFor(plan(target),target,dng,fast));
assert(!computeFor(plan(target),target,dng,slow));
assert(!computeFor(plan(target),target,{...dng,width:4000,height:6000},slow));
assert(computeFor(plan(target),target,{...dng,width:6020},slow));
assert(!computeFor(plan(target),target,{...dng,format:'ARW'},fast));
assert(!computeFor(plan(target),target,{...dng,rawChannels:1},fast));
assert(!computeFor(plan(target),target,dng,[{...fast[0],equal:false}]));
const other=profileOf({...machine,renderer:'Other renderer',hardware:{}});
assert(!other.tuned&&!computeFor(plan(other),other,dng,fast));
const forced=profileOf({...machine,mode:'webgpu'});
assert(computeFor(plan(forced),forced,dng,slow));
assert(!computeFor(plan(forced),forced,dng,[{...fast[0],equal:false}]));
for(const gpuCost of [320,980]){
  const report=startStats(plan(target)),router=batchRouter(report,target);
  let gpuFrames=0;
  for(let i=0;i<175;i++){
    const gpu=router.request(dng);
    if(gpu)gpuFrames++;
    router.observe(dng,gpu,{cpu:!gpu,gpu:gpu?{verified:!i}:null,
      read:40,prepare:40+(gpu?gpuCost:700)});
  }
  assert.equal(!!report.switched,gpuCost===980);
  if(gpuCost===320)assert.equal(gpuFrames,172);
  else assert(gpuFrames>2&&gpuFrames<10);
}
const stats=startStats(plan(target)),r=batchRouter(stats,target);
r.observe(dng,true,{reason:'lost'});
assert(!r.request(dng));
const pool={count:4,limit(n){this.count=n;}};
globalThis.airDesktop={hardware:async()=>({freeMiB:950})};
stats.checked=-3000;
await checkPressure(stats,pool);
assert.equal(pool.count,1);
assert(stats.limited&&!stats.compute);
const veryLow=startStats(meterPlan(target,meters,2));
globalThis.airDesktop.hardware=async()=>({physicalMiB:15800});
veryLow.checked=-3000;
pool.count=5;
await checkPressure(veryLow,pool);
assert(veryLow.limited&&!veryLow.gpuIndexEnabled&&pool.count===1);
delete globalThis.airDesktop;
console.log('PASS Arc shared memory budget, CPU fallback, sensor calibration and batch selection');
