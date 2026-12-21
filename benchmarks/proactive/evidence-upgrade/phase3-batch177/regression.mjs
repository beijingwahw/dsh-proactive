import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {forecastInspection} from '../../../../src/runtime/file-inspection-horizon.ts';
import {TransitionMemory} from '../../../../src/runtime/file-inspection-transition.ts';
const cases=JSON.parse(readFileSync(new URL('counter.json',import.meta.url)));
const q=[.2,.1,.6,.1];
const prior={cells:[q],chains:[[q,q,q,q]]};
const state=new TransitionMemory(prior.cells,prior.chains);
const before=state.snapshot();
for(const {seq,expected} of cases){
  const {risk,future}=expected;
  const result=forecastInspection(seq,prior,state,risk,future);
  for(const [field,v] of Object.entries(expected)){
    if(typeof v==='boolean')assert.equal(result[field],v);
    else assert.ok(Math.abs(result[field]-v)<1e-9,field+' '+result[field]+' vs '+v);
  }
  assert.equal(result.total>1e-10,expected.total>1e-10);
}
assert.deepEqual(state.snapshot(),before);
const quote=(seq,risk=1,future=true)=>forecastInspection(seq,prior,state,risk,future);
assert.throws(()=>quote([0]));
assert.throws(()=>quote([],2));
assert.throws(()=>quote([1],0,1));
assert.throws(()=>quote(Array(94).fill(1)));
assert.throws(()=>quote(Array(96).fill(1),1,false));
assert.ok(Number.isFinite(quote(Array(93).fill(3)).total));
assert.ok(Number.isFinite(quote(Array(95).fill(3),1,false).total));
console.log('Synthetic rollout and horizon counterexamples verified.');
