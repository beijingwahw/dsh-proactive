// No alternate outcomes, task values or hidden files. Rebuild the two
// proposals from the original behavior history before using its propensity.
import {InspectionTrial} from '../../../../src/runtime/file-inspection-mixture.ts';
import {evaluateInspectionTrial} from '../../../../src/runtime/file-inspection-contrast.ts';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url)));
const {tapes}=read('protocol'),prior=read('prior'),context={
  model:createHash('sha256').update(JSON.stringify([prior.corpus,prior.cells])).digest('hex'),
  streams:read('lineage').eligible.length,firstAt:10000};
const warmup=read('warmup');
function evaluate(logs){
  const models=tapes.map((t,k)=>{
    const m=new InspectionTrial(prior,'mix-random',context.streams);
    assert.equal(warmup[k].length,48);
    for(const [i,w] of warmup[k].entries()){
      m.plan(w.orders,t[i]);
      m.settle(w.facts);
    }
    return m;
  });
  // Reuse the B156 contrast kernel on the verified pair of quote tables.
  // It calls the first policy "retain". The archived receipt is untouched.
  const projected=logs.map(row=>{
    const {panel:k,index:i,plan:p,facts}=row;
    const actual=models[k].plan(p.orders,tapes[k][i]);
    assert.deepEqual(p,actual);
    models[k].settle(facts);
    const {weights,mixture,proposal,...base}=actual;
    return {...row,plan:{...base,mode:'randomized',version:'inspection-trial.v1',
      retain:proposal,quotes:mixture}};
  });
  const {rows,retain:mix,mask,disagreements,single,double}=evaluateInspectionTrial(projected,tapes,context);
  let variance=0,center=0,low=0,high=0;
  const sequence=rows.map(r=>{
    variance+=r.eligible**2;
    center+=5.25*r.halfHits-r.fee;
    low+=10.5*r.low-r.fee;
    high+=10.5*r.high-r.fee;
    const width=5.25*Math.sqrt((48+variance)*Math.log((1+variance/48)/.05**2));
    // A deterministic zero-width range when all relevant labels are known.
    return {key:r.key,variance,feasible:[low,high],lower:Math.max(low,center-width),upper:Math.min(high,center+width)};
  });
  const {lower,upper,feasible}=sequence.at(-1);
  const supported=[mix,mask].every(x=>x.maximum<=2&&x.ess>=64)&&lower<=upper;
  return {mix,mask,disagreements,single,double,feasible,
    interval:supported?[lower,upper]:null,estimate:supported?center:null,
    verdict:!supported?'unidentified':lower>0?'positive':upper<0?'negative':'inconclusive',sequence};
}
function identify(logs){
  try{return evaluate(logs);}
  catch{return {verdict:'unidentified',interval:null,estimate:null,reason:'invalid or missing randomized receipts'};}
}
const logs=read('logs');
const output=evaluate(logs);
assert.deepEqual(identify(logs),output);
const index=Math.max(0,logs.findIndex(x=>x.plan.lottery));
for(const change of [
  x=>delete x.plan.probabilities,x=>x.plan.probabilities.fill(1/x.plan.probabilities.length),
  x=>x.plan.probabilities.fill(0),x=>x.plan.coin=(x.plan.coin+2**47)%2**48,
  x=>x.plan.weights[0][1]+=0.01,x=>x.plan.mixture[0].joint.reverse().fill(0),
  x=>x.plan.model='foreign',x=>x.facts[0].observedAt+=3000,x=>delete x.facts[0].hit,
  x=>x.facts[0].operation=x.facts[1].operation,x=>x.key=logs[(index+1)%192].key,
]){
  const tampered=structuredClone(logs);
  change(tampered[index]);
  assert.equal(identify(tampered).verdict,'unidentified');
}
for(const subset of [logs.slice(1),logs.slice().reverse(),logs.concat(logs[0])]){
  assert.equal(identify(subset).estimate,null);
}
if(process.argv[2]==='--record')writeFileSync(new URL('estimate.json',import.meta.url),
  JSON.stringify(output,null,2),{flag:'wx'});
else assert.deepEqual(output,read('estimate'));
const {sequence,...report}=output;
console.log(report);
