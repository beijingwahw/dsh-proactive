import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {InspectionTrial,trialModes} from '../../../../src/runtime/file-inspection-trial.ts';
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
const grid=2**48;
const test=(mode,coin)=>{
  const trial=new InspectionTrial(prior,mode,3);
  const plans=[];
  for(let i=0;i<96;i++){
    const orders=i<32?[i%2,i%2,i%2]:[0,0,0];
    const p=trial.plan(orders,coin);
    const facts=p.quotes.map((q,j)=>{
      const draw=grid/2;
      const actual=i<32?[false,false]:j===0?[false,true]:[false,false];
      const inspected=p.selected===j?actual[q.first]:null;
      const chosen=inspected===false?1-q.first:q.first;
      return {chosen,draw,hit:actual[chosen],inspected};
    });
    if(i===48){
      assert.throws(()=>trial.settle(facts.slice(1)));
      assert.throws(()=>trial.settle([{...facts[0],draw:-1},...facts.slice(1)]));
    }
    const v=trial.settle(facts);
    assert.equal(v.cursor,i+1);
    assert.equal(v.reads,mode==='free'?0:Math.max(0,i-31));
    plans.push(p);
    if(i>=32&&['static','reset','frozen'].includes(mode))assert.deepEqual(p.direct,plans[32].direct);
    if(i>=48&&mode==='frozen')assert.deepEqual(p.reference,plans[32].reference);
  }
  return plans;
};
for(const mode of ['frozen','static','reset',...trialModes.filter(x=>!['frozen','static','reset'].includes(x))])test(mode,0);
const a=test('randomized',grid/2-1),b=test('randomized',grid/2);
let disagreements=0;
for(let i=48;i<96;i++){
  assert.deepEqual(a[i].direct,b[i].direct);
  assert.deepEqual(a[i].quotes,b[i].quotes);
  assert.deepEqual(a[i].reference,b[i].reference);
  assert.equal(a[i].selected,a[i].retain);
  assert.equal(b[i].selected,b[i].mask);
  if(a[i].selected!==b[i].selected)disagreements++;
}
assert.ok(disagreements);
console.log('Verified frozen orders, all controls, noninterference and lottery endpoints',disagreements);
