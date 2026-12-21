import {planJointInspection} from '../../../../src/runtime/file-inspection-joint.ts';
import {InspectionTrial} from './trial.ts';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const examples = [[[7,14,6,6],[1,9,22,1]],[[3,23,3,4],[1,5,18,9]]];
const input = examples.map(t => ({ cells:t.map(c=>c.map(x=>x/33)),weights:[.5,.5] }));
const p=planJointInspection(input,2);
const q=planJointInspection(input,1);
assert.deepEqual(p.candidates[p.chosen].actions,[0,2]);
assert.deepEqual(q.candidates[q.chosen].actions,[2,1]);
assert.equal(p.candidates.length,12);
for(const bad of [[],Array(9).fill(input[0]),[undefined],[{...input[0],weights:[.3,.4]}],
  [{...input[0],cells:[[.2,.2,.2,NaN],...input[0].cells.slice(1)]}]]){
  assert.throws(()=>planJointInspection(bad,2));
}
for(const h of [0,3,NaN])assert.throws(()=>planJointInspection(input,h));
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
const trial=new InspectionTrial(prior,'joint',2);
assert.throws(()=>trial.settle([]));
const plan=trial.plan([0,1],0);
assert.throws(()=>trial.plan([0,1],0));
const facts=[0,1].map(chosen=>({chosen,hit:true,inspected:null,draw:0}));
plan.quotes[0].first=1;
for(const bad of [[],[...facts,facts[0]],[facts[0],{...facts[1],inspected:false}],
   [facts[0],{...facts[1],draw:NaN}]])assert.throws(()=>trial.settle(bad));
assert.equal(trial.settle(facts).samples[0].role,0);
assert.throws(()=>trial.settle(facts));
console.log(JSON.stringify({p,q}));
