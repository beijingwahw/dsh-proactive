import fs from 'node:fs';
import assert from 'node:assert/strict';
import {auditOutcomeBatchProbe} from './lib/file-outcome-batch-audit.mjs';
const [root, output] = process.argv.slice(2);
assert.ok(root && output && !fs.existsSync(output));
const report = auditOutcomeBatchProbe(root);
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
console.log(JSON.stringify({runs: report.runs.length, means: report.means, factsUnchanged: true, learningGainClaimed: false}));
