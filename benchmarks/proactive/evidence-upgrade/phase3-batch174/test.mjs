import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {planTiming} from '../../../../src/runtime/file-inspection-timing.ts';
import {BoundedTiming} from '../../../../src/runtime/file-inspection-bounded-timing.ts';
const one=z=>[0,1,2,3].map(x=>Number(z===x));
const prior={cells:[one(2),one(2)],chains:[[1,0,1,3].map(one),[2,1,3,0].map(one)],hazard:0,corpus:'a'.repeat(64)};
const history=[{role:0,hit:true,disclosed:false},{role:1,hit:true,disclosed:null}];
const selective=new BoundedTiming(prior);
for (const mode of ['flex','opening']){
  const decision=selective.plan([history],mode);
  assert.equal(decision.certificate.skipped,false);
  assert.deepEqual(decision.plan,planTiming(prior,[history],mode));
  assert.equal(decision.plan.choice,'archive');
}
assert.throws(()=>selective.plan([[]],'flex'));
assert.throws(()=>selective.plan([history],'archive'));
const from=name=>readFileSync(new URL('../phase3-batch172/'+name,import.meta.url));
const model=JSON.parse(from('prior.json'));
const bounded=new BoundedTiming(model);
let skipped=0;
for(let k=0;k<4;k++){
  const t=JSON.parse(gunzipSync(from('traces/'+k+'-random.json.gz')));
  const s=t.cfg.streams.map(()=>[]);
  for(const [i,d] of t.days.entries()){
    if(i>=64&&i%2===0){
      const {plan,certificate}=bounded.plan(s,'flex');
      const exact=planTiming(model,s,'flex');
      assert.equal(certificate.skipped,true);
      assert.ok(certificate.bound>=exact.alternatives.archive-1e-9);
      assert.ok(certificate.margin>0);
      assert.ok(Math.abs(certificate.bound-exact.alternatives.ideal)<1e-9);
      assert.equal(plan.alternatives.archive,null);
      const alternatives={...exact.alternatives,archive:null,ideal:certificate.bound};
      assert.deepEqual(plan,{...exact,alternatives});
      skipped+=certificate.queries;
    }
    d.state.samples.forEach((x,j)=>s[j].push(x));
  }
}
assert.equal(skipped,24592);
console.log('Bounded and exhaustive decisions coincide. Skipped',skipped);
