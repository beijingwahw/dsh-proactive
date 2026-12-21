// Synthetic mechanism fixtures. Independent values computed by Python enumeration.
import assert from 'node:assert/strict';
import {valueOfProbe} from '../../../../src/runtime/file-paired-direction.ts';
const cells=[[4,1,17,10],[6,1,1,24],[25,4,2,1]].map(c=>c.map(x=>x/32));
const mass=[1/3,1/3,1/3];
const old=valueOfProbe(cells,mass,0,0);
assert.ok(old.gain>0);
console.log('Commitment buys now, gain',old.gain);
const {priceSchedule,ScheduleMemory}=await import('../../../../src/runtime/file-paired-schedule.ts');
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,[x,y].join(' vs '));
const best=priceSchedule(cells,mass,2,true,'adaptive');
assert.equal(best.action,0);
[15.41176123555501,13.783729588826498,15.381084152221677,15.344390228271484]
  .forEach((v,i)=>close(best.options[i].net,v));
assert.deepEqual(best.options[0].branches.map(x=>x.next),[2,0,2,2]);
close(best.reads,0.4557291666666671);
close(priceSchedule(cells,mass,2,true,'early').net,15.381084152221677);
assert.equal(priceSchedule(cells,mass,1,false,'adaptive').reads,0);
assert.throws(()=>priceSchedule(cells,mass,3,true,'adaptive'));
assert.throws(()=>priceSchedule(cells,[.5,.6],2,true,'adaptive'));
// Identical .5 marginals, different price of information.
for(const [q,expected] of [[[.49,.01,.01,.49],0],[[.01,.49,.49,.01],1]]){
  const s=priceSchedule([q],[1],2,true,'adaptive');
  close(s.reads,expected);
  close(s.hits,2+expected*.49*.9);
}
const p={cells,corpus:'e'.repeat(64),hazard:0};
const m=new ScheduleMemory(p,'adaptive');
assert.throws(()=>new ScheduleMemory({...p,hazard:.1},'adaptive'));
assert.throws(()=>m.plan(2));
m.plan(0);
assert.throws(()=>m.settle(1,999,null,0));
assert.throws(()=>m.settle(0,999,999,0));
assert.throws(()=>m.settle(0,NaN,null,0));
assert.equal(m.settle(0,999,null,0).cursor,1);
assert.throws(()=>m.settle(0,999,null,0));
console.log('Passed visible-history timing, joint dependence, quota and dispatch fixtures.');
