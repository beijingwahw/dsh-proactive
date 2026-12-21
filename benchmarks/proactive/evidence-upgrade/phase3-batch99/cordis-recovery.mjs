import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runWithExecutionContext } from '../../../../dist/index.mjs';
import { openReviewHost } from '../phase3-batch96/cordis-host.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cordis-review-recovery-'));
const catalogRoot = path.join(root, 'catalog');
const dataDir = path.join(root, 'data');
const first = Date.parse('2024-01-07T00:00:00Z');
const second = first + 7 * 86400000;
const tenant = 'review-team';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const operation = at => ({instanceId:'weekly-review', occurrence:String(at)});
const observation = (id, type) => ({id, type, source:'weekly-catalog', tenantId:tenant, receivedAt:Date.now(), payload:{}});
const host = () => openReviewHost({catalogRoot, dataDir, calibrateThrough:second});
let app, contexts, handle;
function authorize() {
  contexts = app.tools.gateway.contexts;
  handle = contexts.issue({scope:'tenant', tenantId:tenant, principal:{kind:'agent', id:'release-operator'},
    capabilities:['tool:invoke:review_release','tool:invoke:prospective_memory','service:mutate:prospectiveMemory','prospective:issue'],
    budget:{tokens:1000,cost:2,wallClockMs:60000}, expiresAt:Date.now()+60000, audience:'tool-execute', purpose:'review-verification'});
}
const call = (tool, args, opts) => runWithExecutionContext(handle, () => app.tools.invoke(tool, args, opts));
const ordinary = at => call('review_release', {provider:'lib', at}, {operation:operation(at)});
const form = at => call('prospective_memory', {action:'form', proposal:{objective:'Check release ' + at,
  action:{kind:'review_release', parameters:{provider:'lib', at}, operation:operation(at)}, tenantId:tenant, occurrence:'ONCE',
  condition:{kind:'observation', source:'weekly-catalog', tenantId:tenant, type:String(at)},
  observation:observation('form-' + at,'new-release')}});
const enact = at => call('prospective_memory', {action:'enact', observation:observation('due-' + at, String(at))});

const manifests = new Map();
for (const sub of ['offers','members']) fs.mkdirSync(path.join(catalogRoot, sub), {recursive:true});
for (const [index, at] of [first, second].entries()) {
  const raw = Buffer.from(JSON.stringify({name:'client', version:'1.0.' + index, dependencies:{lib:'^1.0.0'}}));
  const digest = hash(raw);
  manifests.set(at, raw);
  fs.writeFileSync(path.join(catalogRoot,'members',digest + '.json'),raw);
  const offer = {schema:'release-offer.v1', tenant, provider:'lib', at, upstream:'2.0.0',
    candidates:[{name:'client',version:'1.0.' + index,digest}]};
  fs.writeFileSync(path.join(catalogRoot,'offers',hash(JSON.stringify([tenant,'lib',at])) + '.json'), JSON.stringify(offer));
}
function inspect() {
  const db = new DatabaseSync(path.join(dataDir, 'release-review-v1.sqlite'), {readOnly:true});
  try {
    const rows = db.prepare('SELECT d.at,d.tenant,d.receipt,g.operation,g.attempt,g.bytes FROM decisions d JOIN grants g ON d.id=g.decision ORDER BY d.at').all();
    assert.deepEqual(rows.map(r => r.at), [first,second]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM decisions').get().n, 2);
    const {records} = JSON.parse(fs.readFileSync(path.join(dataDir,'proactive-state.json'))).prospectiveMemory.operations;
    const outer = records.filter(r => r.identity.instanceId === 'weekly-review');
    assert.equal(outer.length, 2);
    return rows.map(r => {
      const original = JSON.parse(r.receipt);
      assert.equal(r.tenant, tenant);
      assert.equal(original.budget.cost, .25);
      assert.deepEqual(Buffer.from(r.bytes), manifests.get(r.at));
      const grant = records.find(item => item.id === r.operation);
      assert.equal(grant.state, 'goal-verified');
      assert.equal(grant.attempts.length, 1);
      assert.equal(grant.attempts[0].id, r.attempt);
      assert.equal(grant.attempts[0].evidence, hash(r.bytes));
      assert.equal(grant.attempts[0].receiptId, original.id);
      const invocation = outer.find(item => item.identity.occurrence === String(r.at));
      assert.equal(invocation.identity.tenantId, tenant);
      assert.equal(invocation.state, 'tool-completed');
      assert.equal(invocation.attempts.length, 1);
      return {receipt:r.receipt, grantAttempt:r.attempt, outerAttempt:invocation.attempts[0].id};
    });
  } finally { db.close(); }
}
async function verify() {
  const worker = fileURLToPath(new URL('./crash-after-review.mjs', import.meta.url));
  execFileSync(process.execPath, [worker, dataDir, catalogRoot, String(first), tenant], {timeout:30000, stdio:'inherit'});
  const snapshot = () => JSON.parse(fs.readFileSync(path.join(dataDir,'proactive-state.json'))).prospectiveMemory.operations.records;
  const initialOuter = () => snapshot().find(r => r.identity.instanceId === 'weekly-review');
  const beforeRecovery = initialOuter();
  assert.equal(beforeRecovery.state, 'in-flight');
  assert.equal(beforeRecovery.attempts.length, 1);
  const db = new DatabaseSync(path.join(dataDir,'release-review-v1.sqlite'), {readOnly:true});
  try {
    const rows = db.prepare('SELECT bytes FROM grants').all();
    assert.equal(rows.length, 1);
    assert.deepEqual(Buffer.from(rows[0].bytes), manifests.get(first));
  } finally { db.close(); }
  app = await host();
  authorize();
  if (process.argv.includes('--measure-restart')) {
    const recovered = initialOuter();
    let digest, denial;
    try { digest = (await ordinary(first)).digest; } catch (error) { denial = error.code; }
    const store = new DatabaseSync(path.join(dataDir,'release-review-v1.sqlite'), {readOnly:true});
    try {
      const grants = store.prepare('SELECT receipt,bytes,attempt FROM decisions JOIN grants ON decisions.id=grants.decision').all();
      assert.equal(grants.length, 1);
      assert.deepEqual(Buffer.from(grants[0].bytes), manifests.get(first));
      assert.equal(recovered.attempts.length, 1);
      assert.equal(recovered.attempts[0].id, beforeRecovery.attempts[0].id);
      console.log(JSON.stringify({checkpointBefore:beforeRecovery.state, checkpointAfterStartup:recovered.state,
        originalResultRecovered:digest === hash(grants[0].receipt), replayDenial:denial ?? null, grants:grants.length,
        chargedUnits:JSON.parse(grants[0].receipt).budget.cost, originalOuterAttempts:recovered.attempts.length}));
    } finally { store.close(); }
    return;
  }
  assert.equal(initialOuter().state, 'tool-completed');
  assert.equal(initialOuter().attempts[0].id, beforeRecovery.attempts[0].id);
  const one = await ordinary(first);
  const intention = await form(first);
  assert.equal((await enact(first)).kind, 'not-issued');
  await call('prospective_memory', {action:'cancel', intention_id:intention.id, support:observation('cancel-first','resolution')});
  await form(second);
  assert.equal((await enact(second)).kind, 'issued');
  const two = await ordinary(second);
  const before = inspect();
  assert.deepEqual([one.digest,two.digest], before.map(r => hash(r.receipt)));
  contexts.revoke(handle,'restart');
  await app.dispose();
  app = undefined;
  fs.renameSync(catalogRoot, catalogRoot + '.offline');
  fs.mkdirSync(catalogRoot);
  app = await host();
  authorize();
  assert.deepEqual(await ordinary(first), one);
  assert.deepEqual(await ordinary(second), two);
  assert.deepEqual(inspect(), before);
  console.log('passed abrupt post-checkpoint-fault exit, both Cordis entry orders, late cancellation and offline restart: 2 original receipts, 2 grants, 0.50 charged, 0 extra attempts');
}
try {
  await verify();
} finally {
  if (app) { contexts?.revoke(handle, 'done'); await app.dispose(); }
  fs.rmSync(root, {recursive:true, force:true, maxRetries:3});
}
