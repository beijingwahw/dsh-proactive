import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {ReleaseReviewRuntime} from '../../../../src/runtime/release-review-runtime.ts';
import {OperationLedger} from '../../../../src/runtime/operation-ledger.ts';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'release-policy-migration-'));
const file=path.join(root,'copy.sqlite'), hash=b=>createHash('sha256').update(b).digest('hex');
const archived=name=>gunzipSync(fs.readFileSync(new URL('./before-label-repair/evidence/'+name,import.meta.url)));
try {
  fs.writeFileSync(file,archived('ledger.sqlite.gz'));
  const acks=archived('acks.jsonl.gz').toString('utf8').trimEnd().split('\n').map(JSON.parse);
  const target=acks.find(a=>a.provider==='vite' && a.ack.declarationStatus==='unsupported');
  assert.ok(target);
  const db=new DatabaseSync(file);
  try {
    // Construct the original prefix on this temporary copy only. No post-cutoff decisions exist on restart.
    db.prepare('DELETE FROM grants WHERE decision IN (SELECT id FROM decisions WHERE provider!=? OR at>?)').run('vite',target.at);
    db.prepare('DELETE FROM decisions WHERE provider!=? OR at>?').run('vite',target.at);
    const before=db.prepare('SELECT receipt FROM decisions WHERE at=?').get(target.at);
    const count=db.prepare('SELECT count(*) AS n FROM grants').get().n;
    const cfg={catalogRoot:root,reviewBudget:{periodWeeks:8,maxReads:2,allocation:'arrival'}};
    const runtime=new ReleaseReviewRuntime(cfg,file,new OperationLedger());
    const replay=runtime.run('replication','vite',target.at);
    assert.equal(hash(JSON.stringify(replay.decision)),target.ack.digest);
    assert.equal(replay.evidenceKind,target.ack.evidenceKind);
    assert.equal(replay.goal.status,target.ack.declarationStatus);
    assert.equal(replay.projection,'pending','the missing old outer ledger cannot be invented');
    assert.equal(db.prepare('SELECT count(*) AS n FROM grants').get().n,count);
    const visible=acks.filter(a=>a.provider==='vite' && a.at<=target.at && ['allowed','excluded','absent'].includes(a.ack.declarationStatus));
    const next=target.at+604800000;
    const raw=Buffer.from(JSON.stringify({name:'fresh-client',version:'1.0.0',dependencies:{vite:'^1.0.0'}}));
    for (const sub of ['members','offers']) fs.mkdirSync(path.join(root,sub));
    fs.writeFileSync(path.join(root,'members',hash(raw)+'.json'),raw);
    const offer={schema:'release-offer.v1',tenant:'replication',provider:'vite',at:next,upstream:'2.0.0',
      candidates:[{name:'fresh-client',version:'1.0.0',digest:hash(raw)}]};
    fs.writeFileSync(path.join(root,'offers',hash(JSON.stringify(['replication','vite',next]))+'.json'),JSON.stringify(offer));
    const newDecision=runtime.run('replication','vite',next).decision;
    assert.equal(newDecision.policyVersion,'transported-release-review.v2/range/credits.v1/arrival');
    assert.equal(newDecision.predictions['fresh-client'],(1+visible.filter(a=>a.ack.declarationStatus==='excluded').length)/(2+visible.length));
    assert.equal(db.prepare('SELECT receipt FROM decisions WHERE at=?').get(target.at).receipt,before.receipt);
  } finally {db.close();}
  console.log('passed old paid receipts and immutable predictions across the change in label eligibility');
} finally {fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}
