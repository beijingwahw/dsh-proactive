// Synthetic tests. Adversarial covariance, exhausted horizon, and recovery.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {TransitionMemory} from '../../../../src/runtime/file-inspection-transition.ts';
import {forecastInspection} from '../../../../src/runtime/file-inspection-horizon.ts';
import {InspectionRollout} from '../../../../src/runtime/file-inspection-rollout.ts';
const prior=JSON.parse(readFileSync(new URL('../phase3-batch172/prior.json',import.meta.url)));
const fresh=()=>new TransitionMemory(prior.cells,prior.chains);
const seq=[...Array(23).fill(3),...Array(35).fill(12),...Array(4).fill(5),...Array(2).fill(10),4];
// Initial ranking and a separate price history are intentional. A risk
// criterion can value information when the raw mean switch effect is negative.
const value=forecastInspection(seq,prior,fresh(),1,true);
assert.ok(value.meanContrast<0 && value.bonus>0 && value.switchProbability>0);
const neutral=forecastInspection(seq,prior,fresh(),0,true);
assert.ok(Math.abs(neutral.bonus-neutral.meanContrast)<1e-9);
const cfg={mode:'prudent',scope:'a'.repeat(64),flips:Array(32).fill(0)};
const history=Array.from({length:64},(_,i)=>({role:i%2,hit:false,disclosed:true}));
const model=new InspectionRollout(prior,history,cfg);
const alt=new InspectionRollout(prior,history,cfg);
for(let i=64;i<96;i++){
  const {plan,key}=model.plan();
  assert.deepEqual(alt.plan(),{plan,key});
  if(i%2){
    assert.equal(plan.rollout.future,i<95);
    if(i===95)assert.equal(plan.rollout.bonus,0);
  }else assert.equal(plan.rollout,null);
  const binding=i.toString(16).padStart(64,'0');
  const chosen=plan.first,inspected=plan.action>=2?false:null;
  const fact={chosen,draw:0,hit:false,inspected};
  model.settle({key,binding,fact});
  alt.settle({binding,fact:{inspected,hit:false,draw:0,chosen},key});
  assert.deepEqual(alt.snapshot(),model.snapshot());
  assert.deepEqual(alt.settle({key,binding,fact}),model.status());
}
assert.equal(model.snapshot().masks.length,96);
assert.throws(()=>model.plan());
assert.throws(()=>InspectionRollout.reopen(prior,history,{...cfg,scope:'b'.repeat(64)},model.snapshot()));
assert.throws(()=>InspectionRollout.reopen(prior,history,{...cfg,mode:'static'},model.snapshot()));
console.log('Checked preference reversal, semantic replay, scope, version, horizon and duplicates.');
