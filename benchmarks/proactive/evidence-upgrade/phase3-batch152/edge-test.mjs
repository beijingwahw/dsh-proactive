// Post-hoc mechanism test. Identical training observations and action tapes.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ScheduleMemory} from '../../../../src/runtime/file-paired-schedule.ts';
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
function simulate(model,training,after){
  const mem=new ScheduleMemory(model,'adaptive');
  const steps=[];
  for(let i=0;i<96;i++){
    const a=mem.plan(i<32?i%2:0);
    const row=i<32?training:after;
    const inspected=a.choice?row[a.first]:null;
    const k=a.first^Number(inspected!==null&&inspected>1000);
    mem.settle(k,row[k],inspected,2**47);
    if(i>=32)steps.push({hit:row[k]<=1000,paid:!!a.choice,q:a.joint,first:a.first});
  }
  return {reads:steps.filter(x=>x.paid).length,hits:steps.filter(x=>x.hit).length,
    q:steps[0].q,firstHit:steps.findIndex(x=>x.hit)};
}
const fail=[1200,1200],pass=[900,900];
const old=simulate(prior,fail,fail);
assert.equal(old.hits,0);
assert.equal(old.reads,16);
assert.ok(old.q[0]<=.625+1e-12);
console.log('Observed floor in B149 prior',old);
const {withConsensusRegimes}=await import('../../../../src/runtime/file-paired-schedule-prior.ts');
const p=withConsensusRegimes(prior);
assert.equal(p.cells.length,104);
assert.throws(()=>withConsensusRegimes(p));
assert.throws(()=>withConsensusRegimes({...prior,hazard:.01}));
for(const both of [fail,pass]) {
  const result=simulate(p,both,both);
  assert.equal(result.reads,0);
  assert.equal(result.hits,both===pass?64:0);
}
for(const row of [[1200,900],[900,1200]]){
  const base=simulate(prior,fail,row),expanded=simulate(p,fail,row);
  console.log('After switch',row,{base,expanded});
  assert.equal(base.hits,64);
  assert.equal(expanded.hits,row[0]>1000?63:64);
  assert.equal(expanded.firstHit,row[0]>1000?1:0);
}
