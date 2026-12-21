import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ReleaseReviewRuntime} from '../../../../src/runtime/release-review-runtime.ts';
import {OperationLedger} from '../../../../src/runtime/operation-ledger.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(),'paid-lag-'));
const week = 604800000, first = Date.UTC(1970,0,4)+320*8*week;
const digest = data=>createHash('sha256').update(data).digest('hex');
const ledger = new OperationLedger();
function runtime(mode, branch) {
  return new ReleaseReviewRuntime({catalogRoot:root,reviewBudget:{periodWeeks:8,maxReads:2,allocation:mode}},
    path.join(root,branch+'.sqlite'),ledger);
}
function offer(i,tenant,range) {
  const at = first+i*week, version = '7.'+i+'.0';
  const raw = Buffer.from(JSON.stringify({name:'client',version,dependencies:{lib:range}}));
  const sha = digest(raw);
  fs.writeFileSync(path.join(root,'members',sha+'.json'),raw);
  const id = digest(JSON.stringify([tenant,'lib',at]));
  fs.writeFileSync(path.join(root,'offers',id+'.json'),JSON.stringify({schema:'release-offer.v1',tenant,provider:'lib',
    at,upstream:'8.1.0',candidates:[{name:'client',version,digest:sha}]}));
}
try {
  for (const folder of ['members','offers']) fs.mkdirSync(path.join(root,folder));
  for (const [branch,mode] of [['active','delivery-lag-info'],['ordinary','delivery-lag']]) {
    const step = (policy,i)=>runtime(policy,branch).run(branch,'lib',first+i*week);
    for (let i=0;i<=33;i++) offer(i,branch,i<32?'^8.0.0':'^7.0.0');
    const seed = step('delivery-major',0);
    assert.equal(seed.net,-.25);
    for (let i=1;i<32;i++) assert.equal(step('delivery-lag',i).decision.chosenModel,'@skip');
    const paid = step(mode,32);
    assert.deepEqual(paid.decision.context.lag.candidates.client.sources,[seed.decision.id]);
    assert.ok(paid.decision.predictions.client < .25);
    assert.equal(paid.decision.context.allocation.baseChoice,'@skip');
    if (mode === 'delivery-lag-info') {
      assert.equal(paid.decision.context.information.matchedWeeks,24);
      assert.ok(paid.decision.context.information.bonuses.client > .25-paid.decision.predictions.client);
      assert.equal(paid.goal.status,'excluded');
      assert.equal(paid.net,.75);
      assert.equal(ledger.get(paid.operationId).state,'goal-verified');
      const next = step('delivery-lag',33);
      assert.equal(next.decision.context.lag.candidates.client.probability,.5);
      assert.deepEqual(next.decision.context.lag.candidates.client.sources,[seed.decision.id,paid.decision.id]);
      assert.equal(next.net,.75);
      assert.deepEqual(step('delivery-major',32).decision,paid.decision);
    } else {
      assert.equal(paid.decision.chosenModel,'@skip');
      assert.equal(step(mode,33).decision.chosenModel,'@skip');
    }
  }
  console.log('passed native purchase induced by future evidence, confirmed later gain, historical policy migration and immutable replay');
} finally {
  fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
}
