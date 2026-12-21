import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(directory, '../../../..');
const relativeRoot = path.relative(repoRoot, directory).split(path.sep).join('/');
const assessmentPath = path.join(directory, '..', 'new-candidates-assessment.json');
const checks = [];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function verify(id, fn) {
  try {
    const detail = fn();
    checks.push({ id, status: 'PASS', detail: detail ?? null });
  } catch (error) {
    checks.push({ id, status: 'FAIL', detail: String(error?.message ?? error) });
  }
}

function contained(root, relative) {
  assert.equal(typeof relative, 'string');
  assert.ok(relative.length > 0);
  assert.ok(!path.isAbsolute(relative));
  const resolved = path.resolve(root, relative);
  assert.ok(resolved.startsWith(`${path.resolve(root)}${path.sep}`));
  return resolved;
}

function walk(root) {
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...walk(file));
    else if (entry.isFile()) files.push(file);
    else assert.fail(`Unexpected non-regular evidence entry: ${file}`);
  }
  return files.sort();
}

const manifestPath = path.join(directory, 'manifest.json');
const manifest = readJson(manifestPath);
const assessment = readJson(assessmentPath);
const heartbeat = readJson(path.join(directory, 'heartbeat-scorer-reproduction.json'));
const venus = readJson(path.join(directory, 'realtime-venus-verification.json'));
const omni = readJson(path.join(directory, 'omni-life-verification.json'));
const omniAggregate = readJson(path.join(directory, 'omni-life-aggregate-recomputation.json'));
const benchmarks = new Map(assessment.benchmarks.map((entry) => [entry.benchmark, entry]));

verify('manifest-schema-objective-and-bounded-scope', () => {
  assert.equal(manifest.schemaVersion, '1.0.0-verified-comparator-candidate-bundle');
  assert.equal(manifest.objective, '世界上最好的主动智能');
  assert.equal(manifest.status, 'VERIFIED_SOURCE_SCORER_AND_RELEASED_AGGREGATE_EVIDENCE_ONLY_NO_MODEL_BASELINE_OR_SUPERIORITY');
  assert.equal(manifest.completionStatus, 'NOT_ACHIEVED');
  assert.match(manifest.scope, /not model inference|not benchmark reproduction|not superiority/i);
  return 'Bundle identity and scorer/source-only scope are explicit.';
});

verify('exact-source-commits', () => {
  assert.equal(manifest.sources.heartbeat.repositoryCommit, '9065e1bc0aa7664823ccec5f6062fe09111d384b');
  assert.equal(manifest.sources.heartbeat.datasetCommit, '007097ab5d304ff1fff154bedf415b088717ec8d');
  assert.equal(manifest.sources.realtimeVenus.repositoryCommit, 'e53ae8d5bde92b30364b26f2e4c13c9db7a8ffea');
  assert.equal(manifest.sources.realtimeVenus.checkpointRevision, 'a1d95d3ac61416c8db34736b152241396850a6ed');
  assert.equal(manifest.sources.omniLife.repositoryCommit, 'ef2469816cf7f242364a09ece2d3d4be70d07ca5');
  assert.equal(manifest.sources.omniLife.sourceArchiveSha256, '5d08e654bfb2c431b0a79cc9c21208f3ec4e85b1f31746acf08afda144a51028');
  assert.equal(manifest.sources.omniLife.publishedDatasetRevision, '5f776e25cb1f1eb51b42bc2ddf82eab795544755');
  assert.equal(manifest.sources.omniLife.latestDatasetRevision, '5deda5205700b978f2c00fcc0475988379cb8cdc');
  return 'All three candidates remain bound to their exact reported source revisions.';
});

verify('manifest-records-unique-safe-and-hash-bound', () => {
  assert.ok(Array.isArray(manifest.records));
  assert.ok(manifest.records.length >= 25);
  const paths = new Set();
  for (const record of manifest.records) {
    assert.ok(!paths.has(record.path), `Duplicate manifest path: ${record.path}`);
    paths.add(record.path);
    const file = contained(directory, record.path);
    assert.ok(fs.existsSync(file), record.path);
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.length, record.bytes, record.path);
    assert.equal(sha256(bytes), record.sha256, record.path);
    assert.ok(['primary-source', 'released-example', 'local-execution-output', 'derived-adversarial-input', 'verification-tool'].includes(record.kind));
  }
  return `${manifest.records.length} evidence files match their byte counts and SHA-256 hashes.`;
});

verify('bundle-file-set-exact', () => {
  const expected = new Set(manifest.records.map((record) => record.path));
  expected.add('manifest.json');
  if (fs.existsSync(path.join(directory, 'verification.json'))) expected.add('verification.json');
  const actual = walk(directory).map((file) => path.relative(directory, file).split(path.sep).join('/'));
  assert.deepEqual(actual.sort(), [...expected].sort());
  return 'No undeclared evidence files or cache artifacts are present.';
});

verify('heartbeat-source-files-match-reproduction-record', () => {
  for (const source of heartbeat.sourceFiles) {
    const suffix = source.path.replace(/^Track 2\//, '');
    const record = manifest.records.find((entry) => entry.path === `sources/heartbeat/Track 2/${suffix}`);
    assert.ok(record, source.path);
    assert.equal(record.sha256, source.sha256, source.path);
  }
  assert.equal(heartbeat.identity.codeLicenseSha256, manifest.records.find((entry) => entry.path === 'sources/heartbeat/LICENSE').sha256);
  return 'Every scorer/example source hash matches the executed reproduction record.';
});

verify('realtime-venus-source-files-match-verification-record', () => {
  for (const source of venus.verifiedSources) {
    const record = manifest.records.find((entry) => entry.path === `sources/realtime-venus/${source.path}`);
    assert.ok(record, source.path);
    assert.equal(record.sha256, source.sha256, source.path);
  }
  return 'Pinned README and LICENSE hashes match the independent source verification.';
});

verify('omni-life-source-files-match-verification-record', () => {
  for (const source of omni.verifiedSources) {
    const record = manifest.records.find((entry) => entry.path === `sources/omni-life/${source.path}`);
    assert.ok(record, source.path);
    assert.equal(record.sha256, source.sha256, source.path);
  }
  assert.equal(omni.identity.sourceArchiveSha256, manifest.sources.omniLife.sourceArchiveSha256);
  return 'Pinned README, LICENSE, evaluation guide, and reproduce script hashes match the source verification.';
});

verify('omni-life-released-aggregate-recomputation-consistent', () => {
  assert.equal(omniAggregate.status, 'RELEASED_AGGREGATE_TABLES_RECOMPUTED_NO_OFFICIAL_SCORER_OR_MODEL_INFERENCE');
  assert.equal(omniAggregate.recomputed.models, 11);
  assert.equal(omniAggregate.recomputed.qaAnswers, 8800);
  assert.equal(omniAggregate.recomputed.streamingScenes, 4400);
  assert.equal(omniAggregate.recomputed.ablationConditions, 18);
  assert.equal(omniAggregate.recomputed.ablationScenes, 7200);
  assert.equal(omniAggregate.recomputed.judgePanelRows, 1600);
  assert.equal(omniAggregate.sourceHashes.resultFileCount, 59);
  assert.equal(omniAggregate.sourceHashes.resultTreeSha256, omni.aggregateRecomputation.resultTreeSha256);
  assert.equal(omniAggregate.guards.releasedAggregateTablesIndependentlyRecomputed, true);
  assert.equal(omniAggregate.guards.officialScorerExecuted, false);
  assert.equal(omniAggregate.guards.externalModelInferenceExecuted, false);
  return 'All released aggregate counts and the 59-file result-tree hash match the independent recomputation.';
});

verify('released-example-metrics-reproduced', () => {
  const metrics = readJson(path.join(directory, 'executions/released-examples.metrics.json'));
  assert.equal(metrics.status, 'complete');
  assert.equal(metrics.expected_tasks, 4);
  assert.equal(metrics.content_judged, false);
  assert.equal(metrics.groups.all.windows['3.0'].timing.f1, 1.0);
  assert.equal(metrics.groups.all.windows['3.0'].joint.f1, 0.8333333333333334);
  assert.equal(metrics.audio_summary.windows['3.0'].headline_joint_f1, 0.8889);
  assert.equal(metrics.video_summary.scope, 'subset');
  assert.equal(metrics.video_summary.windows['3.0'].headline_joint_f1, null);
  return 'The four released examples reproduce complete timing/joint reports with subset video scope.';
});

verify('missing-prediction-remains-in-denominator', () => {
  const metrics = readJson(path.join(directory, 'executions/missing-prediction.metrics.json'));
  assert.equal(metrics.status, 'incomplete');
  assert.deepEqual(metrics.missing_predictions, ['example_video_grounding']);
  assert.equal(metrics.groups['subtrack/video'].tasks, 1);
  assert.equal(metrics.groups['subtrack/video'].windows['3.0'].timing.tp, 0);
  assert.equal(metrics.groups['subtrack/video'].windows['3.0'].timing.fn, 1);
  assert.equal(metrics.groups['subtrack/video'].windows['3.0'].timing.f1, 0.0);
  return 'A missing prediction is reported and scores as a false negative rather than disappearing.';
});

verify('mixed-provenance-rejected', () => {
  const log = fs.readFileSync(path.join(directory, 'executions/mixed-settings.stdout.log'), 'utf8');
  assert.match(log, /Mixed inference or judge protocols in one report/);
  assert.equal(heartbeat.executions.find((entry) => entry.name === 'mixed-inference-provenance').exitCode, 1);
  return 'Mixed inference/judge settings fail closed.';
});

verify('python-compatibility-and-no-dependency-installation-preserved', () => {
  assert.equal(heartbeat.environment.python, '3.13.3');
  assert.equal(heartbeat.environment.officialSupportedPython, '3.10-3.12');
  assert.equal(heartbeat.environment.dependenciesInstalled, false);
  assert.equal(heartbeat.environment.credentialsInspected, false);
  assert.equal(heartbeat.environment.datasetDownloaded, false);
  assert.match(heartbeat.environment.compatibilityLimitation, /scorer-only/);
  return 'The unsupported-Python limitation and absent installs/credentials/data acquisition remain explicit.';
});

verify('heartbeat-data-license-and-notice-blockers-preserved', () => {
  const findings = heartbeat.licenseAndReleaseFindings.join('\n');
  assert.match(findings, /NOTICE/);
  assert.match(findings, /404/);
  assert.match(findings, /remain unverified/);
  assert.equal(heartbeat.releasedAudioDevPartition.bytes, 3532286215);
  assert.equal(heartbeat.releasedAudioDevPartition.sha256, 'ddc5dba2d96c958665919f5421d04851bf731120ecd39bf392523a676491db49');
  assert.equal(heartbeat.releasedAudioDevPartition.contentJudgeAuthorizationAvailable, false);
  return 'Missing NOTICE, unverified data/media/model terms, exact Audio Dev pack, and judge authorization remain blockers.';
});

verify('candidate-assessment-links-verified-reports', () => {
  const heartbeatEntry = benchmarks.get('HEARTBEAT Challenge');
  const venusEntry = benchmarks.get('Realtime-Venus');
  const omniEntry = benchmarks.get('Omni-Life');
  assert.equal(heartbeatEntry.reproductionEvidence.path, `${relativeRoot}/heartbeat-scorer-reproduction.json`);
  assert.equal(heartbeatEntry.reproductionEvidence.sha256, sha256(fs.readFileSync(path.join(directory, 'heartbeat-scorer-reproduction.json'))));
  assert.equal(venusEntry.verificationEvidence.path, `${relativeRoot}/realtime-venus-verification.json`);
  assert.equal(venusEntry.verificationEvidence.sha256, sha256(fs.readFileSync(path.join(directory, 'realtime-venus-verification.json'))));
  assert.equal(omniEntry.verificationEvidence.path, `${relativeRoot}/omni-life-verification.json`);
  assert.equal(omniEntry.verificationEvidence.sha256, sha256(fs.readFileSync(path.join(directory, 'omni-life-verification.json'))));
  assert.equal(omniEntry.aggregateRecomputationEvidence.path, `${relativeRoot}/omni-life-aggregate-recomputation.json`);
  assert.equal(omniEntry.aggregateRecomputationEvidence.sha256, sha256(fs.readFileSync(path.join(directory, 'omni-life-aggregate-recomputation.json'))));
  assert.match(heartbeatEntry.status, /OFFICIAL_EXAMPLE_SCORER_REPRODUCED/);
  assert.match(venusEntry.status, /PINNED_SOURCE_VERIFIED/);
  assert.match(omniEntry.status, /PINNED_SOURCE_AND_RELEASED_AGGREGATE_TABLES_VERIFIED/);
  assert.equal(assessment.status, 'PARTIAL_SOURCE_AND_OFFICIAL_EXAMPLE_SCORER_VERIFIED_NO_MODEL_BASELINE_OR_SUPERIORITY');
  assert.equal(assessment.evidenceClass, 'PRIMARY_SOURCE_SCOUT_WITH_PARTIAL_INDEPENDENT_REFETCH_OFFICIAL_EXAMPLE_SCORER_EXECUTION_AND_RELEASED_AGGREGATE_RECOMPUTATION_NOT_MODEL_BASELINE_OR_SUPERIORITY');
  assert.equal(venusEntry.releasedArtifacts.codeLicense, 'Apache-2.0');
  assert.equal(Object.hasOwn(venusEntry.releasedArtifacts, 'codeModelLicense'), false);
  assert.match(venusEntry.releasedArtifacts.modelLicenseStatus, /^UNVERIFIED_/);
  assert.match(venusEntry.releasedArtifacts.dataLicenseStatus, /^UNVERIFIED_/);
  return 'The candidate assessment links all three verification reports by canonical path and SHA-256 without conflating source and model licensing.';
});

verify('prior-verification-output-consistent-if-present', () => {
  const file = path.join(directory, 'verification.json');
  if (!fs.existsSync(file)) return 'No prior verification output exists yet.';
  const prior = readJson(file);
  assert.equal(prior.status, 'PASS');
  assert.equal(prior.manifestSha256, sha256(fs.readFileSync(manifestPath)));
  assert.equal(prior.failedCount, 0);
  return 'Existing verification output matches the current manifest and has no failures.';
});

verify('fail-closed-guards-and-no-superiority', () => {
  assert.equal(manifest.guards.officialExampleScorerExecuted, true);
  assert.equal(manifest.guards.pinnedRealtimeVenusSourceVerified, true);
  assert.equal(manifest.guards.releasedOmniLifeAggregateTablesRecomputed, true);
  for (const key of [
    'officialDatasetFullyVerified', 'officialOmniLifeScorerExecuted', 'modelCardLicensesVerified',
    'externalCheckpointDownloaded', 'externalInferenceExecuted', 'authorBaselineReproduced',
    'matchedComparisonExecuted', 'localSuperiorityEstablished', 'worldBestEstablished',
  ]) assert.equal(manifest.guards[key], false, `manifest.${key}`);
  assert.equal(heartbeat.guards.officialExampleScorerExecuted, true);
  assert.equal(venus.guards.pinnedSourceRepositoryVerified, true);
  assert.equal(venus.guards.sourceCodeLicenseVerified, true);
  for (const [report, label] of [[heartbeat, 'HEARTBEAT'], [venus, 'Realtime-Venus']]) {
    for (const key of [
      'officialDatasetFullyVerified', 'officialAuthorBaselineReproduced', 'externalModelInferenceExecuted',
      'contentJudgeExecuted', 'localProjectMatchedComparisonExecuted', 'localSuperiorityEstablished',
      'worldBestEstablished', 'modelCardLicenseVerified', 'dataLicensesVerified', 'externalFdbDataVerified',
      'externalCheckpointDownloaded', 'authorBaselineReproduced', 'matchedComparisonExecuted',
    ]) {
      if (Object.hasOwn(report.guards, key)) assert.equal(report.guards[key], false, `${label}.${key}`);
    }
    assert.equal(report.completionStatus, 'NOT_ACHIEVED');
  }
  for (const key of [
    'officialDatasetFullyVerified', 'officialScorerExecuted', 'externalModelInferenceExecuted',
    'authorBaselineFullyReproduced', 'matchedComparisonExecuted', 'localSuperiorityEstablished',
    'worldBestEstablished',
  ]) assert.equal(omni.guards[key], false, `Omni-Life.${key}`);
  assert.equal(omni.completionStatus, 'NOT_ACHIEVED');
  assert.equal(assessment.worldBestEstablished, false);
  assert.equal(assessment.completionStatus, 'NOT_ACHIEVED');
  return 'No dataset/model baseline, matched comparison, superiority, or world-best claim is made.';
});

const passed = checks.every((entry) => entry.status === 'PASS');
const result = {
  schemaVersion: '1.0.0-verified-comparator-candidate-verification',
  objective: '世界上最好的主动智能',
  status: passed ? 'PASS' : 'FAIL',
  scope: 'Hash-bound primary-source, official-example scorer, and released aggregate-table recomputation evidence only; not dataset/model inference, author-baseline reproduction, matched comparison, superiority, or world-best proof.',
  manifestPath: `${relativeRoot}/manifest.json`,
  manifestSha256: sha256(fs.readFileSync(manifestPath)),
  checkCount: checks.length,
  passedCount: checks.filter((entry) => entry.status === 'PASS').length,
  failedCount: checks.filter((entry) => entry.status === 'FAIL').length,
  checks,
  completionStatus: 'NOT_ACHIEVED',
  worldBestEstablished: false,
};
console.log(JSON.stringify(result, null, 2));
if (!passed) process.exitCode = 1;
