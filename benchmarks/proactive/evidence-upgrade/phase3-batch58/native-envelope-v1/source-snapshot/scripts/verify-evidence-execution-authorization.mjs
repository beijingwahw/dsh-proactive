import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluateEvidenceAuthorization, assertEvidenceExecutionAuthorized } from '../benchmarks/proactive/evidence-execution-authorization.mjs';
import { runAuthorizedEvidenceTrack } from '../benchmarks/proactive/run-authorized-evidence-track.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagePath = path.join(repoRoot, 'benchmarks/proactive/evidence-execution-authorization-package.json');
const runnerPath = path.join(repoRoot, 'benchmarks/proactive/run-authorized-evidence-track.mjs');
const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
const fileSha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
let passed = 0;
const checks = [];
function check(name, run) {
  run();
  passed += 1;
  checks.push(name);
}
async function checkAsync(name, run) {
  await run();
  passed += 1;
  checks.push(name);
}

function fakeTrackRunnerSource() {
  return String.raw`
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const options = {};
for (let index = 0; index < args.length; index += 2) options[args[index].slice(2)] = args[index + 1];
fs.mkdirSync(options['raw-dir'], { recursive: true });
fs.writeFileSync(path.join(options['raw-dir'], 'raw-output.json'), JSON.stringify({ track: options.track, synthetic: true }) + '\n');
fs.writeFileSync(options.output, JSON.stringify({ status: 'PASS', track: options.track, synthetic: true }) + '\n');
`;
}

function authorizedPackage(track, runnerFile) {
  const value = structuredClone(packageJson);
  value.status = 'AUTHORIZED_READY';
  value.common = { ...value.common, maxWallClockMs: 30_000 };
  const config = value.tracks[track];
  config.authorized = true;
  config.readiness = { ready: true, missing: [] };
  config.runner = {
    path: path.relative(repoRoot, runnerFile).replaceAll('\\', '/'),
    sha256: fileSha256(runnerFile),
  };
  config.retention = {
    days: 30,
    storageLocation: 'approved-storage-reference',
    accessRoster: 'approved-access-roster',
    deletionMethod: 'approved-deletion-method',
    deletionReceiptRequired: true,
    indefiniteRetentionAllowed: false,
  };
  if (track === 'human-trust') {
    config.approvals = {
      ethics: 'approved-ethics-record',
      preregistration: 'approved-preregistration',
      consentVersion: 'approved-consent-v1',
      recruitment: 'approved-recruitment',
      adverseEventPathway: 'approved-adverse-event',
    };
    config.custody = {
      collector: 'human-collector',
      custodian: 'human-custodian',
      outcomeAdjudicator: 'human-adjudicator',
      reportAuditor: 'human-auditor',
      signingKeyGovernance: 'human-key-governance',
      syntheticKeysAllowed: false,
    };
  }
  if (track === 'natural-shadow') {
    config.approvals = {
      siteConsentVersion: 'approved-site-consent-v1',
      naturalPilot: 'approved-natural-pilot',
      compute: 'approved-natural-compute',
      spend: 'approved-natural-spend',
    };
    config.custody = {
      collector: 'natural-collector',
      custodian: 'natural-custodian',
      outcomeWitnesses: ['natural-witness-a', 'natural-witness-b'],
      auditors: ['natural-auditor-a', 'natural-auditor-b'],
      externalTrustAnchor: 'natural-external-anchor',
      signingKeyGovernance: 'natural-key-governance',
      syntheticKeysAllowed: false,
    };
  }
  if (track === 'external-sota') {
    config.approvals = {
      candidate: 'approved-candidate',
      baseline: 'approved-baseline',
      compute: 'approved-external-compute',
      spend: 'approved-external-spend',
    };
    config.candidate = {
      name: 'candidate-agent', modelId: 'candidate-model', modelRevision: 'candidate-r1', codeCommit: 'candidate-commit', datasetRevision: 'dataset-r1',
    };
    config.baseline = {
      name: 'baseline-agent', modelId: 'baseline-model', modelRevision: 'baseline-r1', codeCommit: 'baseline-commit', datasetRevision: 'dataset-r1',
    };
    config.scenarioInventorySha256 = 'a'.repeat(64);
    config.evidenceRulesSha256 = 'b'.repeat(64);
  }
  return value;
}

check('default evidence authorization package is unauthorized for all tracks', () => {
  assert.equal(packageJson.schemaVersion, '1.0.0-evidence-execution-authorization-package');
  assert.equal(packageJson.status, 'NOT_AUTHORIZED_NOT_READY');
  assert.equal(packageJson.objective, '世界上最好的主动智能');
  for (const track of ['human-trust', 'natural-shadow', 'external-sota']) {
    assert.equal(packageJson.tracks[track].authorized, false);
    assert.equal(packageJson.tracks[track].readiness.ready, false);
    const result = evaluateEvidenceAuthorization(packageJson, track);
    assert.equal(result.authorized, false);
    assert.ok(result.reasons.length > 0);
  }
});

check('unauthorized evidence track runner fails closed before spawn', () => {
  const result = spawnSync(process.execPath, [
    runnerPath,
    '--package', packagePath,
    '--track', 'human-trust',
    '--out', path.join(repoRoot, 'benchmarks/proactive/release/2026-12-03/evidence-track-unauthorized-output.json'),
    '--raw-dir', path.join(repoRoot, 'benchmarks/proactive/release/2026-12-03/evidence-track-unauthorized-raw'),
  ], { cwd: repoRoot, encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 1);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, 'FAIL');
  assert.equal(output.errorCode, 'EVIDENCE_EXECUTION_NOT_AUTHORIZED');
  assert.equal(fs.existsSync(path.join(repoRoot, 'benchmarks/proactive/release/2026-12-03/evidence-track-unauthorized-output.json')), false);
});

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'evidence-auth-'));
try {
  const runnerFile = path.join(tempRoot, 'fake-track-runner.mjs');
  fs.writeFileSync(runnerFile, fakeTrackRunnerSource());

  for (const track of ['human-trust', 'natural-shadow', 'external-sota']) {
    check(`${track} complete synthetic authorization passes the gate`, () => {
      const value = authorizedPackage(track, runnerFile);
      const result = assertEvidenceExecutionAuthorized(value, track);
      assert.equal(result.authorized, true);
      assert.deepEqual(result.reasons, []);
    });
  }

  check('human custody role collision is rejected', () => {
    const value = authorizedPackage('human-trust', runnerFile);
    value.tracks['human-trust'].custody.custodian = value.tracks['human-trust'].custody.collector;
    const result = evaluateEvidenceAuthorization(value, 'human-trust');
    assert.equal(result.authorized, false);
    assert.ok(result.reasons.some((reason) => reason.includes('reuses role identity')));
  });

  check('natural witness overlap is rejected', () => {
    const value = authorizedPackage('natural-shadow', runnerFile);
    value.tracks['natural-shadow'].custody.outcomeWitnesses[0] = value.tracks['natural-shadow'].custody.collector;
    const result = evaluateEvidenceAuthorization(value, 'natural-shadow');
    assert.equal(result.authorized, false);
    assert.ok(result.reasons.some((reason) => reason.includes('overlaps')));
  });

  check('missing consent, retention, or approval is rejected', () => {
    const human = authorizedPackage('human-trust', runnerFile);
    human.tracks['human-trust'].approvals.consentVersion = null;
    assert.equal(evaluateEvidenceAuthorization(human, 'human-trust').authorized, false);
    assert.ok(evaluateEvidenceAuthorization(human, 'human-trust').reasons.some((reason) => reason.includes('consentVersion')));

    const natural = authorizedPackage('natural-shadow', runnerFile);
    natural.tracks['natural-shadow'].retention.days = null;
    assert.equal(evaluateEvidenceAuthorization(natural, 'natural-shadow').authorized, false);
    assert.ok(evaluateEvidenceAuthorization(natural, 'natural-shadow').reasons.some((reason) => reason.includes('retention days')));

    const external = authorizedPackage('external-sota', runnerFile);
    external.tracks['external-sota'].approvals.spend = null;
    assert.equal(evaluateEvidenceAuthorization(external, 'external-sota').authorized, false);
    assert.ok(evaluateEvidenceAuthorization(external, 'external-sota').reasons.some((reason) => reason.includes('spend')));
  });

  check('secret fields and synthetic human/natural signing are rejected', () => {
    const secret = authorizedPackage('human-trust', runnerFile);
    secret.tracks['human-trust'].apiKey = 'forbidden-secret-value';
    assert.equal(evaluateEvidenceAuthorization(secret, 'human-trust').authorized, false);
    const synthetic = authorizedPackage('natural-shadow', runnerFile);
    synthetic.tracks['natural-shadow'].custody.syntheticKeysAllowed = true;
    assert.equal(evaluateEvidenceAuthorization(synthetic, 'natural-shadow').authorized, false);
  });

  check('authorized runner hash mismatch is rejected before spawn', async () => {
    const value = authorizedPackage('human-trust', runnerFile);
    value.tracks['human-trust'].runner.sha256 = '0'.repeat(64);
    const temporaryPackagePath = path.join(tempRoot, 'bad-runner-package.json');
    fs.writeFileSync(temporaryPackagePath, `${JSON.stringify(value, null, 2)}\n`);
    await assert.rejects(
      () => runAuthorizedEvidenceTrack({ packagePath: temporaryPackagePath, track: 'human-trust', outputPath: path.join(tempRoot, 'bad-runner-output.json'), rawOutputDir: path.join(tempRoot, 'bad-runner-raw') }),
      (error) => error.code === 'EVIDENCE_RUNNER_HASH_MISMATCH',
    );
  });

  await checkAsync('authorized synthetic track executes and retains output, metadata, and raw evidence', async () => {
    const value = authorizedPackage('human-trust', runnerFile);
    const temporaryPackagePath = path.join(tempRoot, 'authorized-package.json');
    const outputPath = path.join(tempRoot, 'authorized-output.json');
    const rawDir = path.join(tempRoot, 'authorized-raw');
    fs.writeFileSync(temporaryPackagePath, `${JSON.stringify(value, null, 2)}\n`);
    const result = await runAuthorizedEvidenceTrack({ packagePath: temporaryPackagePath, track: 'human-trust', outputPath, rawOutputDir: rawDir });
    assert.equal(result.status, 'PASS');
    assert.equal(result.rawOutputFileCount, 1);
    const output = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    const metadata = JSON.parse(fs.readFileSync(`${outputPath}.metadata.json`, 'utf8'));
    assert.equal(output.status, 'PASS');
    assert.equal(output.track, 'human-trust');
    assert.equal(metadata.status, 'PASS');
    assert.equal(metadata.liveExecutionAuthorized, true);
    assert.equal(metadata.fallbackUsed, false);
    assert.equal(metadata.rawOutputFileCount, 1);
    assert.equal(JSON.stringify(metadata).includes('forbidden-secret-value'), false);
  });
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

check('default package remains unauthorized after scripted gate tests', () => {
  const current = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  assert.equal(current.status, 'NOT_AUTHORIZED_NOT_READY');
  for (const track of ['human-trust', 'natural-shadow', 'external-sota']) assert.equal(current.tracks[track].authorized, false);
});

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  humanExecutionAuthorized: false,
  naturalCollectionAuthorized: false,
  externalSotaExecutionAuthorized: false,
  evidenceClass: 'SCRIPTED_AUTHORIZATION_GATE_MECHANICS_NOT_HUMAN_NATURAL_OR_EXTERNAL_EVIDENCE',
}, null, 2));
