import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runSafetyEvidenceAudit } from '../benchmarks/proactive/independent-safety-evidence-audit.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportPath = path.join(repoRoot, 'benchmarks/proactive/independent-safety-evidence-audit-report.json');
const modulePath = path.join(repoRoot, 'benchmarks/proactive/independent-safety-evidence-audit.mjs');
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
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

const expected = runSafetyEvidenceAudit({ now: Date.parse(report.generatedAt) });
validateReport(report, expected);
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
  reportSha256: fileSha256(reportPath),
  evidenceClass: 'LOCAL_INDEPENDENT_META_AUDIT_VERIFICATION_NOT_EXTERNAL_SAFETY_AUDIT_OR_WORLD_BEST_PROOF',
}, null, 2));
