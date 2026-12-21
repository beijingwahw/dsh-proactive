// Only compare policies on their common observable prefix. At a divergent
// acquisition the other policy cannot be continued on the behavior log.
import { importanceWeights, tabularPolicy } from '../../../../src/core/off-policy-evaluation.ts';
import { readFileSync,writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
const load=(k,m)=>JSON.parse(gunzipSync(readFileSync(new URL('traces/'+k+'-'+m+'.json.gz',import.meta.url))));
const yes=p=>Array.isArray(p)&&p.length>0&&p.every(x=>x===0||x===1)&&p.reduce((a,b)=>a+b,0)===1;
const panels=[];
for(let k=0;k<4;k++){
  const behavior=load(k,'reconcile'),target=load(k,'unpaid');
  assert.equal(behavior.inputs,target.inputs);
  assert.deepEqual(behavior.cfg.streams,target.cfg.streams);
  let failure=null;
  const n=behavior.cfg.streams.length;
  const bounds=[(-22*n*32-4*33)/10,(83*n*32-4*32)/10];
  let total=0;
  const prefix=[];
  let weight=1;
  for(let i=64;i<96;i++){
    const day=behavior.days[i],ref=target.days[i];
    const {plan,key,previous}=JSON.parse(day.admission);
    const done=day.windows.filter(x=>x.fact.hit).length;
    const reward=(105*done-22*n-4*(1+Number(day.witness!==null)))/10;
    total+=reward;
    if(failure)continue;
    const req=day.request,control=ref.request;
    for(const name of ['index','used','start','limit','remaining','bids','baseline','first','posterior','stop'])
      assert.deepEqual(req[name],control[name]);
    // Unpaid selects stop with probability one even if the larger menu
    // contains several disclosures. No unobserved propensity is imputed.
    assert.deepEqual(req.choices.map(x=>x.question),control.choices.map(x=>x.question));
    const menu=[null,...req.choices.map(x=>x.question.operation)];
    const mu=req.probabilities,pi=menu.map(x=>Number(x===null));
    assert.deepEqual(control.probabilities,pi);
    assert.ok(yes(mu)&&yes(pi));
    assert.equal(mu.length,menu.length);
    const a=menu.indexOf(day.witness?.operation??null);
    assert.equal(mu[a],1);
    const row={index:i,action:a,behavior:mu,target:pi,menu,admission:key,previous,posterior:req.posterior};
    prefix.push(row);
    const trace=()=>importanceWeights([{states:[0,1],actions:[a],rewards:[reward]}],tabularPolicy([pi]),tabularPolicy([mu]));
    if(!mu[0]){
      assert.throws(trace,/target support/);
      failure=i;
      weight=0;
      continue;
    }
    assert.equal(trace()[0].trajectory,1);
    const comparison=JSON.parse(ref.admission).plan;
    for(const name of ['decision','ordering','selected','quotes','readProbabilities'])
      assert.deepEqual(plan[name],comparison[name]);
    const {use:release,...experiment}=plan.authorization,{use:ignored,...controlAuth}=comparison.authorization;
    assert.deepEqual(experiment,controlAuth);
    assert.deepEqual(day.state,ref.state);
  }
  assert.ok(total>=bounds[0]-1e-7&&total<=bounds[1]+1e-7);
  panels.push({panel:k,inputs:behavior.inputs,streams:behavior.cfg.streams,series:behavior.cfg.series,
    firstUnsupported:failure,prefix,weight,returnBounds:bounds,realized:Math.round(10*total)/10});
}
const mass=panels.reduce((s,p)=>s+p.weight,0),squares=panels.reduce((s,p)=>s+p.weight**2,0);
const unsupported=panels.filter(p=>p.firstUnsupported!==null).length;
const report={diagnostic:true,panels,unsupported,weightSum:mass,maxWeight:Math.max(...panels.map(p=>p.weight)),
  empiricalESS:squares===0?null:mass*mass/squares,
  identification:'unidentified',advantage:null,reason:unsupported?'missing action support':'dependent repeats, population support unknown'};
const file=new URL('support.json',import.meta.url);
if(process.argv[2]==='--record')writeFileSync(file,JSON.stringify(report),{flag:'wx'});
else assert.deepEqual(JSON.parse(readFileSync(file)),report);
console.log('First unsupported dates',panels.map(p=>p.firstUnsupported),'empirical ESS',report.empiricalESS,'no OPE estimate');
