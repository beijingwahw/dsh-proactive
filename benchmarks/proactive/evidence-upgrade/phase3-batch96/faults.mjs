import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ReleaseReviewRuntime} from '../../../../src/runtime/release-review-runtime.ts';
import {OperationLedger} from '../../../../src/runtime/operation-ledger.ts';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'grant-faults-'));
const dbFile=path.join(root,'test.sqlite');
const config={catalogRoot:root,calibrateThrough:Date.UTC(2025,0,1)};
const hash=x=>createHash('sha256').update(x).digest('hex');
const start=Date.UTC(2024,0,7), week=7*86400000;
fs.mkdirSync(path.join(root,'offers'));
fs.mkdirSync(path.join(root,'members'));
function publish(at) {
  const raw=JSON.stringify({name:'client',version:'1.0.0',dependencies:{lib:'^1.0.0'}});
  const ref={name:'client',version:'1.0.0',digest:hash(raw)};
  const file=path.join(root,'members',ref.digest+'.json');
  fs.writeFileSync(file,raw);
  fs.writeFileSync(path.join(root,'offers',hash(JSON.stringify(['tenant','lib',at]))+'.json'),
    JSON.stringify({schema:'release-offer.v1',tenant:'tenant',provider:'lib',at,upstream:'2.0.0',candidates:[ref]}));
  return file;
}
const call=(r,at)=>r.run('tenant','lib',at);
let db;
try {
  const firstFile=publish(start);
  let snapshot;
  const failedLedger=new OperationLedger({persist:s=>{
    if(s.records.at(-1).state==='goal-verified') throw Error('injected checkpoint failure');
    snapshot=structuredClone(s);
  }});
  const r=call(new ReleaseReviewRuntime(config,dbFile,failedLedger),start);
  assert.equal(r.projection,'pending');
  assert.equal(r.goal.status,'excluded');
  assert.equal(r.net,.75);
  assert.equal(snapshot.records[0].state,'in-flight');
  db=new DatabaseSync(dbFile);
  const count=()=>db.prepare('SELECT count(*) AS n FROM grants').get().n;
  assert.equal(count(),1);
  fs.unlinkSync(firstFile);
  const recovered=new OperationLedger({persist:s=>{snapshot=structuredClone(s);}});
  recovered.restore(snapshot);
  const runtime=new ReleaseReviewRuntime(config,dbFile,recovered);
  assert.equal(recovered.get(r.operationId).state,'outcome-unknown');
  const replay=call(runtime,start);
  assert.deepEqual(replay,{...r,projection:'recorded'});
  assert.equal(snapshot.records[0].attempts.length,1);
  assert.equal(snapshot.records[0].state,'goal-verified');
  recovered.requestCancellation(r.operationId);
  assert.deepEqual(call(runtime,start),replay);
  const lostProjection=call(new ReleaseReviewRuntime(config,dbFile,new OperationLedger()),start);
  assert.deepEqual(lostProjection,r);
  assert.equal(count(),1);

  const later=start+week;
  publish(later);
  db.exec("CREATE TRIGGER fail_grant BEFORE INSERT ON grants BEGIN SELECT RAISE(ABORT,'fixture rollback'); END");
  assert.throws(()=>call(runtime,later),/fixture rollback/);
  const before=db.prepare('SELECT receipt FROM decisions WHERE at=?').get(later).receipt;
  const interrupted=recovered.list().find(i=>i.id!==r.operationId);
  assert.equal(interrupted.state,'in-flight');
  assert.equal(count(),1);
  db.exec('DROP TRIGGER fail_grant');
  const settled=call(runtime,later);
  const attempts=recovered.get(settled.operationId).attempts;
  assert.equal(settled.operationId,interrupted.id);
  assert.equal(attempts.length,2);
  assert.notEqual(attempts[0].id,attempts[1].id);
  assert.deepEqual(attempts.map(a=>a.state),['not-executed','goal-verified']);
  assert.equal(attempts[1].id,settled.attemptId);
  assert.equal(JSON.stringify(settled.decision),before);
  assert.equal(count(),2);

  const missing=later+week;
  fs.unlinkSync(publish(missing));
  const unavailable=call(runtime,missing);
  assert.equal(unavailable.evidenceKind,'infrastructure-failure');
  assert.equal(unavailable.net,null);
  assert.equal(unavailable.readCost,.25);
  publish(missing);
  assert.deepEqual(call(runtime,missing),unavailable);
  assert.equal(count(),3);
  // Emulate a retained decision from a historical tariff after capture but before purchase.
  // An unresolved grant holds no charge. Settle it using the tariff frozen in that decision.
  const historical=missing+week;
  publish(historical);
  db.exec("CREATE TRIGGER old_tariff BEFORE INSERT ON grants BEGIN SELECT RAISE(ABORT,'fixture stop'); END");
  assert.throws(()=>call(runtime,historical),/fixture stop/);
  const old=JSON.parse(db.prepare('SELECT receipt FROM decisions WHERE at=?').get(historical).receipt);
  old.context.price=.5;
  old.budget.cost=.5;
  db.prepare('UPDATE decisions SET receipt=? WHERE at=?').run(JSON.stringify(old),historical);
  db.exec('DROP TRIGGER old_tariff');
  assert.throws(()=>call(runtime,historical),/current allocation/);
  assert.equal(count(),3);
  old.context.price=.125;
  old.budget.cost=.125;
  db.prepare('UPDATE decisions SET receipt=? WHERE at=?').run(JSON.stringify(old),historical);
  const historicalResult=call(runtime,historical);
  assert.equal(historicalResult.net,.875);
  assert.equal(historicalResult.readCost,.125);
  console.log('passed: post-grant checkpoint loss, restart, cancellation, missing ledger, rollback before charge and unavailable evidence');
} finally {db?.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}
