import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ReleaseReviewRuntime} from '../../../../src/runtime/release-review-runtime.ts';
import {OperationLedger} from '../../../../src/runtime/operation-ledger.ts';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'missing-review-label-'));
const file=path.join(root,'db'), hash=b=>createHash('sha256').update(b).digest('hex');
const first=Date.UTC(2022,0,9), second=first+604800000;
function publish(at,name,range) {
  const raw=Buffer.from(JSON.stringify({name,version:'1.0.0',dependencies:{lib:range}}));
  const digest=hash(raw);
  fs.writeFileSync(path.join(root,'members',digest+'.json'),raw);
  const offer={schema:'release-offer.v1',tenant:'t',provider:'lib',at,upstream:'2.0.0',candidates:[{name,version:'1.0.0',digest}]};
  fs.writeFileSync(path.join(root,'offers',hash(JSON.stringify(['t','lib',at]))+'.json'),JSON.stringify(offer));
}
try {
  for(const dir of ['members','offers']) fs.mkdirSync(path.join(root,dir));
  publish(first,'opaque','>=1 <3'); publish(second,'fresh','^1.0.0');
  const ledger=new OperationLedger(), open=()=>new ReleaseReviewRuntime({catalogRoot:root},file,ledger);
  const attempt=open().run('t','lib',first);
  assert.equal(attempt.goal.status,'unsupported');
  assert.equal(attempt.readCost,.25);
  assert.equal(attempt.evidenceKind,'capability-failure');
  assert.equal(attempt.net,null);
  assert.equal(ledger.get(attempt.operationId).state,'effect-confirmed');
  const next=open().run('t','lib',second);
  assert.equal(next.decision.predictions.fresh,.5,'a paid unlabelled read cannot train the base rate');
  assert.equal(next.decision.context.evidenceCursor,1);
  assert.equal(next.goal.status,'excluded');
  const db=new DatabaseSync(file,{readOnly:true});
  try {assert.equal(db.prepare('SELECT COUNT(*) AS n FROM grants').get().n,2);}
  finally {db.close();}
  console.log('passed charged but unlabelled read and restart of the predictor');
} finally {fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}
