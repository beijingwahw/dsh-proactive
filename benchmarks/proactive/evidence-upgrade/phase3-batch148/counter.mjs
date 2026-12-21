import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TrialMemory,writeVerdict} from '../../../../src/runtime/file-paired-trial.ts';
const prior=JSON.parse(readFileSync(new URL('../phase3-batch147/prior.json',import.meta.url)));

// In B147, a label could survive forever even if the only new observations
// concerned the other role. It must now expire without supporting evidence.
function example(observed,hit){
  const m=new TrialMemory(prior,'trial');
  let bought;
  for(let i=0;i<36;i++){
    const plan=m.plan(i%2);
    const role=i<32?0:observed;
    const x=i<32?(i%2?1050:950):(hit?680:1510);
    const offer=m.condition(role,x,0);
    if(i===31){
      assert.equal(offer.quote.read,true);
      bought=offer.quote.other;
    }
    if(i===35)return {bought,plan,verdict:offer.verdict};
    m.advance(offer.quote?.read?660:null);
  }
}
const unsupported=example(0,true);
assert.equal(unsupported.bought,1);
assert.equal(unsupported.verdict.support,0);
assert.equal(unsupported.verdict.accept,false);
assert.equal(example(1,true).verdict.accept,true);
assert.equal(example(1,false).verdict.accept,false);
assert.equal(writeVerdict('trial',31,1,1,1,0).accept,false);
assert.equal(writeVerdict('trial',31,1,2,1,0).accept,false);
assert.equal(writeVerdict('trial',31,1,2,.5,.02).accept,true);
assert.throws(()=>writeVerdict('trial',31,1,2,NaN,0));
console.log('Unseen role, weak support, reversal and later reinforcement passed.');

// Prevent a no-support write on the exact B147 failure prefix. Both
// branches receive the same actual labels, and no invented off-path label.
import {gunzipSync} from 'node:zlib';
import {DriftLearner} from '../../../../src/runtime/file-paired-drift.ts';
const raw=JSON.parse(gunzipSync(readFileSync(new URL('../phase3-batch147/traces/a66fb4695d6f500e-full.json.gz',import.meta.url))));
const old=raw.windows[43].result;
assert.equal(old.offer.quote.read,true);
const chosen=old.offer.quote.branches.find(b=>b.symbol===(old.disclosure.value<=800?0:old.disclosure.value<=1000?1:old.disclosure.value<=1250?2:3));
assert.equal(old.offer.quote.rank,chosen.rank);
const m=new TrialMemory(prior,'trial'),free=new DriftLearner(prior,'free');
for(let i=0;i<36;i++){
  const p=m.plan(i%2);
  const frozen=m.forkAction();
  free.plan(i%2);
  const v=i%2?1050:950;
  p.forecasts.write[0]=99;
  const r=m.condition(0,v,i===31?0:2**48-1);
  assert.deepEqual(frozen.condition(0,v,i===31?0:2**48-1),r);
  free.condition(0,v,0);
  if(i===31){
    assert.ok(r.quote.read);
    r.quote.read=false;
    assert.throws(()=>m.advance(null));
    assert.throws(()=>m.advance(-1));
  }
  m.advance(i===31?710:null);
  free.advance(null);
  if(i===35)assert.deepEqual(m.checkpoint().mass,free.checkpoint().mass);
}
assert.throws(()=>m.advance(null));
console.log('Archive prefix, isolation and exact restoration after an unsupported write passed.');
