// Same training prefix. The contents of a queued revision are not needed
// if every possible learning branch expires. A later supported write
// *does* require the original revision, before the next quote.
import {DelayedTrial} from '../../../../src/runtime/file-paired-delayed.ts';
import {TrialMemory} from '../../../../src/runtime/file-paired-trial.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const prior=JSON.parse(readFileSync(new URL('../phase3-batch147/prior.json',import.meta.url)));
for(const evidence of [false,true]){
  const m=new DelayedTrial(prior),eager=new TrialMemory(prior,'trial');
  const calls=[];
  for(let i=0;i<36;i++){
    const p=m.plan(0);
    const a=eager.plan(0);
    assert.equal(p.rank,a.rank);
    const role=i<32?0:evidence?1:0;
    const value=650;
    const coin=i===31?0:2**48-1;
    const q=eager.condition(role,value,coin).quote;
    if(i===31)assert.ok(q.read&&q.branches.every(x=>x.rank===q.preferred));
    eager.advance(q?.read?660:null);
    const r=m.settle({index:i,decision:'action-'+i,operation:'op-'+i,role,value,coin},request=>{
      assert.ok(evidence&&i===34);
      assert.deepEqual(request,{index:31,decision:'action-31',operation:'op-31',role:1});
      calls.push(request);
      return {...request,value:660};
    });
    if(i===31)assert.equal(r.deferred,true);
    if(i===35){
      assert.equal(calls.length,Number(evidence));
      assert.deepEqual(r.state.mass,eager.checkpoint().mass);
      assert.equal(r.reads,Number(evidence));
      assert.equal(r.released,Number(!evidence));
    }
  }
}
console.log('No early access, original evidence identity, expiry and support passed.');

// This path had two disclosures at 47 under expiry-only scheduling.
import {gunzipSync} from 'node:zlib';
const saved=JSON.parse(gunzipSync(readFileSync(new URL('./traces/752bd26898f725bb-trial.json.gz',import.meta.url))));
const paced=new DelayedTrial(prior);
const actual=[];
for(let i=0;i<=47;i++){
  const w=saved.windows[i],a=JSON.parse(w.receipt),x=JSON.parse(w.intent);
  assert.equal(paced.plan(a.draw??0).rank,a.rank);
  let n=0;
  paced.settle({index:i,role:x.fact.role,value:x.fact.value,coin:a.observationDraw,
    decision:x.source.decisionId,operation:x.source.operationId},req=>{
    assert.equal(++n,1);
    actual.push([i,req.index]);
    return {...req,value:saved.windows[req.index].result.disclosure.value};
  });
}
assert.deepEqual(actual.slice(-2),[[46,43],[47,47]]);
