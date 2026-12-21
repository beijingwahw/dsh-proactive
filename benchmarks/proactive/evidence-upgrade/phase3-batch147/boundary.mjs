// Purely synthetic noninterference and recovery checks. Exclude from scores.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DriftLearner} from '../../../../src/runtime/file-paired-drift.ts';
import {DriftHost} from '../../../../src/runtime/file-paired-drift-host.ts';

const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
for(const f of [p=>p.prior.reverse()&&p.prior.pop(),p=>p.emissions[0][0]=.99,
  p=>p.hazards[3]=-.5,p=>p.levels.reverse(),p=>p.prior[0]=null]){
  const p=structuredClone(prior);f(p);
  assert.throws(()=>new DriftLearner(p,'full'),/invalid drift prior/);
}
function path(mode,other,first,flip){
  const p=structuredClone(prior),l=new DriftLearner(p,mode);
  p.emissions[0][0]=1;
  const receipts=[];
  for(let i=0;i<32;i++){
    const a=l.plan(i%2);
    assert.throws(()=>l.plan(1));
    const q=l.condition(flip,i===31?first:(i%2?1050:950),0);
    const before=structuredClone(q);
    if(q){
      q.read=!q.read;
      q.branches[0].rank=7;
    }
    receipts.push({a,before});
    if(!before?.read)assert.throws(()=>l.advance(other));
    l.advance(before?.read?other:null);
  }
  const c=l.checkpoint(); c.mass[0][0]=77;
  assert.notEqual(l.checkpoint().mass[0][0],77);
  return {receipts,decision:l.plan(0)};
}
const a=path('full',730,1050,0),b=path('full',1800,1050,0);
assert.deepEqual(a.receipts,b.receipts);
assert.equal(a.receipts[31].before.read,true);
assert.notEqual(a.decision.rank,b.decision.rank);
const left=path('free',730,1050,0),right=path('free',1800,1050,0);
assert.deepEqual(left,right);
const mirrored=path('full',730,1050,1);
assert.equal(a.decision.rank,1-mirrored.decision.rank);
assert.ok(Math.abs(mirrored.receipts[31].before.net-a.receipts[31].before.net)<1e-10);
const cfg={tenantId:'one',series:'fixture',firstAt:10000,mode:'full'};
const host=new DriftHost(cfg,prior);
const receipt=host.plan(10000,1);
receipt.ordered.reverse();
assert.deepEqual(host.plan(10000,0).ordered,['s1','s0']);
assert.throws(()=>host.plan(13000,0),/stale/);
assert.throws(()=>host.settle(receipt,{}),/unbound/);
console.log('Synthetic only: disclosure isolation, role symmetry, frozen receipt and parameter checks passed.');
