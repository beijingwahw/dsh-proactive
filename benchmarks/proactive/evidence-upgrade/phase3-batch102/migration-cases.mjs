import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {OperationLedger} from '../../../../src/runtime/operation-ledger.ts';
import {ReleaseReviewRuntime} from '../../../../src/runtime/release-review-runtime.ts';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'scope-receipts-'));
const hash=b=>createHash('sha256').update(b).digest('hex'), week=604800000;
const first=Date.UTC(1970,0,4)+330*8*week, file=path.join(root,'review.sqlite');
const ledger=new OperationLedger();
const runtime=mode=>new ReleaseReviewRuntime({catalogRoot:root,calibrateThrough:first+week,
  reviewBudget:{periodWeeks:8,maxReads:8,allocation:mode}},file,ledger);
function offer(i,tenant,consumerVersion,upstream,range) {
  const at=first+i*week, raw=Buffer.from(JSON.stringify({name:'client',version:consumerVersion,dependencies:{lib:range}}));
  const member=path.join(root,'members',hash(raw)+'.json');fs.writeFileSync(member,raw);
  const ref={name:'client',version:consumerVersion,digest:hash(raw)};
  fs.writeFileSync(path.join(root,'offers',hash(JSON.stringify([tenant,'lib',at]))+'.json'),
    JSON.stringify({schema:'release-offer.v1',tenant,provider:'lib',at,upstream,candidates:[ref]}));
  return member;
}
try {
  for(const name of ['members','offers']) fs.mkdirSync(path.join(root,name));
  const a=offer(0,'one','7.1.0','7.1.0','^7.0.0');
  const b=offer(1,'one','8.0.0','8.0.0','^8.0.0');
  const next=offer(2,'one','7.2.0','8.0.1','^8.0.0');
  const old=runtime('delivery');
  const r7=old.run('one','lib',first),r8=old.run('one','lib',first+week);
  assert.ok(!('scope' in r7.decision.context));
  for(const member of [a,b]) fs.unlinkSync(member);
  const current=runtime('delivery-major');
  const result=current.run('one','lib',first+2*week);
  assert.equal(result.decision.context.scope.sources.client,r7.decision.id);
  assert.equal(result.decision.context.scope.pooledLabels,2);
  assert.equal(result.decision.context.delivery.candidates.client.conditionalHit,2/3);
  assert.equal(result.decision.chosenModel,'client');
  assert.equal(result.goal.status,'allowed');
  assert.equal(result.net,-.25);
  assert.equal(ledger.get(result.operationId).state,'effect-confirmed');
  assert.deepEqual(current.run('one','lib',first).decision,r7.decision);
  assert.deepEqual(current.run('one','lib',first+week).decision,r8.decision);
  fs.unlinkSync(next);
  assert.deepEqual(runtime('delivery-major').run('one','lib',first+2*week).decision,result.decision);
  const db=new DatabaseSync(file,{readOnly:true});
  try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM grants').get().n,3);
    assert.equal(hash(db.prepare('SELECT bytes FROM grants WHERE decision=?').get(result.decision.id).bytes),result.goal.digest);
  } finally {db.close();}
  offer(2,'two','7.2.0','8.0.1','^8.0.0');
  const isolated=current.run('two','lib',first+2*week);
  assert.equal(isolated.decision.context.scope.sources.client,null);
  assert.equal(isolated.decision.context.delivery.candidates.client.conditionalHit,.5);
  console.log('passed prior-version purchase recovery, isolated tenants, immutable receipts and fresh contrary verdict');
} finally {fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}
