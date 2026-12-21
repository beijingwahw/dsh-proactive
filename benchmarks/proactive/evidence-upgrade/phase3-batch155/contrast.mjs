import {evaluateInspectionTrial,halfHitRadius} from '../../../../src/runtime/file-inspection-contrast.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const read=k=>JSON.parse(readFileSync(new URL(k+'.json',import.meta.url)));
const {tapes}=read('protocol'),logs=read('logs');
const prior=read('prior');
const context={model:createHash('sha256').update(JSON.stringify([prior.corpus,prior.cells])).digest('hex'),
  streams:read('lineage').eligible.length,firstAt:10000};
const grade=()=>evaluateInspectionTrial(logs,tapes,context);
const {rows,...report}=grade();
console.log(report);
const i=logs.findIndex(r=>r.plan.lottery);
assert.ok(i>=0);
const point=logs[i],snapshot=structuredClone(point);
const bad=[
  r=>delete r.plan.model,
  r=>r.plan.model='a'.repeat(64),
  r=>r.plan.remaining++,
  r=>r.plan.orders[0]=1,
  r=>r.plan.ordering[0].reverse(),
  r=>r.facts[0].key=r.facts[1].key,
  r=>r.facts[0].observedAt+=2000,
  r=>delete r.plan.probabilities,
  r=>r.plan.probabilities.fill(1/r.plan.probabilities.length),
  r=>r.plan.probabilities.fill(0),
  r=>r.plan.coin=(r.plan.coin+2**47)%2**48,
  r=>r.plan.selected=r.plan.selected===r.plan.retain?r.plan.mask:r.plan.retain,
  r=>r.plan.price=0,
  r=>r.facts[0].hit=null,
  r=>r.facts[0].draw=-1,
  r=>r.facts[0].attempt=r.facts[1].attempt,
  r=>r.facts[1].operation=logs[0].facts[0].operation,
  r=>r.plan.index++,
  r=>r.facts.pop(),
  r=>r.plan.mode='continuous',
  r=>r.plan.reference[0].joint[0]+=0.01
];
for(const mutate of bad) {
  logs[i]=structuredClone(snapshot);
  mutate(logs[i]);
  assert.throws(grade);
}
logs[i]=point;
assert.throws(()=>evaluateInspectionTrial(logs.slice(1),tapes,context));
assert.throws(()=>evaluateInspectionTrial(logs,tapes,{...context,model:'e'.repeat(64)}));
assert.throws(()=>evaluateInspectionTrial(logs,tapes,{...context,streams:context.streams+1}));
assert.throws(()=>evaluateInspectionTrial(logs,tapes,{...context,firstAt:0}));
assert.throws(()=>halfHitRadius(193,0));
assert.equal(halfHitRadius(0,0),0);
assert.equal(halfHitRadius(1,0),1);
assert.equal(halfHitRadius(0,1),2);
assert.deepEqual(grade(),{...report,rows});
if(process.argv[2]==='--record')writeFileSync(new URL('estimate.json',import.meta.url),JSON.stringify({...report,rows}),{flag:'wx'});
else assert.deepEqual(read('estimate'),{...report,rows});
console.log('Rejected',bad.length+1,'invalid logs and 3 incorrect experiment contexts.');
