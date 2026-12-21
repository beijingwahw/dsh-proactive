import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

const requiredSources = [
  'benchmarks/proactive/run-synthetic-natural-shadow-pilot.mjs',
  'benchmarks/proactive/independent-natural-shadow-deployment-protocol.json',
  'benchmarks/proactive/independent-natural-shadow-replay.mjs',
  'benchmarks/proactive/independent-natural-shadow-crypto.mjs',
  'benchmarks/proactive/independent-natural-shadow-verifier.mjs',
  'scripts/collect-independent-natural-shadow.mjs',
];

function validateManifest(manifest, gzipFiles) {
  assert.equal(manifest.schemaVersion, '1.0.0-synthetic-natural-shadow-pilot-manifest');
  assert.equal(manifest.status, 'PASS');
  assert.equal(manifest.syntheticOnly, true);
  assert.equal(manifest.naturalCollectionPerformed, false, 'natural collection claim');
  assert.deepEqual(Object.keys(manifest.codeManifest).sort(), [...requiredSources].sort(), 'bound source list');
  for (const file of requiredSources) assert.equal(fileSha256(file), manifest.codeManifest[file], 'bound source hash');
  assert.deepEqual(Object.keys(manifest.artifacts).sort(), Object.keys(gzipFiles).sort(), 'artifact list');
  for (const [name, bytes] of Object.entries(gzipFiles)) {
    assert.equal(bytes.length, manifest.artifacts[name].compressedBytes, 'compressed length');
    assert.equal(sha256(bytes), manifest.artifacts[name].sha256, 'compressed digest');
  }
}

function unpack(bytes, descriptor) {
  const data = gunzipSync(bytes);
  assert.equal(data.length, descriptor.uncompressedBytes, 'uncompressed length');
  assert.equal(sha256(data), descriptor.uncompressedSha256, 'uncompressed digest');
  return JSON.parse(data.toString('utf8'));
}

function validateSummary(summary, report) {
  const expected = {
    schemaVersion: '1.0.0-synthetic-natural-shadow-pilot-summary',
    status: 'PASS', syntheticOnly: true, checkpointsPerSite: 4_033,
  };
  for (const field of ['deploymentAuthorized', 'recruitmentAuthorized', 'realUserDataCollectionAuthorized']) {
    expected[field] = report.authorization[field];
  }
  for (const field of ['siteCount', 'checkpointCounts', 'exposureArmSiteCounts', 'technicalPilotGatePassed',
    'technicalPilotGateScope', 'pilotToMainTransition', 'completionAudit', 'evidenceClass']) {
    expected[field] = report[field];
  }
  assert.deepEqual(summary, expected, 'summary projection');
}

function validateArtifacts(evidence, report) {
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
}

const args = process.argv.slice(2);
const defaultDirectory = path.join(repoRoot, 'benchmarks/proactive/release/2026-12-02/synthetic-natural-shadow-pilot');
if (args.length === 0) {
  args.push('--dir', defaultDirectory);
}
if (args.length !== 2 || args[0] !== '--dir' || !args[1]) throw new Error('Usage: node scripts/verify-synthetic-natural-shadow-pilot.mjs [--dir <pilot-directory>]');
const directory = path.resolve(args[1]);
const load = (file) => fs.readFileSync(path.join(directory, file));
const manifestBytes = load('manifest.json');
const manifest = JSON.parse(manifestBytes);
// The 2026-12-02 recording used Node 22.18's V8 power implementation. On
// Windows, Node 24 defaults to std::pow and differs by one ULP at site 0,
// checkpoint 6. Select arithmetic before replay, never on a failed check.
const archived = sha256(manifestBytes) === 'd8cddb0bea643616c92f0e0bb103ae56b2d0684474a897c60d01297d632530fe';
if (directory === defaultDirectory) assert.ok(archived, 'archived pilot manifest digest');
const probe = { raw: 0.00006664593235194971, gamma: 4, calibrated: 1.972852387906357e-17 };
const powerFlag = '--no-use-std-math-pow';
if (archived && probe.raw ** probe.gamma !== probe.calibrated) {
  assert.ok(!process.execArgv.includes(powerFlag), 'This runtime cannot reproduce the pilot. Use Node 22.18.0.');
  const child = spawnSync(process.execPath, [powerFlag, fileURLToPath(import.meta.url), '--dir', directory], {
    stdio: 'inherit', windowsHide: true,
  });
  if (child.error) throw child.error;
  process.exit(child.status ?? 1);
}
const summary = JSON.parse(load('summary.json'));
const gzipFiles = Object.fromEntries(['evidence.json.gz', 'report.json.gz'].map((file) => [file, load(file)]));
validateManifest(manifest, gzipFiles);
const evidence = unpack(gzipFiles['evidence.json.gz'], manifest.artifacts['evidence.json.gz']);
const report = unpack(gzipFiles['report.json.gz'], manifest.artifacts['report.json.gz']);
if (archived) {
  const { rawBlendProbabilities, gamma, probabilities } = evidence.sites[0].checkpoints[6].candidate;
  assert.deepEqual({ raw: rawBlendProbabilities['.md'], gamma, calibrated: probabilities['.md'] }, probe);
  assert.equal(rawBlendProbabilities['.md'] ** gamma, probabilities['.md'], 'archived calibration at checkpoint 6');
}
validateArtifacts(evidence, report);
validateSummary(summary, report);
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

function rejectTamper(original, validate, mutator, reason) {
  const altered = structuredClone(original);
  mutator(altered);
  assert.throws(() => validate(altered), { code: 'ERR_ASSERTION', message: new RegExp(reason) });
  passed += 1;
  checks.push('rejected changed ' + reason);
}
const verifyManifest = (value) => validateManifest(value, gzipFiles);
const verifySummary = (value) => validateSummary(value, report);
// An unchanged input must pass the same validator used for each mutation.
verifyManifest(structuredClone(manifest));
verifySummary(structuredClone(summary));
rejectTamper(manifest, verifyManifest, (v) => { v.artifacts['evidence.json.gz'].sha256 = '0'.repeat(64); }, 'compressed digest');
rejectTamper(manifest, verifyManifest, (v) => { v.naturalCollectionPerformed = true; }, 'natural collection claim');
rejectTamper(manifest, verifyManifest, (v) => { v.codeManifest[requiredSources[0]] = '0'.repeat(64); }, 'bound source hash');
rejectTamper(manifest, verifyManifest, (v) => { v.codeManifest = {}; }, 'bound source list');
rejectTamper(manifest, verifyManifest, (v) => { v.artifacts['report.json.gz'].compressedBytes++; }, 'compressed length');
rejectTamper(summary, verifySummary, (v) => { v.checkpointCounts.completed++; }, 'summary projection');
rejectTamper(summary, verifySummary, (v) => { v.deploymentAuthorized = true; }, 'summary projection');

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  recordedRuntime: manifest.runtime,
  replayRuntime: { node: process.version, platform: process.platform, arch: process.arch },
  powerMode: process.execArgv.includes(powerFlag) ? powerFlag : 'runtime-default',
  checkNames: checks,
  syntheticOnly: true,
  naturalCollectionPerformed: false,
  siteCount: report.siteCount,
  checkpointCounts: report.checkpointCounts,
  technicalPilotGatePassed: report.technicalPilotGatePassed,
  evidenceClass: 'SCRIPTED_SYNTHETIC_PILOT_VERIFICATION_NOT_NATURAL_OR_HUMAN_EVIDENCE',
}, null, 2));
