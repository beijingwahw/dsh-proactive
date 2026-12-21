import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runWithExecutionContext } from '../../../../dist/index.mjs';
import { openReviewHost } from '../phase3-batch96/cordis-host.mjs';

const [dataDir, catalogRoot, timestamp, tenant] = process.argv.slice(2);
const at = Number(timestamp);
const app = await openReviewHost({dataDir, catalogRoot, calibrateThrough:at + 7 * 86400000});
const contexts = app.tools.gateway.contexts;
const handle = contexts.issue({scope:'tenant', tenantId:tenant, principal:{kind:'agent', id:'release-operator'},
  capabilities:['tool:invoke:review_release'], budget:{tokens:0,cost:2,wallClockMs:60000},
  expiresAt:Date.now()+60000, audience:'tool-execute', purpose:'review-verification'});
const snapshot = path.join(dataDir,'proactive-state.json');
const rename = fs.renameSync;
let faults = 0;
fs.renameSync = (from, to) => {
  if (to === snapshot) {
    const {records} = JSON.parse(fs.readFileSync(from)).prospectiveMemory.operations;
    if (records.some(r => r.identity.instanceId === 'weekly-review' && r.state === 'tool-completed')) {
      faults++;
      throw new Error('injected post-handler checkpoint failure');
    }
  }
  return rename(from, to);
};
const operation = {instanceId:'weekly-review', occurrence:timestamp};
await assert.rejects(runWithExecutionContext(handle, () => app.tools.invoke('review_release', {provider:'lib', at}, {operation})),
  e => e.code === 'IDEMPOTENCY_UNAVAILABLE' && e.effectCommitted === false);
assert.ok(faults > 0);
// Deliberately skip Cordis shutdown, which would attempt a later clean checkpoint.
process.exit(0);
