import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactRoot = path.join(repoRoot, 'benchmarks/external/p3ibench');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
let checks = 0;
const check = (condition, label) => { assert.ok(condition, label); checks += 1; console.log(`  ✓ ${label}`); };
const equal = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks += 1; console.log(`  ✓ ${label}`); };

const assessment = JSON.parse(fs.readFileSync(path.join(artifactRoot, 'assessment.json'), 'utf8'));
const parity = JSON.parse(fs.readFileSync(path.join(artifactRoot, 'metric-parity.json'), 'utf8'));
const scorerPath = path.join(artifactRoot, 'reference_scorer.py');

equal(assessment.schemaVersion, '1.0.0-external-benchmark-assessment', 'P3I1 assessment schema');
equal(assessment.benchmark, 'P3IBench', 'P3I2 benchmark identity');
equal(assessment.identity.commit, '38de347afcc73a1473196508c288a5d5cc752320', 'P3I3 immutable code commit');
equal(assessment.identity.commitSigned, false, 'P3I4 unsigned provenance remains explicit');
equal(assessment.licensingAndAvailability.codeLicenseVerified, false, 'P3I5 absent code license blocks redistribution claims');
equal(assessment.licensingAndAvailability.datasetLicenseVerified, false, 'P3I6 absent dataset license blocks acquisition claims');
equal(assessment.guards.localBenchmarkExecutionEstablished, false, 'P3I7 no local benchmark execution is claimed');
equal(assessment.guards.authorReportedResultsIndependentlyReproduced, false, 'P3I8 published frontier is not claimed as reproduced');
equal(assessment.completionAudit.status, 'NOT_ACHIEVED', 'P3I9 assessment completion guard');

equal(parity.status, 'PASS', 'P3I10 synthetic parity status');
equal(parity.randomizedFixtures, 250, 'P3I11 randomized fixture count');
equal(parity.metricComparisons, 1500, 'P3I12 metric comparison count');
equal(parity.baseScoreModes, ['constant', 'strict', 'semantic'], 'P3I13 all released base-score modes');
equal(parity.directions, ['single', 'bidirectional'], 'P3I14 both released directions');
equal(parity.officialCommit, assessment.identity.commit, 'P3I15 parity and assessment commit binding');
equal(parity.officialSourceSha256, assessment.sourceInspection.pinnedFileSha256['eval/unified.py'], 'P3I16 pinned evaluator source hash');
equal(parity.referenceScorerSha256, fileSha256(scorerPath), 'P3I17 reference scorer hash binding');
check(parity.maxAbsoluteDifference <= parity.tolerance, 'P3I18 observed parity within tolerance');
equal(parity.networkSemanticCalls, 0, 'P3I19 no semantic network calls');
equal(parity.guards.worldBestEstablished, false, 'P3I20 parity cannot establish world-best status');

const pythonCandidates = [process.env.PYTHON, 'python', 'python3', 'py'].filter(Boolean);
let python = null;
let version = null;
for (const candidate of pythonCandidates) {
  const args = candidate === 'py' ? ['-3', '--version'] : ['--version'];
  const result = spawnSync(candidate, args, { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (result.status === 0 && !result.error) {
    const match = result.stdout.match(/Python\s+(\d+)\.(\d+)/);
    if (match && Number(match[1]) >= 3 && Number(match[2]) >= 10) {
      python = candidate;
      version = result.stdout.trim();
      break;
    }
  }
}
check(python !== null, 'P3I21 compatible local Python interpreter');
const prefix = python === 'py' ? ['-3'] : [];
const tests = spawnSync(python, [...prefix, '-B', '-m', 'unittest', 'discover', '-s', artifactRoot, '-p', 'test_*.py', '-v'], {
  cwd: repoRoot,
  encoding: 'utf8',
  timeout: 120000,
  windowsHide: true,
  env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' },
});
if (tests.status !== 0 || tests.error) console.error(tests.stdout, tests.stderr, tests.error);
equal(tests.status, 0, 'P3I22 hand-computed scorer and CLI anchor tests');
check(!fs.existsSync(path.join(artifactRoot, '__pycache__')), 'P3I23 verifier leaves no bytecode cache');
check(assessment.strictReproductionGates.length >= 7, 'P3I24 strict reproduction gates remain explicit');

console.log(`PASS p3ibench-reference: ${checks} checks (${version})`);
