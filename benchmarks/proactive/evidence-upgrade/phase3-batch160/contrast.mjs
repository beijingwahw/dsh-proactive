import {InspectionTrial} from '../../../../src/runtime/file-inspection-expiry.ts';
import {evaluateInspectionTrial,halfHitRadius} from '../../../../src/runtime/file-inspection-contrast.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const read=k=>JSON.parse(readFileSync(new URL(k+'.json',import.meta.url)));
const {tapes}=read('protocol'),logs=read('logs');
const prior=read('prior');
const context={model:createHash('sha256').update(JSON.stringify([prior.corpus,prior.cells])).digest('hex'),
  streams:read('lineage').eligible.length,firstAt:10000};
const warmup=read('warmup');
function grade(settings=context){
  // Re-establish the adaptive collection context before projecting the test
  // receipts onto the original two-arm kernel. No unchosen values enter.
  const models=warmup.map((days,panel)=>{
    assert.equal(days.length,48);
    const model=new InspectionTrial(prior,'expiry-random',context.streams);
    for(const [i,x] of days.entries()){
      assert.deepEqual(model.plan(x.orders,tapes[panel][i]),x.plan);
      model.settle(x.facts);
    }
    return model;
  });
  const projected=logs.map(row=>{
    const {plan,panel,index,facts}=row;
    assert.deepEqual(models[panel].plan(plan.orders,tapes[panel][index]),plan);
    models[panel].settle(facts);
    const {design,greedy,paired,raw,limit,survival,alpha,disagreements,...rest}=plan;
    return {...row,plan:{...rest,version:'inspection-trial.v1',mode:'randomized'}};
  });
  return evaluateInspectionTrial(projected,tapes,settings);
}
const {rows,...report}=grade();
console.log('expiry vs expiry-mask',report);
const i=Math.max(0,logs.findIndex(r=>r.plan.lottery));
const point=logs[i],snapshot=structuredClone(point);
const bad=[
  r=>delete r.plan.model,
  r=>r.plan.survival[0]+=0.1,
  r=>r.plan.alpha[0]=null,
  r=>r.plan.disagreements++,
  r=>r.plan.paired[0].joint.fill(.25),
  r=>r.plan.model='a'.repeat(64),
  r=>r.plan.remaining++,
  r=>r.plan.orders[0]=1,
  r=>r.plan.ordering[0].reverse(),
  r=>r.facts[0].key=r.facts[0].attempt,
  r=>r.facts[0].observedAt+=2000,
  r=>delete r.plan.probabilities,
  r=>r.plan.probabilities.fill(1/r.plan.probabilities.length),
  r=>r.plan.probabilities.fill(0),
  r=>r.plan.coin=(r.plan.coin+2**47)%2**48,
  r=>r.plan.selected=r.plan.selected===null?0:null,
  r=>r.plan.price=0,
  r=>r.facts[0].hit=null,
  r=>r.facts[0].draw=-1,
  r=>r.facts[0].attempt=r.facts[0].action,
  r=>r.facts[0].operation=logs[(i+1)%192].facts[0].operation,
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
assert.throws(()=>grade({...context,model:'e'.repeat(64)}));
assert.throws(()=>grade({...context,streams:context.streams+1}));
assert.throws(()=>grade({...context,firstAt:0}));
assert.throws(()=>halfHitRadius(193,0));
assert.equal(halfHitRadius(0,0),0);
assert.equal(halfHitRadius(1,0),1);
assert.equal(halfHitRadius(0,1),2);
const early=warmup[0][32].plan;
const law=early.probabilities;
early.probabilities=null;
assert.throws(grade);
early.probabilities=law;
const moving=early.design[0].moving;
early.design[0].moving=moving+1;
assert.throws(grade);
early.design[0].moving=moving;
assert.deepEqual(grade(),{...report,rows});
if(process.argv[2]==='--record')writeFileSync(new URL('estimate.json',import.meta.url),JSON.stringify({...report,rows}),{flag:'wx'});
else assert.deepEqual(read('estimate'),{...report,rows});
console.log('Rejected',bad.length+3,'invalid logs and 3 incorrect experiment contexts.');
