// Counterexamples and recovery are synthetic mechanism tests, no task credits.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {InspectionTrial} from '../../../../src/runtime/file-inspection-mixture.ts';
import {InspectionExperiment} from './experiment.ts';
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
const grid=2**48;
const coins=Array(96).fill(grid/2);
const cfg={tenantId:'regression',series:'case1',streams:['s'],mode:'mix-random',firstAt:0,
  coinCommitment:createHash('sha256').update(JSON.stringify(coins)).digest('hex')};
const db=new DatabaseSync(':memory:');
const journal=InspectionExperiment.create(db,cfg,prior,coins);
const reopen=()=>InspectionExperiment.open(db,cfg,prior,coins,()=>assert.fail('unexpected read'));
const stale=reopen();
const receipt=journal.plan([0]);
assert.throws(()=>stale.plan([0]),/stale/);
assert.deepEqual(reopen().plan([0]),receipt);
assert.throws(()=>journal.commit(receipt.key),/incomplete/);
assert.deepEqual(reopen().plan([0]),receipt);
assert.throws(()=>InspectionExperiment.open(db,{...cfg,mode:'mix'},prior,coins,()=>{}),/wrong experiment/);
const event=JSON.parse(db.prepare('SELECT payload FROM trial_log WHERE seq=1').get().payload);
event.batch.plan.weights[0].reverse().fill(.9);
db.prepare('UPDATE trial_log SET payload=? WHERE seq=1').run(JSON.stringify(event));
assert.throws(reopen,/changed trial event/);
db.close();

// Even an undisclosed success on a redirected test action may not move future
// prices. Flip that outcome on two otherwise identical histories.
const a=new InspectionTrial(prior,'mix',1),b=new InspectionTrial(prior,'mix',1);
let redirects=0;
for(let i=0;i<96;i++){
  const p=a.plan([0],0),q=b.plan([0],0);
  assert.deepEqual(p,q);
  const first=p.reference[0].first;
  const paid=p.selected===0;
  const hit=i%3===0;
  const draw=grid/2;
  const pair=paid&&!hit;
  const obs={draw,chosen:first^Number(pair),hit:hit||pair&&i%2===0,inspected:paid?hit:null};
  const alt=structuredClone(obs);
  if(i>=48&&pair){alt.hit=!alt.hit;redirects++;}
  assert.throws(()=>a.plan([0],0),/pending/);
  assert.throws(()=>a.settle([{...obs,hit:null}]),/unverified/);
  assert.throws(()=>a.settle([{...obs,chosen:1-obs.chosen}]),/unverified/);
  assert.throws(()=>a.settle([{...obs,inspected:paid?null:true}]),/unverified/);
  // Mutation of a returned plan must never change settlement.
  p.weights[0].fill(0);
  p.quotes[0].joint.fill(0);
  const left=a.settle([obs]),right=b.settle([alt]);
  assert.deepEqual(left.mixtureWeights,right.mixtureWeights);
  assert.equal(left.weights,right.weights);
  assert.equal(left.directWeights,right.directWeights);
  assert.throws(()=>a.settle([obs]),/missing/);
  if(i===32)assert.deepEqual(left.mixtureWeights,[[.5,.5]]);
  if(i>=48&&pair)assert.notEqual(left.samples[0].disclosed,right.samples[0].disclosed);
}
assert.ok(redirects>0);
assert.throws(()=>a.plan([0],0),/invalid trial orders/);
console.log('Checked pending journal and mutation failures, opposite hidden outcomes on',redirects,'test redirects');
