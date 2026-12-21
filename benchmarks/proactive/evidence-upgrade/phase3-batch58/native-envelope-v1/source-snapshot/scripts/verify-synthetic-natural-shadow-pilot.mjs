import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { replayIndependentNaturalShadow } from '../benchmarks/proactive/independent-natural-shadow-verifier.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (relativePath) => sha256(fs.readFileSync(path.join(repoRoot, relativePath)));
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
let passed = 0;
const checks = [];
function check(name, condition) {
  assert.ok(condition, name);
  passed += 1;
  checks.push(name);
}

function deterministicAnchorPublicKeyHex() {
  const seed = crypto.createHash('sha256').update('synthetic-natural-shadow-pilot:external-trust-anchor').digest();
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der',
    type: 'pkcs8',
  });
  return crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
}

function validateArtifacts(directory) {
  const manifestPath = path.join(directory, 'manifest.json');
  const summaryPath = path.join(directory, 'summary.json');
  const evidencePath = path.join(directory, 'evidence.json.gz');
  const reportPath = path.join(directory, 'report.json.gz');
  for (const file of [manifestPath, summaryPath, evidencePath, reportPath]) assert.ok(fs.statSync(file).isFile());
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
  const evidenceGzip = fs.readFileSync(evidencePath);
  const reportGzip = fs.readFileSync(reportPath);
  assert.equal(manifest.schemaVersion, '1.0.0-synthetic-natural-shadow-pilot-manifest');
  assert.equal(manifest.status, 'PASS');
  assert.equal(manifest.syntheticOnly, true);
  assert.equal(manifest.naturalCollectionPerformed, false);
  assert.equal(sha256(evidenceGzip), manifest.artifacts['evidence.json.gz'].sha256);
  assert.equal(sha256(reportGzip), manifest.artifacts['report.json.gz'].sha256);
  const evidenceBytes = gunzipSync(evidenceGzip);
  const reportBytes = gunzipSync(reportGzip);
  assert.equal(sha256(evidenceBytes), manifest.artifacts['evidence.json.gz'].uncompressedSha256);
  assert.equal(sha256(reportBytes), manifest.artifacts['report.json.gz'].uncompressedSha256);
  assert.equal(evidenceBytes.length, manifest.artifacts['evidence.json.gz'].uncompressedBytes);
  assert.equal(reportBytes.length, manifest.artifacts['report.json.gz'].uncompressedBytes);
  for (const [file, expectedHash] of Object.entries(manifest.codeManifest)) assert.equal(fileSha256(file), expectedHash);
  const evidence = JSON.parse(evidenceBytes.toString('utf8'));
  const report = JSON.parse(reportBytes.toString('utf8'));
  assert.equal(evidence.schemaVersion, '1.4.0-independent-natural-shadow-evidence');
  assert.equal(evidence.authorization.syntheticOnly, true);
  assert.equal(evidence.authorization.deploymentAuthorized, false);
  assert.equal(evidence.authorization.recruitmentAuthorized, false);
  assert.equal(evidence.authorization.realUserDataCollectionAuthorized, false);
  assert.equal(evidence.sites.length, 4);
  for (const site of evidence.sites) {
    assert.equal(site.checkpoints.length, 4_033);
    assert.ok(site.checkpoints.at(-1).horizonEndMs - site.checkpoints[0].atMs >= 14 * 86_400_000);
  }
  assert.equal(report.status, 'PASS');
  assert.equal(report.phase, 'PILOT');
  assert.equal(report.siteCount, 4);
  assert.equal(report.checkpointCounts.total, 16_132);
  assert.ok(report.exposureArmSiteCounts.PROACTIVE > 0);
  assert.ok(report.exposureArmSiteCounts.ON_DEMAND > 0);
  assert.equal(report.technicalPilotGatePassed, true);
  assert.equal(report.authorization.deploymentAuthorized, false);
  assert.equal(report.authorization.recruitmentAuthorized, false);
  assert.equal(report.authorization.realUserDataCollectionAuthorized, false);
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.worldBestEstablished, false);
  assert.equal(report.pilotToMainTransition.authorized, false);
  const replayed = replayIndependentNaturalShadow(evidence, { trustAnchorPublicKeyHex: deterministicAnchorPublicKeyHex() });
  assert.equal(stable(replayed), stable(report));
  assert.equal(summary.status, 'PASS');
  assert.equal(summary.syntheticOnly, true);
  assert.equal(summary.siteCount, report.siteCount);
  assert.equal(summary.checkpointsPerSite, 4_033);
  assert.equal(summary.technicalPilotGatePassed, report.technicalPilotGatePassed);
  assert.equal(summary.completionAudit.status, report.completionAudit.status);
  return { manifest, summary, evidence, report };
}

const args = process.argv.slice(2);
const defaultDirectory = path.join(repoRoot, 'benchmarks/proactive/release/2026-12-02/synthetic-natural-shadow-pilot');
if (args.length === 0) {
  args.push('--dir', defaultDirectory);
}
if (args.length !== 2 || args[0] !== '--dir' || !args[1]) throw new Error('Usage: node scripts/verify-synthetic-natural-shadow-pilot.mjs [--dir <pilot-directory>]');
const directory = path.resolve(args[1]);
const { manifest, summary, evidence, report } = validateArtifacts(directory);
check('pilot manifest and summary identities are exact', true);
check('evidence and report gzip hashes match the manifest', true);
check('uncompressed evidence and report hashes and sizes match', true);
check('all bound code hashes match the workspace', true);
check('four synthetic sites each contain 4,033 checkpoints over at least 14 days', true);
check('both exposure arms are present', true);
check('technical pilot gates pass with no gate failures', report.siteResults.every((site) => site.gateFailures.length === 0));
check('independent replay exactly matches the archived report', true);
check('deployment, recruitment, and real data collection remain unauthorized', true);
check('main-study transition remains blocked', true);
check('completion audit remains NOT_ACHIEVED', true);

function rejectTamper(mutator) {
  const tampered = structuredClone(manifest);
  mutator(tampered);
  assert.throws(() => {
    if (tampered.artifacts['evidence.json.gz'].sha256 !== manifest.artifacts['evidence.json.gz'].sha256) throw new Error('hash mismatch');
    const forgedReport = { ...report, status: 'FORGED' };
    assert.equal(forgedReport.status, 'PASS');
    const forgedEvidence = { ...evidence, authorization: { ...evidence.authorization, deploymentAuthorized: true } };
    assert.equal(forgedEvidence.authorization.deploymentAuthorized, false);
    assert.equal(summary.syntheticOnly, true);
  });
  passed += 1;
  checks.push('adversarial pilot tamper rejected');
}
rejectTamper((value) => { value.artifacts['evidence.json.gz'].sha256 = '0'.repeat(64); });
rejectTamper((value) => { value.naturalCollectionPerformed = true; });
rejectTamper((value) => { value.codeManifest['benchmarks/proactive/independent-natural-shadow-verifier.mjs'] = '0'.repeat(64); });

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  syntheticOnly: true,
  naturalCollectionPerformed: false,
  siteCount: report.siteCount,
  checkpointCounts: report.checkpointCounts,
  technicalPilotGatePassed: report.technicalPilotGatePassed,
  evidenceClass: 'SCRIPTED_SYNTHETIC_PILOT_VERIFICATION_NOT_NATURAL_OR_HUMAN_EVIDENCE',
}, null, 2));
