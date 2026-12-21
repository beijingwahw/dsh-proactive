// Run: node --import tsx scripts/verify-inspection-receipt-retries.mjs
import assert from 'node:assert/strict';
import { FileInspectionCache } from '../src/runtime/file-inspection-cache.ts';

const encoded = value => Buffer.from(JSON.stringify({schema:'config.v1',revision:1,value,unit:'ms'})).toString('base64');
const first = {taskId:'first',decisionId:'d1',operationId:'op1',scope:'one',at:10,bytes:encoded(3)};
const next = {...first,taskId:'next',decisionId:'d2',operationId:'op2',at:11};
const caches = ['reuse','bypass'];
for (const mode of caches) {
  const cache = new FileInspectionCache('tenant',['one','two'],{
    version:'file-inspection-cache.v1',mode,maxEntries:1,maxAgeMs:2,
  });
  const source = cache.prepare(first);
  cache.commit(first,source);
  source.source.decisionId='caller-edited-after-commit';
  const receipt = cache.prepare(next);
  assert.equal(receipt.disposition,mode==='reuse'?'hit':'miss');
  assert.equal(receipt.source.decisionId,mode==='reuse'?first.decisionId:next.decisionId);
  cache.commit(next,receipt);
  const later = {...first,at:99,operationId:'op3',taskId:'later',decisionId:'d3',bytes:encoded(-1)};
  cache.commit(later,cache.prepare(later));
  const before = cache.snapshot();
  for (const change of [{taskId:'other'},{decisionId:'other'},{scope:'two'},{at:12},{bytes:encoded(-1)}]) {
    assert.throws(() => cache.commit({...next,...change},receipt),/conflicting duplicate observation/,
      'a changed '+Object.keys(change)[0]+' must not relabel a recorded inspection');
    assert.deepEqual(cache.snapshot(),before);
  }
  const reordered = Object.fromEntries(Object.entries(receipt).reverse());
  cache.validate(next,reordered);
  cache.commit(next,reordered);
  assert.throws(() => cache.commit(next,{...receipt,accepted:!receipt.accepted}),/conflicting duplicate/);
  const malformed={...next,bytes:next.bytes+'!'};
  assert.throws(() => cache.commit(malformed,receipt));
  assert.deepEqual(cache.snapshot(),before);
}
console.log('Verified original input and receipt identity, expired-source retry, semantic key ordering and unchanged counters in both cache modes.');
