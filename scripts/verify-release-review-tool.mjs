import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openReviewHost} from '../benchmarks/proactive/evidence-upgrade/phase3-batch96/cordis-host.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'cordis-review-'));
const catalogRoot=path.join(root,'catalog'),dataDir=path.join(root,'data');
const hash=b=>createHash('sha256').update(b).digest('hex');
const first=Date.parse('2024-01-07T00:00:00Z'),week=7*86400000;
for(const sub of ['offers','members'])fs.mkdirSync(path.join(catalogRoot,sub),{recursive:true});
function offer(tenant,at,upstream,defs){
  const candidates=defs.map(([name,version,range])=>{
    const raw=Buffer.from(JSON.stringify({name,version,dependencies:{lib:range}}));
    const digest=hash(raw);
    fs.writeFileSync(path.join(catalogRoot,'members',digest+'.json'),raw);
    return {name,version,digest};
  });
  const doc={schema:'release-offer.v1',tenant,provider:'lib',at,upstream,candidates};
  const file=path.join(catalogRoot,'offers',hash(JSON.stringify([tenant,'lib',at]))+'.json');
  fs.writeFileSync(file,JSON.stringify(doc));
  return {file,candidates};
}
function open(enabled) {
  return openReviewHost({dataDir, catalogRoot:enabled ? catalogRoot : undefined, calibrateThrough:first+2*week});
}
function original(tenant, at, ack) {
  const db=new DatabaseSync(path.join(dataDir,'release-review-v1.sqlite'),{readOnly:true});
  try {
    const row=db.prepare('SELECT receipt FROM decisions WHERE at=? AND tenant=? AND provider=?').get(at,tenant,'lib');
    assert.ok(row);assert.equal(hash(row.receipt),ack.digest);
    return JSON.parse(row.receipt);
  } finally { db.close(); }
}
let app;
try {
  app=await open(false);
  assert.equal(app.tools.get('review_release'),undefined);await app.dispose();
  app=await open(true);
  assert.ok(app.tools.get('review_release'),'host-enabled release review must be registered');
  await assert.rejects(app.invoke(null,first));await assert.rejects(app.invoke('other',first));
  for(let i=0;i<3;i++){
    offer('one',first+i*week,'1.1.0',[['client','1.0.'+i,'^1.0.0']]);
    if (i===0) await assert.rejects(app.invoke('one',first,'lib',0));
    const a=await app.invoke('one',first+i*week);
    assert.equal(a.declarationStatus,'allowed');assert.ok(!('net' in a));
  }
  const at=first+3*week;
  const current=offer('one',at,'2.0.0',[['client','1.0.3','^1.0.0']]);
  await app.dispose();app=await open(true);
  const a=await app.invoke('one',at);
  const decision=original('one',at,a);
  assert.equal(decision.predictions.client,2/3);
  assert.equal(decision.behaviorProbabilities.client,1);
  assert.equal(a.declarationStatus,'excluded');assert.equal(a.projection,'recorded');
  assert.ok(decision.id.startsWith('decision.'));
  assert.equal(decision.context.candidates[0].digest,current.candidates[0].digest);
  fs.unlinkSync(current.file);fs.unlinkSync(path.join(catalogRoot,'members',current.candidates[0].digest+'.json'));
  const repeated=await app.invoke('one',at);
  assert.deepEqual(repeated,a);
  await app.dispose();app=await open(true);
  assert.deepEqual(await app.invoke('one',at),a);
  offer('other',at,'2.0.0',[['client','1.0.3','^2.0.0']]);
  const other=await app.invoke('other',at);
  assert.equal(other.declarationStatus,'allowed');assert.equal(original('other',at,other).predictions.client,.5);
  assert.notEqual(other.digest,a.digest);
  const bad=offer('one',at+week,'2.0.0',[['client','1.0.4','^1.0.0']]);
  fs.writeFileSync(path.join(catalogRoot,'members',bad.candidates[0].digest+'.json'),'{}');
  const failed=await app.invoke('one',at+week);
  assert.equal(failed.evidenceKind,'capability-failure');assert.equal(failed.declarationStatus,null);assert.ok(!('net' in failed));
  assert.equal(original('one',at+week,failed).budget.cost,.25);assert.deepEqual(await app.invoke('one',at+week),failed);
  console.log('passed: opt-in Cordis entry, tenant boundary, original predictions, verified fresh bytes, charged failure and restart deduplication');
} finally {
  try{await app?.dispose();}finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}
}

execFileSync(process.execPath,['--import','tsx',fileURLToPath(new URL('../benchmarks/proactive/evidence-upgrade/phase3-batch96/faults.mjs',import.meta.url))],{stdio:'inherit'});
