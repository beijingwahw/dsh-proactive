import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const root = path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch59');
const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const write = (name, data) => fs.writeFileSync(path.join(root, name), JSON.stringify(data, null, 2) + '\n', {flag: 'wx'});
const a = read('mechanism-node22.json'), b = read('mechanism-node24.json');
assert.deepEqual(a, b);
assert.equal(a.results.length, 8);
assert.ok(a.passed && a.results.every(x => x.passed));
assert.equal(a.productionImprovementEstablished, false);
assert.equal(a.paperReproduction, false);
assert.equal(a.llmCalls, 0);
assert.equal(a.businessActions, 0);
const numbers = x => typeof x === 'number' ? 1 : x && typeof x === 'object' ? Object.values(x).reduce((n, v) => n + numbers(v), 0) : 0;
const sources = read('sources.json');
assert.equal(sources.sources.length, 6);
assert.equal(sources.productionSuperiorityEstablished, false);
const baseline = read('baseline.json');
for (const [file, sha256] of Object.entries(baseline.files)) assert.equal(digest(file), sha256, `existing file changed: ${file}`);
let checkedLocalLinks = 0;
for (const file of ['docs/proactive-consultation-value-review-2026-12-06.md', path.join(root, 'README.md')]) {
  const source = fs.readFileSync(file, 'utf8');
  for (const [, target] of source.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^https?:/.test(target)) continue;
    // The two generated reports below do not exist until this validation completes.
    if (target === 'validation-summary.json') continue;
    assert.ok(fs.existsSync(path.resolve(path.dirname(file), target.split('#')[0])), `missing link: ${target}`);
    checkedLocalLinks++;
  }
}
const node22 = 'C:/Users/28646/AppData/Local/Programs/cursor/resources/app/resources/helpers/node.exe';
const oldNodeVersion = execFileSync(node22, ['--version'], {encoding: 'utf8'}).trim();
assert.ok(oldNodeVersion.startsWith('v22.'));
assert.ok(process.version.startsWith('v24.'));
const snapshotFiles = Object.keys(baseline.files).filter(p => /^(src|dist)\//.test(p)).length;
const report = {
  version: 'consultation-review-validation.v1', status: 'research-review-and-independent-mechanisms-complete',
  sources: 6, nodeVersions: [oldNodeVersion, process.version], checksPerRuntime: a.results.length,
  identicalFullReports: true, numericFields: numbers(a), maxAbsoluteDifference: 0,
  existingFilesUnchanged: Object.keys(baseline.files).length, productionSourceAndBuildFilesUnchanged: snapshotFiles,
  checkedLocalLinks, productionChanged: false, dependencyManifestChanged: false,
  sourcePDF: {url: sources.sources.find(s => s.id === 'paid-observations').pdf,
    sha256: digest('.verifier-tmp/paper-review-batch59/gong26i.pdf'), pages: 32},
  artifacts: Object.fromEntries(['sources.json', 'mechanism-node22.json', 'mechanism-node24.json'].map(f => [f, digest(path.join(root, f))])),
  llmCalls: 0, businessActions: 0, policyPromoted: false, productionImprovementEstablished: false,
  typecheckAndBuildRerun: false, fullVerifierRegistryRerun: false,
  limitations: ['Specified finite mechanisms, not paper reproductions.', 'No new native or LLM performance experiment.',
    'No independent confirmation of the dynamic CoRL paper listing.', 'Proposal needs matched-budget chronological validation against an effective cache.']
};
write('validation-summary.json', report);
write('progress.json', {version: 'consultation-review-progress.v1', stage: 'research-delivery-complete',
  overallResearchGoalComplete: false, productionImprovementEstablished: false,
  next: ['Fix measured repeated persistence overhead with independent crash counterexamples.',
    'Add candidate-specific cost forecasts and an effective cache baseline to the existing bounded file-domain planner.',
    'Validate an executor-version-specific consultation predictor only after the simpler controls.']});
console.log(JSON.stringify({checksPerRuntime: a.results.length, numericFields: numbers(a),
  existingFilesUnchanged: Object.keys(baseline.files).length, productionFilesUnchanged: snapshotFiles, checkedLocalLinks}));
