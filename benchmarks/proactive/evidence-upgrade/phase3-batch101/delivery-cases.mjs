import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ReleaseReviewRuntime} from '../../../../src/runtime/release-review-runtime.ts';
import {OperationLedger} from '../../../../src/runtime/operation-ledger.ts';
import {applyDeliveryForecast} from '../../../../src/runtime/release-review-delivery.ts';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'review-deliverability-'));
const week=604800000, first=Date.UTC(1970,0,4)+8*week*330, sha=b=>createHash('sha256').update(b).digest('hex');
const ledger=new OperationLedger();
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-12,`${a} != ${b}`);
function publish(i,items,tenant='one') {
  const at=first+i*week, candidates=[];
  for(const [name,range] of items) {
    const version='1.0.'+i,raw=Buffer.from(JSON.stringify({name,version,dependencies:{lib:range}})),digest=sha(raw);
    if(range!=='unavailable') fs.writeFileSync(path.join(root,'members',digest+'.json'),range==='bad-bytes'?'{}':raw);
    candidates.push({name,version,digest});
  }
  const doc={schema:'release-offer.v1',tenant,provider:'lib',upstream:'2.0.0',at,candidates};
  fs.writeFileSync(path.join(root,'offers',sha(JSON.stringify([tenant,'lib',at]))+'.json'),JSON.stringify(doc));
}
const call=(i,allocation='delivery',tenant='one')=>new ReleaseReviewRuntime({catalogRoot:root,calibrateThrough:first+2*week,
  reviewBudget:{periodWeeks:8,maxReads:8,allocation}},path.join(root,'data.sqlite'),ledger).run(tenant,'lib',first+i*week);
try {
  for(const sub of ['offers','members']) fs.mkdirSync(path.join(root,sub));
  for(const [i,range] of ['>=1 <3','unavailable','^1.0.0'].entries()) publish(i,[['a',range]]);
  const old=call(0,'opportunity'); // An incompatible prior forecast still owns its purchase credit.
  const missing=call(1); const model=missing.decision.context.delivery;
  close(model.retrieval.probability,10/11);
  close(model.candidates.a.probability,3/5);
  close(model.candidates.a.conditionalHit,.5);
  assert.equal(missing.evidenceKind,'infrastructure-failure');
  assert.equal(missing.decision.context.allocation.reserved,1);
  assert.equal(missing.decision.context.allocation.sampleWeeks,0);
  assert.deepEqual(missing.decision.context.allocation.excludedBids,[old.decision.id]);
  const hit=call(2);
  assert.equal(hit.goal.status,'excluded');
  close(hit.decision.context.delivery.retrieval.probability,10/12);
  close(hit.decision.context.delivery.candidates.a.probability,3/5);
  publish(3,[['a','^1.0.0'],['b','bad-bytes']]);
  const next=call(3);
  assert.equal(next.decision.chosenModel,'b');
  close(next.decision.predictions.b,(11/13)*.75*(2/3));
  close(next.decision.predictions.a,(11/13)*(4/6)*(2/3));
  assert.deepEqual(next.decision.context.delivery.candidates.a.sources,[old.decision.id,hit.decision.id]);
  assert.equal(next.evidenceKind,'capability-failure');
  assert.deepEqual(call(3).decision,next.decision);
  publish(4,[['b','^1.0.0']]); const later=call(4);
  close(later.decision.context.delivery.candidates.b.probability,3/5);
  close(later.decision.context.delivery.retrieval.probability,12/14);
  publish(0,[['a','^1.0.0']],'other');
  const independent=call(0,'delivery','other');
  assert.equal(independent.decision.context.delivery.retrieval.sources.length,0);
  close(independent.decision.predictions.a,.9*.75*.5);
  publish(5,[['b','^1.0.0']]);const prior=call(5,'delivery-prior');
  close(prior.decision.context.delivery.candidates.b.probability,.75);
  assert.deepEqual(prior.decision.context.delivery.retrieval.sources,[]);
  // Interleaved candidates have separate adjudication histories and a shared bounded retrieval history.
  const observed=Array.from({length:72},(_,i)=>({receipt:'r'+i,consumer:i%2?'y':'x',
    retrieved:i%4!==0,adjudicable:i%4!==0 && i%5!==0}));
  const rolling={chosen:'@skip',reason:'price',predictions:{x:.5,y:.5,'@skip':0}};
  const s=applyDeliveryForecast(rolling,['x','y'],observed,true,true,.25);
  assert.deepEqual(s.retrieval.sources,Array.from({length:32},(_,i)=>'r'+(40+i)));
  close(s.retrieval.probability,33/42);
  assert.deepEqual(s.candidates.x.sources,Array.from({length:16},(_,i)=>'r'+(10+4*i)));
  assert.deepEqual(s.candidates.y.sources,Array.from({length:16},(_,i)=>'r'+(41+2*i)));
  close(s.candidates.x.probability,15/20);
  console.log('passed stage-specific labels, independent candidates and tenants, old bids, restart and fixed priors');
} finally {fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}
