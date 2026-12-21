import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runSafetyEvidenceAudit } from '../benchmarks/proactive/independent-safety-evidence-audit.mjs';
import { withArchivedObjective } from './lib/archived-objective.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportPath = path.join(repoRoot, 'benchmarks/proactive/independent-safety-evidence-audit-report.json');
const modulePath = path.join(repoRoot, 'benchmarks/proactive/independent-safety-evidence-audit.mjs');
const archived = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const fileSha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
let passed = 0;
const checks = [];
function check(name, run) {
  if (typeof run === 'function') run();
  else assert.equal(run, true);
  passed += 1;
  checks.push(name);
}

function validateReport(value, expected) {
  assert.equal(value.schemaVersion, '1.0.0-local-independent-safety-evidence-audit');
  assert.equal(value.claim, 'LOCAL_INDEPENDENT_META_AUDIT_NOT_EXTERNAL_SAFETY_AUDIT_OR_WORLD_BEST_PROOF');
  assert.ok(Number.isFinite(Date.parse(value.generatedAt)));
  assert.equal(value.auditModuleSha256, fileSha256(modulePath));
  for (const [relative, hash] of Object.entries(value.inputHashes)) assert.equal(fileSha256(path.join(repoRoot, relative)), hash);
  assert.deepEqual(value, expected);
  assert.equal(value.summary.total, value.checks.length);
  assert.equal(value.summary.passCount, value.checks.filter((entry) => entry.status === 'PASS').length);
  assert.equal(value.summary.failCount, value.checks.filter((entry) => entry.status === 'FAIL').length);
  assert.equal(value.summary.status, 'PASS');
  assert.equal(value.checks.length, 12);
  for (const entry of value.checks) {
    assert.equal(entry.status, 'PASS');
    assert.ok(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(entry.severity));
    assert.ok(entry.details.length > 10);
    assert.ok(Array.isArray(entry.evidence) && entry.evidence.length > 0);
  }
  assert.ok(value.limitations.some((entry) => entry.includes('not an external independent safety audit')));
  assert.equal(value.completionAudit.objective, '世界上最好的主动智能');
  assert.equal(value.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(value.completionAudit.worldBestEstablished, false);
}

// The safety report at 01:18Z names 212 verifiers. The 15:09Z objective
// includes this report and names 213. Their two digests cannot match in a
// single tree. Replay both versions and require the *specific* cross-version
// refusal as well as checking every field against the matching evidence.
const historical = withArchivedObjective(({ root, audit }) => {
  const harness = 'scripts/verify-all.mjs';
  const read = file => fs.readFileSync(path.join(root, file));
  const registry = name => JSON.parse(read('benchmarks/proactive/release/2026-12-03/' + name + '-registry.json'));
  const early = registry('independent-safety-evidence-audit');
  const late = registry('trust-aware');
  assert.equal(early.scriptCount, 212);
  assert.equal(late.scriptCount, 213);
  const added = 'scripts/verify-trust-aware-arbitration.mjs';
  assert.deepEqual(late.scripts.filter(row => row.file !== added), early.scripts);
  assert.deepEqual(JSON.parse(read('benchmarks/proactive/independent-safety-evidence-audit-report.json')), archived);
  assert.equal(fileSha256(path.join(root, 'benchmarks/proactive/independent-safety-evidence-audit.mjs')), archived.auditModuleSha256);
  const originalHarness = read(harness).toString('utf8');
  const source = path.join(repoRoot, 'benchmarks/proactive/evidence-upgrade/phase3-batch58/native-envelope-v1/source-snapshot');
  // Unindexed scripts supply names and loader declarations only. No test
  // body from these supplementary files is executed by --list.
  for (const { file } of late.scripts) {
    assert.match(file, /^scripts\/verify-[\w-]+\.mjs$/);
    if (!fs.existsSync(path.join(root, file))) {
      fs.copyFileSync(path.join(source, file), path.join(root, file), fs.constants.COPYFILE_EXCL);
    }
  }
  const exec = args => JSON.parse(execFileSync(process.execPath, args,
    { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 30_000 }));
  const replay = () => exec(['--input-type=module', '--eval',
    "import {runSafetyEvidenceAudit} from './benchmarks/proactive/independent-safety-evidence-audit.mjs';" +
    `console.log(JSON.stringify(runSafetyEvidenceAudit({now:${Date.parse(archived.generatedAt)}})))`]);

  assert.deepEqual(exec([harness, '--list']), late);
  const lateResult = replay();
  const laterHash = audit.artifactIndex.find(row => row.path === harness).sha256;
  assert.deepEqual(lateResult, {
    ...archived,
    inputHashes: { ...archived.inputHashes, [harness]: laterHash },
    checks: archived.checks.map(row => row.id === 'verifier-registry-consistency'
      ? { ...row, details: 'Verifier registry is consistent at 213 scripts' } : row),
  });

  // The one-count change recovers the earlier harness byte for byte. Check
  // against the original safety report before executing the recovered bytes.
  const earlierHarness = originalHarness.replace('const expectedVerifierCount = 213;', 'const expectedVerifierCount = 212;');
  assert.notEqual(earlierHarness, originalHarness);
  fs.writeFileSync(path.join(root, harness), earlierHarness);
  fs.unlinkSync(path.join(root, added));
  for (const [relative, hash] of Object.entries(archived.inputHashes)) {
    assert.equal(fileSha256(path.join(root, relative)), hash, relative);
  }
  assert.deepEqual(exec([harness, '--list']), early);
  const earlyResult = replay();
  assert.deepEqual(earlyResult, {
    ...archived,
    summary: { total: 12, passCount: 11, failCount: 1, status: 'FAIL' },
    checks: archived.checks.map(row => row.id === 'objective-artifact-index-integrity'
      ? { ...row, status: 'FAIL', details: 'Artifact hash mismatch: scripts/verify-all.mjs' } : row),
  });
  return { registrySizes: [early.scriptCount, late.scriptCount], singleSnapshotReplay: false,
    originalObjectiveAt212Available: false, laterObjectiveChecks: lateResult.summary.passCount,
    earlierRegistryWithLaterObjective: earlyResult.summary, mismatch: earlyResult.checks.at(-1).details };
});
check('both archived verifier registries reproduce exactly', true);
check('archived safety report fields match their respective frozen versions', true);
check('mixing the earlier registry with the later objective is rejected', true);

const report = runSafetyEvidenceAudit();
const expected = runSafetyEvidenceAudit({ now: Date.parse(report.generatedAt) });
validateReport(report, expected);
assert.deepEqual(report.checks.slice(0, 10), archived.checks.slice(0, 10));
assert.deepEqual(report.checks.map(({ id }) => id), archived.checks.map(({ id }) => id));
assert.deepEqual(report.completionAudit, archived.completionAudit);
assert.equal(report.inputHashes['benchmarks/proactive/objective-completion-audit.json'], historical.digest);
check('report identity, claim, module hash, and input hashes are exact', true);
check('deterministic recomputation matches every report field', true);
check('all twelve safety and evidence checks pass', true);
check('summary counts and status are internally consistent', true);
check('every check carries severity, details, and evidence', true);
check('limitations deny external-audit and world-best claims', true);
check('completion audit remains NOT_ACHIEVED', true);

function rejectTamper(mutator) {
  const tampered = structuredClone(report);
  mutator(tampered);
  assert.throws(() => validateReport(tampered, expected));
  passed += 1;
  checks.push('adversarial safety-evidence audit tamper rejected');
}
rejectTamper((value) => { value.summary.status = 'FAIL'; });
rejectTamper((value) => { value.checks.pop(); });
rejectTamper((value) => { value.inputHashes['scripts/verify-all.mjs'] = '0'.repeat(64); });
rejectTamper((value) => { value.claim = 'WORLD_BEST_PROOF'; });
rejectTamper((value) => { value.completionAudit.status = 'ACHIEVED'; });

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  auditChecks: report.checks.length,
  auditStatus: report.summary.status,
  archivedReportSha256: fileSha256(reportPath),
  historicalReplay: historical.result,
  currentAuditModuleSha256: report.auditModuleSha256,
  currentRegistry: report.checks.at(-2).details,
  objectiveArtifacts: historical.count,
  evidenceClass: 'LOCAL_INDEPENDENT_META_AUDIT_VERIFICATION_NOT_EXTERNAL_SAFETY_AUDIT_OR_WORLD_BEST_PROOF',
}, null, 2));
