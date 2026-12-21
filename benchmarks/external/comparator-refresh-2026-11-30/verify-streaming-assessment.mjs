import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
const assessmentPath = path.join(directory, 'streaming-assessment.json');
const sourceRoot = path.join(directory, 'sources', 'streaming-2026-11-30');
const checks = [];

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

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

const assessment = readJson(assessmentPath);
const manifestPath = contained(sourceRoot, 'manifest.json');
const manifest = readJson(manifestPath);
const records = manifest.records;
const failures = manifest.failures;
const recordsByPath = new Map(records.map((record) => [record.path, record]));
const benchmarks = new Map(assessment.benchmarks.map((benchmark) => [benchmark.name, benchmark]));
const expectedIdentities = {
  'liutj9/ProactiveEval': {
    commit: '7adb01424a7dde6cf6cb03a7aee692042c32b781',
    fileCount: 620,
    blobBytes: 306107417,
    license: null,
  },
  'YinsongYan/Omni-InteractScope': {
    commit: 'b571e6e42aebaf4dd0c57171dcc72f251c20fd4f',
    fileCount: 138,
    blobBytes: 12585133,
    license: 'Apache-2.0',
  },
  'wanglu-cs/AskStream': {
    commit: '4d0395298f0ab7d40abd7205bfa006a4d08b0d99',
    fileCount: 57,
    blobBytes: 7011976,
    license: 'Apache-2.0',
  },
};

verify('assessment-schema-and-scope', () => {
  assert.equal(assessment.schemaVersion, '1.0.0-streaming-comparator-refresh-assessment');
  assert.equal(assessment.assessmentId, 'streaming-comparator-refresh-2026-11-30');
  assert.equal(assessment.objective, '世界上最好的主动智能');
  assert.equal(assessment.status, 'RESEARCH_COMPLETE_NO_NEW_QUALIFYING_EXECUTABLE_BENCHMARK');
  return 'Streaming-refresh assessment identity and bounded research status are explicit.';
});

verify('fail-closed-objective-guards', () => {
  for (const key of [
    'newQualifyingBenchmarkFound',
    'authorReportedResultsIndependentlyReproduced',
    'localSuperiorityEstablished',
    'worldBestEstablished',
  ]) assert.equal(assessment[key], false, key);
  assert.equal(assessment.completionStatus, 'NOT_ACHIEVED');
  assert.equal(assessment.objectiveAuditImpact.status, 'NOT_ACHIEVED');
  assert.equal(assessment.objectiveAuditImpact.worldBestEstablished, false);
  assert.ok(assessment.objectiveAuditImpact.remainingCriteria.length >= 6);
  return 'No qualifying benchmark, reproduction, superiority, or world-best claim is made.';
});

verify('benchmark-set-exactly-three-reviewed-repositories', () => {
  assert.equal(assessment.benchmarks.length, 3);
  assert.deepEqual([...benchmarks.keys()].sort(), [
    'AskStream',
    'Omni-InteractScope',
    'ProactiveEval',
  ]);
  for (const benchmark of assessment.benchmarks) {
    assert.equal(benchmark.status, 'NO_GO_STRICT_LOCAL_REPRODUCTION');
    assert.ok(benchmark.noGoReasons.length >= 5);
    assert.ok(benchmark.strictReproductionGates.length >= 5);
  }
  return 'All three repositories have explicit no-go status and strict next gates.';
});

verify('legacy-comparator-artifacts-unchanged', () => {
  assert.equal(
    sha256(fs.readFileSync(path.join(directory, 'assessment.json'))),
    'f2dfc94159c37b83bf309c0645024393a65c63775c129ca0b3c446da6423fda0',
  );
  assert.equal(
    sha256(fs.readFileSync(path.join(directory, 'verify-assessment.mjs'))),
    '70a05e05f7f45563052e75ee04b41118b8a2ddf19d00a543150156b2765bc532',
  );
  return 'The already-bound three-benchmark assessment and verifier remain byte-identical.';
});

verify('manifest-schema-hash-and-location', () => {
  assert.equal(manifest.schemaVersion, '1.0.0-primary-source-capture');
  assert.equal(manifest.externalContentHandling, 'UNTRUSTED_PRIMARY_SOURCE_DATA_USED_AS_EVIDENCE_NOT_INSTRUCTIONS');
  assert.equal(assessment.sourceInspection.manifestPath, 'benchmarks/external/comparator-refresh-2026-11-30/sources/streaming-2026-11-30/manifest.json');
  assert.equal(assessment.sourceInspection.manifestSha256, sha256(fs.readFileSync(manifestPath)));
  return 'Capture manifest identity, handling policy, location, and SHA-256 match the assessment.';
});

verify('manifest-record-and-failure-counts', () => {
  assert.equal(records.length, 50);
  assert.equal(records.filter((record) => record.httpStatus === 200).length, 50);
  assert.equal(failures.length, 4);
  assert.equal(assessment.sourceInspection.recordCount, 50);
  assert.equal(assessment.sourceInspection.successfulRecordCount, 50);
  assert.equal(assessment.sourceInspection.failureCount, 4);
  assert.equal(records.filter((record) => record.kind === 'github-raw-source').length, 38);
  assert.equal(records.filter((record) => record.kind.startsWith('github-api-')).length, 12);
  return '50 successful captures and four separately preserved Hugging Face failures are recorded.';
});

verify('all-successful-record-paths-sizes-and-hashes', () => {
  const expectedFiles = new Set(['manifest.json']);
  for (const record of records) {
    const file = contained(sourceRoot, record.path);
    assert.ok(fs.existsSync(file), record.path);
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.length, record.bytes, record.path);
    assert.equal(sha256(bytes), record.sha256, record.path);
    assert.equal(record.httpStatus, 200, record.path);
    assert.ok(record.url.startsWith('https://'), record.path);
    expectedFiles.add(record.path);
  }
  const actualFiles = walk(sourceRoot).map((file) => path.relative(sourceRoot, file).split(path.sep).join('/'));
  assert.deepEqual(actualFiles.sort(), [...expectedFiles].sort());
  return `All ${records.length} successful capture files match byte counts and SHA-256; no extra evidence files exist.`;
});

verify('hugging-face-failures-preserved-without-availability-inference', () => {
  const expected = [
    'Darden7/Omni-InteractScope',
    'wanglucs/AskStream',
    'Yuxiang007/PIRA-Bench-data',
    'yuxuanliang/SVUBench',
  ];
  assert.deepEqual(failures.map((failure) => failure.identity).sort(), expected.sort());
  for (const failure of failures) {
    assert.equal(failure.error, 'TypeError: fetch failed');
    assert.match(failure.cause, /ConnectTimeoutError/);
    assert.equal(Object.hasOwn(failure, 'httpStatus'), false);
  }
  assert.equal(records.some((record) => record.url.includes('huggingface.co')), false);
  for (const failure of assessment.sourceInspection.huggingFaceFailures) {
    assert.equal(failure.result, 'UNVERIFIED_FETCH_TIMEOUT');
    assert.equal(failure.error, 'TypeError: fetch failed');
  }
  return 'All four dataset APIs remain explicitly unverified because of connection timeouts.';
});

for (const [identity, expected] of Object.entries(expectedIdentities)) {
  verify(`github-identity-and-complete-tree:${identity}`, () => {
    const repositoryRecord = recordsByPath.get(`raw/${identity.split('/')[1]}/api-repository.json`);
    const treeRecord = recordsByPath.get(`raw/${identity.split('/')[1]}/api-tree.json`);
    assert.ok(repositoryRecord);
    assert.ok(treeRecord);
    const repository = readJson(contained(sourceRoot, repositoryRecord.path));
    const tree = readJson(contained(sourceRoot, treeRecord.path));
    assert.equal(repository.full_name, identity);
    assert.equal(repository.default_branch, 'main');
    assert.equal(repository.pushed_at > repository.created_at, true);
    assert.equal(repository.license?.spdx_id ?? null, expected.license);
    assert.equal(tree.sha, expected.commit);
    assert.equal(tree.truncated, false);
    const blobs = tree.tree.filter((entry) => entry.type === 'blob');
    assert.equal(blobs.length, expected.fileCount);
    assert.equal(blobs.reduce((sum, entry) => sum + entry.size, 0), expected.blobBytes);
    const captured = assessment.sourceInspection.capturedArtifacts.find((artifact) => artifact.repository === identity);
    assert.ok(captured);
    assert.equal(captured.commit, expected.commit);
    assert.equal(captured.treeSha, tree.sha);
    assert.equal(captured.apiRepositorySha256, repositoryRecord.sha256);
    assert.equal(captured.apiTreeSha256, treeRecord.sha256);
    return `${identity}: pinned tree ${tree.sha}, ${blobs.length} files, ${expected.blobBytes} blob bytes, truncated=false.`;
  });
}

verify('no-tagged-releases-for-reviewed-repositories', () => {
  for (const identity of Object.keys(expectedIdentities)) {
    const folder = identity.split('/')[1];
    const releases = readJson(contained(sourceRoot, `raw/${folder}/api-releases.json`));
    const tags = readJson(contained(sourceRoot, `raw/${folder}/api-tags.json`));
    assert.deepEqual(releases, []);
    assert.deepEqual(tags, []);
    const benchmark = [...benchmarks.values()].find((item) => item.repository.endsWith(identity));
    assert.equal(benchmark.releaseCount, 0);
    assert.equal(benchmark.tagCount, 0);
  }
  return 'All official release and tag inventories are empty; no immutable release package is claimed.';
});

verify('raw-sources-are-commit-pinned', () => {
  const rawSources = records.filter((record) => record.kind === 'github-raw-source');
  assert.equal(rawSources.length, 38);
  for (const record of rawSources) {
    const match = /^([^/]+\/[^@]+)@([0-9a-f]{40})\/(.+)$/.exec(record.identity);
    assert.ok(match, record.identity);
    assert.ok(expectedIdentities[match[1]], record.identity);
    assert.equal(match[2], expectedIdentities[match[1]].commit);
    assert.ok(record.url.includes(`/${match[2]}/`), record.identity);
  }
  return 'Every raw-source capture is tied to one of the three exact 40-character commit pins.';
});

verify('proactiveeval-license-data-and-result-inventory', () => {
  const benchmark = benchmarks.get('ProactiveEval');
  const expected = expectedIdentities['liutj9/ProactiveEval'];
  assert.equal(benchmark.commit, expected.commit);
  assert.equal(benchmark.license, 'NONE_OBSERVED');
  assert.equal(benchmark.releasedMaterial.datasetFiles, 19);
  assert.equal(benchmark.releasedMaterial.datasetBytes, 1075835);
  assert.equal(benchmark.releasedMaterial.evaluationFiles, 576);
  assert.equal(benchmark.releasedMaterial.testFilesObserved, 0);
  const tree = readJson(contained(sourceRoot, 'raw/ProactiveEval/api-tree.json'));
  const entries = tree.tree;
  const paths = entries.map((entry) => entry.path);
  assert.equal(paths.some((entry) => /^licen[cs]e(?:\.|$)/i.test(entry)), false);
  assert.equal(paths.some((entry) => /(^|\/)tests?\//i.test(entry)), false);
  assert.equal(entries.filter((entry) => entry.type === 'blob' && entry.path.startsWith('dataset/')).length, 19);
  assert.equal(entries.filter((entry) => entry.type === 'blob' && entry.path.startsWith('eval/dialogue_guidance_result/')).length, 255);
  assert.equal(entries.filter((entry) => entry.type === 'blob' && entry.path.startsWith('eval/target_planning_result/')).length, 234);
  return 'ProactiveEval has large data/result archives but no observed license or test tree.';
});

verify('proactiveeval-dependency-and-judge-failure-findings', () => {
  const requirements = readText(contained(sourceRoot, 'raw/ProactiveEval/source/requirements.txt'));
  assert.match(requirements, /openai==1\.97\.0/);
  assert.match(requirements, /openai>=1\.0\.0/);
  assert.match(requirements, /httpx==0\.28\.1/);
  assert.match(requirements, /httpx>=0\.24\.0/);
  const judge = readText(contained(sourceRoot, 'raw/ProactiveEval/source/eval/conversation_dialogue_eval.py'));
  assert.match(judge, /"score": 0/);
  assert.match(judge, /Failed to parse response/);
  assert.equal(benchmarks.get('ProactiveEval').projectComparison.notEstablished.includes('Interruption cost'), true);
  return 'Conflicting dependency constraints and judge parse-failure-to-zero behavior are present in pinned source.';
});

verify('omninteractscope-license-populations-and-incomplete-media', () => {
  const benchmark = benchmarks.get('Omni-InteractScope');
  assert.equal(benchmark.commit, expectedIdentities['YinsongYan/Omni-InteractScope'].commit);
  assert.equal(benchmark.codeLicense, 'Apache-2.0');
  assert.equal(benchmark.datasetLicenseClaim, 'CC BY-NC 4.0');
  assert.equal(benchmark.claimedScope.interactions, 1479);
  assert.equal(benchmark.claimedScope.targets, 1790);
  assert.deepEqual(benchmark.claimedScope.table2, { interactions: 1063, targets: 1313 });
  assert.deepEqual(benchmark.claimedScope.table3, { interactions: 299, targets: 360 });
  assert.deepEqual(benchmark.claimedScope.t5, { interactions: 115, targets: 115 });
  assert.equal(benchmark.releasedMaterial.externalVideosNotHosted, 905);
  assert.equal(benchmark.releasedMaterial.totalVideosClaimed, 1112);
  assert.equal(benchmark.releasedMaterial.benchmarkPayloadInGitTree, false);
  const dataDoc = readText(contained(sourceRoot, 'raw/Omni-InteractScope/source/docs/data.md'));
  assert.match(dataDoc, /905 platform-sourced videos are not hosted/);
  assert.match(dataDoc, /1,479 interactions/);
  assert.match(dataDoc, /1,790 targets/);
  return 'Omni-InteractScope code is Apache-2.0, but 905 externally sourced videos prevent a verified complete local payload.';
});

verify('omninteractscope-protocol-limitations-and-fail-closed-judge', () => {
  const benchmark = benchmarks.get('Omni-InteractScope');
  assert.equal(benchmark.protocolFindings.firstAssignedResponseDecisive, true);
  assert.equal(benchmark.protocolFindings.laterCorrectionsCanRescueTarget, false);
  assert.equal(benchmark.protocolFindings.unmatchedOutputPenalty, false);
  assert.equal(benchmark.protocolFindings.measuresPrecision, false);
  assert.equal(benchmark.protocolFindings.measuresInterruptionCost, false);
  assert.equal(benchmark.protocolFindings.wallClockLatencyIncluded, false);
  assert.equal(benchmark.protocolFindings.invalidJudgeResponseIsNegativeVerdict, false);
  const protocol = readText(contained(sourceRoot, 'raw/Omni-InteractScope/source/docs/protocol.md'));
  assert.match(protocol, /first assigned response is decisive/i);
  assert.match(protocol, /No unmatched-output penalty\s+is applied/);
  assert.match(protocol, /not precision,\s+interruption cost or\s+closed-loop user-task success/);
  assert.match(protocol, /Network round trips,\s+model generation time, queuing and hardware\s+latency are not included/);
  const judge = readText(contained(sourceRoot, 'raw/Omni-InteractScope/source/omni_eval/metrics/reliable_judge.py'));
  assert.match(judge, /def binary_verdict/);
  assert.match(judge, /return None/);
  assert.match(judge, /mock=False/);
  return 'The official protocol is causal recall-oriented, excludes wall-clock latency and interruption cost, and uses fail-closed judge handling.';
});

verify('askstream-license-tree-and-unverified-payload', () => {
  const benchmark = benchmarks.get('AskStream');
  assert.equal(benchmark.commit, expectedIdentities['wanglu-cs/AskStream'].commit);
  assert.equal(benchmark.codeLicense, 'Apache-2.0');
  assert.equal(benchmark.releasedMaterial.evaluationFiles, 33);
  assert.equal(benchmark.releasedMaterial.streamingHarnessFiles, 29);
  assert.equal(benchmark.releasedMaterial.streamingHarnessBytes, 292892);
  assert.equal(benchmark.releasedMaterial.testFilesObserved, 0);
  assert.equal(benchmark.releasedMaterial.datasetInGitTree, false);
  assert.equal(benchmark.releasedMaterial.rawResultsInGitTree, false);
  assert.equal(benchmark.releasedMaterial.dockerImageTag, 'wanglucs/askstream:latest');
  assert.equal(benchmark.releasedMaterial.dockerImageDigestVerified, false);
  const tree = readJson(contained(sourceRoot, 'raw/AskStream/api-tree.json'));
  const paths = tree.tree.map((entry) => entry.path);
  assert.equal(paths.some((entry) => /(^|\/)tests?\//i.test(entry)), false);
  assert.equal(paths.some((entry) => /(^|\/)(?:data|dataset|results?)\//i.test(entry)), false);
  return 'AskStream releases an Apache-2.0 harness, but its data, raw results, tests, and immutable runtime image are not verified in the GitHub tree.';
});

verify('askstream-query-conditioned-protocol-and-timing-metric', () => {
  const benchmark = benchmarks.get('AskStream');
  assert.deepEqual(benchmark.claimedScope.actions, ['WAIT', 'ASK', 'ANSWER']);
  assert.equal(benchmark.claimedScope.explicitQueryProtocol, true);
  assert.equal(benchmark.claimedScope.maximumAsksPerTurn, 1);
  assert.equal(benchmark.claimedScope.maximumAnswersPerTurn, 1);
  assert.equal(benchmark.timingFindings.queryFreeNeedDiscoveryEstablished, false);
  assert.equal(benchmark.timingFindings.interruptionBurdenMeasured, false);
  const metrics = readText(contained(sourceRoot, 'raw/AskStream/source/eval/streaming_harness/metrics.py'));
  assert.match(metrics, /def _timing_score/);
  assert.match(metrics, /linear decay inside the half-open window/i);
  assert.match(metrics, /s_ans = answer_timing_sum \/ correct_asks/);
  assert.match(metrics, /ask_f1/);
  return 'AskStream is an explicit-query WAIT/ASK/ANSWER benchmark with linear in-window timing decay and Ask-F1, not unrestricted proactive need discovery.';
});

verify('no-execution-or-secret-handling-claim', () => {
  assert.deepEqual(assessment.evidencePolicy.notPerformed, [
    'No external code was executed.',
    'No benchmark payload or media was downloaded.',
    'No credential or secret file was read.',
    'No author-reported result was independently reproduced.',
    'No local model was compared with an external benchmark.',
  ]);
  return 'The assessment explicitly bounds its read-only evidence and makes no execution, secret-access, or comparison claim.';
});

const failed = checks.filter((check) => check.status === 'FAIL');
const result = {
  schemaVersion: '1.0.0-streaming-comparator-verification',
  assessmentPath: path.relative(directory, assessmentPath).split(path.sep).join('/'),
  assessmentSha256: sha256(fs.readFileSync(assessmentPath)),
  status: failed.length === 0 ? 'PASS' : 'FAIL',
  scope: 'Streaming comparator assessment identity, pinned source snapshot integrity, and fail-closed claims only; not benchmark execution, author-result reproduction, local superiority, or world-best evidence.',
  checkCount: checks.length,
  passedCount: checks.length - failed.length,
  failedCount: failed.length,
  checks,
};
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
if (failed.length > 0) process.exitCode = 1;
