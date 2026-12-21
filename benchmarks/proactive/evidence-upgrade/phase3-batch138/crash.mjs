// Fail the durable commit immediately after a charged miss, then retry. No duplicate
// evidence, no replacement of the native action, no reauthorization on replay.
import assert from 'node:assert/strict';
import {PairedStreamJournal} from '../../../../src/runtime/file-paired-journal.ts';
import {sample} from '../phase3-batch125/counter.mjs';

const cfg={rule:'paired-transfer-price.v1',mode:'transfer',phase:0,scopes:['s0','s1'],tenantId:'paired',series:'fault',
  firstAt:10000,coins:Array.from({length:16},(_,i)=>i%2*2**47)};
const domains=new Map();
let durable, failAfterWrite=false;
function commit(state){
  durable=JSON.parse(JSON.stringify(state));
  if(failAfterWrite)throw Error('ack lost');
}
const load=id=>domains.get(id);
const journal=new PairedStreamJournal(cfg,commit);
let tested=false;
for(let i=0;i<96;i++){
  const at=cfg.firstAt+3000*i;
  const a=journal.plan(at);
  const charge=a.reserve?.accept;
  const values=i<32||charge?[300,1500]:[1500,300];
  const d=await sample(i,values,a.ordered,a.enable,2**47,cfg.tenantId,cfg.series);
  domains.set(a.id,d);
  if(!charge){
    journal.settle(a,d);
    continue;
  }
  assert.ok(!a.enable&&i<95);
  const pending=structuredClone(durable);
  const before=d.snapshot();
  failAfterWrite=true;
  assert.throws(()=>journal.settle(a,d),/ack lost/);
  assert.throws(()=>journal.plan(at+3000));
  failAfterWrite=false;
  const saved=structuredClone(durable);
  const ack=journal.settle(a,d);
  assert.deepEqual(durable,saved);
  assert.deepEqual(ack,saved.rows.at(-1).result);
  assert.equal(ack.sources.length,1);
  assert.equal(saved.model.cursor,i+1);
  assert.deepEqual(ack.labels,[null,false]);
  assert.equal(ack.debit.charge,1);
  assert.equal(ack.debit.after.remaining,3);
  assert.equal(saved.model.reserve.remaining,3);
  const atPending=new PairedStreamJournal(cfg,commit,pending,load);
  assert.deepEqual(atPending.settle(a,d),ack);
  assert.deepEqual(durable,saved);
  const atSettled=new PairedStreamJournal(cfg,commit,saved,load);
  assert.deepEqual(atSettled.settle(a,d),ack);
  assert.deepEqual(d.snapshot(),before);
  const next=journal.plan(at+3000);
  assert.deepEqual(atSettled.plan(at+3000),next);
  assert.deepEqual(atPending.plan(at+3000),next);
  for(const tamper of [
    s=>s.model.reserve.remaining++,
    s=>s.rows[i].admission.reserve.transfer.id='substitute',
    s=>s.rows[i].admission.reserve.transfer.cents++,
    s=>s.rows[i].admission.reserve.transfer.branch^=1,
    s=>s.rows[i].admission.reserve.transfer.support=-1,
    s=>s.rows[i].result.debit.charge=0,
    s=>s.rows[i].admission.reserve.price+=1,
    s=>s.rows[i].admission.reserve.before.remaining=2,
    s=>s.model.retention.states[1][4]+=1,
    s=>s.rows.at(-1).result.retained.likelihoods[0]=100,
    s=>s.rows.at(-1).admission.retention.kernels[0]="replacement",
    s=>s.rows[i].admission.reserve.accept=false,
    s=>s.rows[i].result.retained.probabilities=null
  ]){
    const bad=structuredClone(saved);tamper(bad);
    assert.throws(()=>new PairedStreamJournal(cfg,commit,bad,load));
  }
  tested=true;
  console.log('synthetic switch',i,'ambiguous commit, replay and thirteen corruptions checked');
  break;
}
assert.ok(tested);
