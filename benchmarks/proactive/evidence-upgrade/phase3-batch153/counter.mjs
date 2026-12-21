// Synthetic counterexamples. Keep outcome, preference and actual dispatch distinct.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ScheduleMemory} from '../../../../src/runtime/file-paired-schedule.ts';
import {withConsensusRegimes} from '../../../../src/runtime/file-paired-schedule-prior.ts';
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
const hi=Math.floor(2**48*19/20),lo=Math.floor(2**48/20);
const fail=[1400,1400];
function step(m,i,row,d=2**47){
  const a=m.plan(i<32?i%2:0),x=a.choice?row[a.first]:null;
  const k=a.first^Number(d>=(x!==null&&x>1000?lo:hi));
  const state=m.settle(k,row[k],x,d);
  return {a,k,hit:row[k]<=1000,state};
}
const base=new ScheduleMemory(withConsensusRegimes(prior),'adaptive');
for(let i=0;i<32;i++)step(base,i,fail);
const missed=step(base,32,[1400,980]);
assert.equal(missed.a.action,0);
assert.equal(missed.hit,false);
console.log('B152 edge case: missed recovered right at step 32');
const {RecoveryMemory}=await import('../../../../src/runtime/file-paired-recovery.ts');
for(const mode of ['full','rotate','patrol','baseline']){
  for(const target of [0,1]){
    const model=new RecoveryMemory(prior,mode);
    for(let i=0;i<32;i++)step(model,i,fail);
    const row=fail.slice();
    row[target]=950;
    const first=step(model,32,row);
    if(['full','patrol'].includes(mode)){
      assert.equal(first.hit,true);
      assert.equal(first.state.spent,1);
    }else{
      assert.equal(first.hit,target===0);
      assert.equal(first.state.spent,0);
    }
    assert.equal(first.state.misses,first.hit?0:33);
  }
}
const m=new RecoveryMemory(prior,'full');
for(let i=0;i<96;i++){
  const {a,k,state}=step(m,i,fail,i===33?hi:2**47);
  assert.equal(state.misses,i+1);
  if(i>=32){
    assert.equal(a.choice>0,(i-32)%8===0);
    assert.equal(state.spent,Math.floor((i-32)/8)+1);
    if(i===33)assert.notEqual(a.first,k);
    if(i===34)assert.equal(a.first,1-a.last);
  }
}
assert.throws(()=>m.plan(0));
// Paid pass with tail dispatch and failed actual: one positive observation ends the drought.
const probe=new RecoveryMemory(prior,'full');
for(let i=0;i<32;i++)step(probe,i,fail);
const a=probe.plan(0);
assert.equal(a.choice>0,true);
assert.throws(()=>probe.settle(a.first,1300,null,lo));
assert.throws(()=>probe.settle(a.first,1300,1400,0));
assert.throws(()=>probe.settle(a.first,1300,1300,lo));
const seen=probe.settle(1-a.first,1300,940,hi);
assert.equal(seen.misses,0);
assert.equal(seen.cursor,33);
assert.equal(seen.spent,1);
assert.throws(()=>probe.settle(1-a.first,1300,940,hi));
console.log('Recovery timing, tail dispatch, positive probe, invalid and duplicate feedback passed.');
