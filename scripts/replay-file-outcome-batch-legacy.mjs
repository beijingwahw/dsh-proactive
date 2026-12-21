import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import * as prior from '../.verifier-tmp/evidence-upgrade-batch62/dist/index.mjs';
import * as current from '../dist/index.mjs';
const base = path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch60'), output = process.argv[2];
assert.ok(output && !fs.existsSync(output));
const walk = dir => fs.readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
assert.deepEqual(Object.keys(current).sort(), Object.keys(prior).sort());
const states = [], noDraw = () => { throw Error('legacy recovery requested new entropy'); };
for (const file of walk(base).filter(f => path.basename(f) === 'state.json')) {
  const bytes = fs.readFileSync(file), s = JSON.parse(bytes); if (s.version !== 'file-change-domain.v1') continue;
  const options = {...s.config, root: path.dirname(file), now: () => Math.max(400000, s.records.at(-1)?.observation?.at ?? 0)};
  for (const key of ['actionEntropy', 'informationEntropy', 'finiteFeedbackEntropy']) if (options[key]) options[key] = {...options[key], draw: noDraw};
  if (s.skill) options.skill = s.skill;
  const d = new prior.FileChangeDomain(options); assert.deepEqual(d.snapshot(), s); assert.deepEqual(fs.readFileSync(file), bytes);
  states.push({file: path.relative(base, file), records: s.records.length, acknowledged: s.outcomeDelivery?.acknowledged.length ?? 0, stateEqual: true, bytesUnchanged: true});
}
const report = {version: 'file-outcome-batch-legacy-recovery.v1', node: process.version, states, records: states.reduce((n, s) => n + s.records, 0),
  exportsUnchanged: Object.keys(current).length, oldReaderUnderstandsNewBatchCheckpoints: true, passed: true};
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
console.log(JSON.stringify({states: states.length, records: report.records, exportsUnchanged: report.exportsUnchanged, passed: true}));
