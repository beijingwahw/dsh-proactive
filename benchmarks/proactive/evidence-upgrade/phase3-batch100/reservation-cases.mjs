import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {OperationLedger} from '../../../../src/runtime/operation-ledger.ts';
import {ReleaseReviewRuntime} from '../../../../src/runtime/release-review-runtime.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-credits-'));
const database = path.join(dir,'review.sqlite');
const sha = raw => createHash('sha256').update(raw).digest('hex');
const week = 604800000, epoch = Date.UTC(1970,0,4), start = epoch + 8*week*330;
const budget = {periodWeeks:8,maxReads:1,allocation:'arrival'};
const config = {catalogRoot:dir, reviewBudget:budget};
const open = (options=config, ledger=new OperationLedger()) => new ReleaseReviewRuntime(options,database,ledger);
function offer(tenant, at) {
  const raw = Buffer.from(JSON.stringify({name:'client',version:'1.0.0',dependencies:{lib:'^1.0.0'}}));
  const digest=sha(raw);
  fs.writeFileSync(path.join(dir,'members',digest+'.json'),raw);
  const doc={schema:'release-offer.v1',tenant,at,provider:'lib',upstream:'2.0.0',candidates:[{name:'client',version:'1.0.0',digest}]};
  fs.writeFileSync(path.join(dir,'offers',sha(JSON.stringify([tenant,'lib',at]))+'.json'),JSON.stringify(doc));
}
try {
  for(const sub of ['offers','members']) fs.mkdirSync(path.join(dir,sub));
  for(const tenant of ['a','b','legacy']) for(const at of [start,start+week,start+8*week]) offer(tenant,at);
  const broken = new OperationLedger({persist:()=>{throw Error('reservation checkpoint unavailable');}});
  assert.throws(()=>open(config,broken).run('a','lib',start));
  const db = new DatabaseSync(database,{readOnly:true});
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM decisions').get().n,1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM grants').get().n,0);
    assert.equal(open().run('a','lib',start+week).decision.chosenModel,'@skip','a frozen unfulfilled purchase already owns the only credit');
    assert.equal(open().run('b','lib',start).decision.chosenModel,'client');
    const result=open().run('a','lib',start);
    assert.equal(result.goal.status,'excluded');
    assert.equal(open().run('a','lib',start).decision.id,result.decision.id);
    assert.equal(open().run('a','lib',start+8*week).goal.status,'excluded');
    assert.equal(db.prepare('SELECT count(*) AS n FROM grants').get().n,3);
    assert.equal(open({catalogRoot:dir}).run('legacy','lib',start).decision.chosenModel,'client');
    assert.equal(open().run('legacy','lib',start+week).decision.chosenModel,'@skip');
    assert.throws(()=>open({...config,reviewBudget:{...budget,maxReads:9}}));
  } finally {db.close();}
  console.log('passed unfulfilled reservation, duplicate, tenant isolation, period rollover and pre-upgrade receipts');
} finally {fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});}
