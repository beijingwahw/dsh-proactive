import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ReleaseReviewRuntime} from '../../../../src/runtime/release-review-runtime.ts';
import {OperationLedger} from '../../../../src/runtime/operation-ledger.ts';

const directory = fs.mkdtempSync(path.join(os.tmpdir(),'review-pin-'));
const db = path.join(directory,'review.sqlite');
const first = Date.UTC(1970,0,4)+320*8*604800000;
const sha = v=>createHash('sha256').update(v).digest('hex');
function offer(tenant,i,decl) {
  const at = first+i*604800000, version = '5.0.'+(2*i+1);
  const raw = Buffer.from(JSON.stringify({name:'client',version,dependencies:{lib:decl??version}}));
  const digest = sha(raw);
  fs.writeFileSync(path.join(directory,'members',digest+'.json'),raw);
  fs.writeFileSync(path.join(directory,'offers',sha(JSON.stringify([tenant,'lib',at]))+'.json'),JSON.stringify({
    schema:'release-offer.v1',tenant,provider:'lib',at,upstream:'5.0.'+(2*i+2),candidates:[{name:'client',version,digest}]}));
  return at;
}
const ledger = new OperationLedger();
const runtime = (allocation,ops=ledger)=>new ReleaseReviewRuntime({catalogRoot:directory,reviewBudget:{periodWeeks:8,maxReads:2,allocation}},db,ops);
try {
  for (const sub of ['offers','members']) fs.mkdirSync(path.join(directory,sub));
  const one = offer('one',0);
  const old = runtime('delivery-lag-probe').run('one','lib',one);
  assert.equal(old.goal.status,'excluded');
  assert.ok(!Object.hasOwn(old.decision.context,'pin'));
  const next = runtime('delivery-pin').run('one','lib',offer('one',1,'^5.0.0'));
  assert.equal(next.decision.chosenModel,'client');
  assert.deepEqual(next.decision.context.pin.candidates.client.sources,[[old.decision.id,true]]);
  assert.equal(next.goal.status,'allowed');
  assert.equal(next.net,-.25);
  assert.equal(ledger.get(next.operationId).state,'effect-confirmed');
  assert.deepEqual(runtime('delivery-lag').run('one','lib',one).decision,old.decision);
  const failed = new OperationLedger();
  failed.get = ()=>{throw Error('injected before grant');};
  const origin = offer('two',0);
  assert.throws(()=>runtime('delivery-pin-probe',failed).run('two','lib',origin),/injected before grant/);
  const inspect = new DatabaseSync(db,{readOnly:true});
  let pending;
  try {
    pending = inspect.prepare("SELECT id FROM decisions WHERE tenant='two'").get().id;
    assert.equal(inspect.prepare('SELECT COUNT(*) AS n FROM grants WHERE decision=?').get(pending).n,0);
  } finally {inspect.close();}
  const later = runtime('delivery-pin-probe').run('two','lib',offer('two',8));
  assert.equal(later.decision.context.allocation.available,2);
  assert.deepEqual(later.decision.context.pin.candidates.client.sources,[]);
  assert.equal(later.decision.context.discovery.firstChoices.client,pending);
  assert.equal(later.decision.chosenModel,'@skip');
  assert.equal(runtime('delivery-pin-probe').run('two','lib',origin).decision.id,pending);
  console.log('passed old paid sources, fresh contrary verdict, tenant separation and pending commitment after restart');
} finally {fs.rmSync(directory,{recursive:true,force:true,maxRetries:3});}
