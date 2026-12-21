import {strict as assert} from 'node:assert';
import {planTiming,resolveTiming,reserveValue} from '../../../../src/runtime/file-inspection-timing.ts';
const one=z=>[0,1,2,3].map(x=>Number(z===x));
const prior={cells:[one(2),one(2)],chains:[[1,0,1,3].map(one),[2,1,3,0].map(one)],hazard:0,corpus:'a'.repeat(64)};
const history=[{role:0,hit:true,disclosed:false},{role:1,hit:true,disclosed:null}];
const candidate=planTiming(prior,[history],'opening');
assert.equal(candidate.choice,'archive');
assert.throws(()=>resolveTiming(prior,[history],candidate,null));
for(const hit of [false,true]){
  const answer={...candidate.request,hit};
  assert.throws(()=>resolveTiming(prior,[history],candidate,{...answer,role:1}));
  const r=resolveTiming(prior,[history],candidate,answer);
  assert.equal(r.streams[0][1].disclosed,hit);
  assert.equal(history[1].disclosed,null);
  assert.equal(r.actions[0],0);
  assert.deepEqual(r.laws[0][0],one(hit?2:1));
  assert.throws(()=>resolveTiming(prior,r.streams,candidate,answer));
}
const t=one(0).map(x=>[0,x/2,x/2,0]);
const v=reserveValue([t]);
assert.ok(Math.abs(v.value-5.175)<1e-10);
assert.throws(()=>reserveValue([]));
assert.throws(()=>reserveValue(Array(9).fill(t)));
assert.throws(()=>reserveValue([[[NaN]]]));
console.log('Archive-dependent dispatch, reservation, and invalid answers checked.');
