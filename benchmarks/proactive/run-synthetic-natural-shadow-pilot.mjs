import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { collectSyntheticPilot } from '../../scripts/collect-independent-natural-shadow.mjs';
import { replayIndependentNaturalShadow } from './independent-natural-shadow-verifier.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (relativePath) => sha256(fs.readFileSync(path.join(repoRoot, relativePath)));
const legacyReferenceRoles = new Set(['site', 'consent', 'independence', 'workflow', 'scope-freeze', 'anchor', 'incident', 'restart-approval', 'retention-approval', 'checkpoint']);
const ref = (role, index) => `${legacyReferenceRoles.has(role) ? 'ref' : role}-${sha256(`${role}:${index}`).slice(0, 16)}`;

function deterministicKey(keyReference, seedMaterial) {
  const seed = crypto.createHash('sha256').update(`synthetic-natural-shadow-pilot:${seedMaterial}`).digest();
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const publicKey = crypto.createPublicKey(privateKey);
  return {
    keyReference,
    publicKeyHex: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'),
    privateKey,
  };
}

function makeDeterministicKeys() {
  const keys = [];
  const add = (role, count) => {
    for (let index = 0; index < count; index += 1) {
      const key = deterministicKey(ref('key', `${role}:${index}`), `${role}:${index}`);
      key.role = role;
      key.identityReference = ref('ref', `${role}:${index}`);
      keys.push(key);
    }
  };
  add('COLLECTOR', 4);
  add('WITNESS', 2);
  add('CUSTODIAN', 4);
  add('AUDITOR', 3);
  add('CONSENT_OFFICER', 4);
  add('STUDY_CHAIR', 1);
  return keys;
}

function writeNew(file, bytes) {
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
}

function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--output-dir' || !args[1]) {
    throw new Error('Usage: node benchmarks/proactive/run-synthetic-natural-shadow-pilot.mjs --output-dir <new-directory>');
  }
  const outputDir = path.resolve(args[1]);
  if (fs.existsSync(outputDir)) throw new Error('Refusing to overwrite existing synthetic pilot output');

  const keys = makeDeterministicKeys();
  const externalTrustAnchor = deterministicKey(ref('key', 'external-trust-anchor'), 'external-trust-anchor');
  const evidence = collectSyntheticPilot({ keys, externalTrustAnchor });
  const report = replayIndependentNaturalShadow(evidence, { trustAnchorPublicKeyHex: externalTrustAnchor.publicKeyHex });

  assert.equal(report.status, 'PASS');
  assert.equal(report.phase, 'PILOT');
  assert.equal(report.siteCount, 4);
  assert.equal(report.checkpointCounts.total, 4 * 4_033);
  assert.equal(evidence.sites.length, 4);
  for (const site of evidence.sites) {
    assert.equal(site.checkpoints.length, 4_033);
    assert.ok(site.checkpoints.at(-1).horizonEndMs - site.checkpoints[0].atMs >= 14 * 86_400_000);
  }
  assert.ok(report.exposureArmSiteCounts.PROACTIVE > 0);
  assert.ok(report.exposureArmSiteCounts.ON_DEMAND > 0);
  assert.equal(report.technicalPilotGatePassed, true);
  assert.equal(report.authorization.deploymentAuthorized, false);
  assert.equal(report.authorization.recruitmentAuthorized, false);
  assert.equal(report.authorization.realUserDataCollectionAuthorized, false);
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.worldBestEstablished, false);
  assert.equal(report.pilotToMainTransition.authorized, false);
  for (const site of report.siteResults) {
    assert.equal(site.forecastReplayMatched, true);
    assert.equal(site.calibrationReplayMatched, true);
    assert.equal(site.consentAndRetentionVerified, true);
    assert.equal(site.custodyAndIndependentAuditVerified, true);
    assert.deepEqual(site.gateFailures, []);
  }

  const evidenceBytes = Buffer.from(`${JSON.stringify(evidence)}\n`);
  const reportBytes = Buffer.from(`${JSON.stringify(report)}\n`);
  const evidenceGzip = gzipSync(evidenceBytes);
  const reportGzip = gzipSync(reportBytes);
  const summary = {
    schemaVersion: '1.0.0-synthetic-natural-shadow-pilot-summary',
    status: 'PASS',
    syntheticOnly: true,
    deploymentAuthorized: false,
    recruitmentAuthorized: false,
    realUserDataCollectionAuthorized: false,
    siteCount: report.siteCount,
    checkpointsPerSite: 4_033,
    checkpointCounts: report.checkpointCounts,
    exposureArmSiteCounts: report.exposureArmSiteCounts,
    technicalPilotGatePassed: report.technicalPilotGatePassed,
    technicalPilotGateScope: report.technicalPilotGateScope,
    pilotToMainTransition: report.pilotToMainTransition,
    completionAudit: report.completionAudit,
    evidenceClass: report.evidenceClass,
  };
  const codeManifest = Object.fromEntries([
    'benchmarks/proactive/run-synthetic-natural-shadow-pilot.mjs',
    'benchmarks/proactive/independent-natural-shadow-deployment-protocol.json',
    'benchmarks/proactive/independent-natural-shadow-replay.mjs',
    'benchmarks/proactive/independent-natural-shadow-crypto.mjs',
    'benchmarks/proactive/independent-natural-shadow-verifier.mjs',
    'scripts/collect-independent-natural-shadow.mjs',
  ].map((file) => [file, fileSha256(file)]));
  const artifacts = {
    'evidence.json.gz': { sha256: sha256(evidenceGzip), uncompressedSha256: sha256(evidenceBytes), uncompressedBytes: evidenceBytes.length, compressedBytes: evidenceGzip.length },
    'report.json.gz': { sha256: sha256(reportGzip), uncompressedSha256: sha256(reportBytes), uncompressedBytes: reportBytes.length, compressedBytes: reportGzip.length },
  };
  const manifest = {
    schemaVersion: '1.0.0-synthetic-natural-shadow-pilot-manifest',
    status: 'PASS',
    syntheticOnly: true,
    naturalCollectionPerformed: false,
    codeManifest,
    artifacts,
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
  };

  fs.mkdirSync(outputDir);
  writeNew(path.join(outputDir, 'evidence.json.gz'), evidenceGzip);
  writeNew(path.join(outputDir, 'report.json.gz'), reportGzip);
  writeNew(path.join(outputDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  writeNew(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify({ ...summary, outputDir, manifestSha256: sha256(`${JSON.stringify(manifest, null, 2)}\n`) }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
