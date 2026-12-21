import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {auditOutcomeBatchProbe} from './lib/file-outcome-batch-audit.mjs';
const [location, output] = process.argv.slice(2), root = path.resolve(location);
assert.ok(output && !fs.existsSync(output));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8')), original = fs.readFileSync, results = [];
function test(name, work) { try { work(); results.push({name, passed: true}); } catch (e) { results.push({name, passed: false, error: String(e.stack).slice(0, 1400)}); } }
function overlay(entries, work) {
  const values = new Map(entries.map(([f, x]) => [path.resolve(f), typeof x === 'string' ? x : JSON.stringify(x)]));
  fs.readFileSync = (file, options) => {
    const value = typeof file === 'string' ? values.get(path.resolve(file)) : undefined;
    return value === undefined ? original(file, options) : typeof options === 'string' || options?.encoding ? value : Buffer.from(value);
  };
  try { return work(); } finally { fs.readFileSync = original; }
}
const bad = (name, build) => test(name, () => overlay(build(), () => assert.throws(() => auditOutcomeBatchProbe(root))));
const file = name => path.join(root, 'a', name);
test('original artifacts independently reproduce all outcomes and native costs', () => { const r = auditOutcomeBatchProbe(root); assert.equal(r.runs.length, 6); assert.ok(r.runs.every(r => r.verifiedGoals === 8)); });
bad('missing consumer event is not a completed delivery', () => { const c = read(file('consumer.json')); c.events.pop(); return [[file('consumer.json'), c]]; });
bad('consumer success cannot change a failed physical goal', () => { const c = read(file('consumer.json')); c.goals[0].goalAchieved = true; return [[file('consumer.json'), c]]; });
bad('a forged goal in both snapshots still contradicts the original task', () => { const before = read(file('original.json')), after = read(file('state.json')); before.records[0].verdict.goalAchieved = true; after.records[0].verdict.goalAchieved = true; return [[file('original.json'), before], [file('state.json'), after]]; });
bad('a missing acknowledgement cannot be hidden by an empty queue', () => { const s = read(file('state.json')); s.outcomeDelivery.acknowledged.pop(); return [[file('state.json'), s]]; });
bad('an original forecast cannot be rewritten during acknowledgement', () => { const s = read(file('state.json')); s.records[0].decision.predictions.s0 = .12; return [[file('state.json'), s]]; });
bad('changed physical input fails fixed task reconstruction', () => [[file('input/s0.txt'), 'corrupted']]);
bad('changed artifact is checked against original execution and physical digest', () => { const s = read(file('original.json')); return [[file('artifacts/' + s.records[0].operationId + '.json'), '{}']]; });
bad('reported CPU cannot override the original raw counters', () => { const f = path.join(root, 'a.report.json'), s = read(f); s.measurement.cpuMs = 0; return [[f, s]]; });
bad('completion from a different process cannot claim these costs', () => { const s = read(file('completion.json')); s.pid++; return [[file('completion.json'), s]]; });
bad('empty code manifest is not an original implementation binding', () => { const f = path.join(root, 'protocol.json'), s = read(f); s.sources = {}; return [[f, s]]; });
const report = {version: 'file-outcome-batch-score-faults.v1', results, passed: results.every(r => r.passed), readOnlyOverlays: true};
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'}); console.log(JSON.stringify({checks: results.length, passed: report.passed}));
if (!report.passed) process.exitCode = 1;
