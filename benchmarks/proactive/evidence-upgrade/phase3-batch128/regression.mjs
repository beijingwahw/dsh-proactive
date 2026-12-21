import assert from 'node:assert/strict';
import {FILE_ACTION_GRID as grid} from '../../../../src/runtime/file-action-sampling.ts';
import {probeEstimate} from '../../../../src/runtime/file-paired-probe.ts';
import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {sample} from '../phase3-batch125/counter.mjs';

const H=Math.floor(.95*grid)/grid,L=Math.floor(.05*grid)/grid;
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,[a,b].join(' / '));
const p=.625;
// A fair-coin estimator applied after biased sampling predicts a nonzero
// contrast on two equally successful targets.
const wrong=[0,1].reduce((v,j)=>v+(j?1-p:p)*H*
  probeEstimate(0,j,j?[null,true]:[true,null]).contrast,0);
near(wrong,.11875);
console.log('naive contrast when both succeed',wrong);
const {estimateValue,chooseValue}=await import('../../../../src/runtime/file-paired-value.ts');
let worst=0;
for(const prob of [.375,.5,.625])for(const pref of [0,1]){
  for(const truth of [[false,false],[true,false],[false,true],[true,true]]){
    let mean=0,variance=0;
    const delta=Number(truth[pref])-Number(truth[1-pref]);
    for(const j of [0,1])for(const both of [false,true]){
      const same=truth[j]?H:L;
      const chance=(j===pref?prob:1-prob)*(both?1-same:same);
      const labels=truth.map((y,i)=>i===j||both?y:null);
      const e=estimateValue(pref,j,prob,labels);
      near(e.expectedHits,e.contrast*(2*H-1));
      near(e.logicalDelta,e.expectedHits*10.5);
      mean+=chance*e.contrast;
      variance+=chance*(e.contrast-delta)**2;
    }
    near(mean,delta);
    worst=Math.max(worst,variance);
  }
}
assert.ok(worst>.39&&worst<.41);
assert.throws(()=>estimateValue(0,0,.6,[true,null]));
assert.throws(()=>estimateValue(0,0,.5,[null,true]));
// Equal immediate rewards, only the second order improves future decisions.
// Conditional next hit is .95 for that order and .5 for the other.
const joint=[.25,.25,.25,.25];
const model=(role,labels)=>role===1?[0,1,0,0]:joint;
const trial=chooseValue('value',0,joint,0,model);
near(trial.options[0].now,trial.options[1].now);
near(trial.options[0].next,.5);
near(trial.options[1].next,H);
near(trial.options[1].net-trial.options[0].net,10.5*(H-.5));
assert.equal(trial.threshold,3*grid/8);
assert.equal(chooseValue('value',3*grid/8,joint,0,model).first,1);
assert.equal(chooseValue('reverse',0,joint,0,model).threshold,5*grid/8);
assert.equal(chooseValue('value',0,joint,0,()=>joint).threshold,grid/2);
const cfg={mode:'value',rule:'paired-value.v1',scopes:['s0','s1'],tenantId:'a',series:'trial',
  firstAt:10000,coins:Array(16).fill(grid-1)};
assert.throws(()=>new PairedFileStream({...cfg,coins:Array(16).fill(grid)}));
assert.throws(()=>new PairedFileStream({...cfg,coins:[]}));
const stream=new PairedFileStream(cfg);
for(let i=0;i<33;i++){
  const a=stream.plan(10000+i*3000);
  if(i===32){
    assert.equal(a.ordered[0],'s1');
    assert.ok(a.probabilities['inspect:s0']>0);
    assert.equal(a.probabilities.none,0);
    assert.equal(a.probabilities['inspect:s0']+a.probabilities['inspect:s1'],1);
    const before=stream.snapshot();
    const altered=structuredClone(a);
    altered.value.options[0].next=.123;
    assert.throws(()=>stream.settle(altered,null));
    assert.deepEqual(stream.snapshot(),before);
  }
  const d=await sample(i,[500,1500],a.ordered,a.enable);
  const out=stream.settle(a,d);
  if(i===32)assert.ok(out.valueEvidence.pair);
}
assert.equal(stream.plan(109000).enable,false);
console.log({worst});
