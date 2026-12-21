import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
const assessmentPath = path.join(directory, 'pira-svu-assessment.json');
const sourceRoot = path.join(directory, 'sources', 'pira-svu-2026-11-30');
const checks = [];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const readText = (file) => fs.readFileSync(file, 'utf8');

function verify(id, run) {
  try {
    checks.push({ id, status: 'PASS', detail: run() ?? null });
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

function textFromHtml(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ');
}

const assessment = readJson(assessmentPath);
const manifestPath = contained(sourceRoot, 'manifest.json');
const manifest = readJson(manifestPath);
const records = manifest.records;
const failures = manifest.failures;
const recordsByPath = new Map(records.map((record) => [record.path, record]));
const benchmarks = new Map(assessment.benchmarks.map((benchmark) => [benchmark.name, benchmark]));
const expectedSvuCommit = 'cea8f5380975571ce3ff758cc38b8eb74a6e61e3';

verify('assessment-schema-and-fail-closed-flags', () => {
  assert.equal(assessment.schemaVersion, '1.0.0-proactive-comparator-supplement-assessment');
  assert.equal(assessment.assessmentId, 'pira-svu-comparator-supplement-2026-11-30');
  assert.equal(assessment.objective, '世界上最好的主动智能');
  assert.equal(assessment.status, 'RESEARCH_COMPLETE_NO_NEW_QUALIFYING_EXECUTABLE_BENCHMARK');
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
  return 'Assessment identity and all objective guards are fail-closed.';
});

verify('benchmark-set-and-no-go-gates', () => {
  assert.equal(assessment.benchmarks.length, 2);
  assert.deepEqual([...benchmarks.keys()].sort(), ['PIRA-Bench', 'SVUBench']);
  for (const benchmark of assessment.benchmarks) {
    assert.equal(benchmark.status, 'NO_GO_STRICT_LOCAL_REPRODUCTION');
    assert.ok(benchmark.noGoReasons.length >= 6);
    assert.ok(benchmark.strictReproductionGates.length >= 5);
    assert.ok(benchmark.comparabilityFindings.notEstablished.includes('Independent superiority'));
  }
  return 'Exactly two supplemental benchmarks are assessed, both with explicit no-go gates.';
});

verify('manifest-schema-hash-and-location', () => {
  assert.equal(manifest.schemaVersion, '1.0.0-primary-source-capture');
  assert.equal(manifest.externalContentHandling, 'UNTRUSTED_PRIMARY_SOURCE_DATA_USED_AS_EVIDENCE_NOT_INSTRUCTIONS');
  assert.equal(assessment.sourceInspection.manifestPath, 'benchmarks/external/comparator-refresh-2026-11-30/sources/pira-svu-2026-11-30/manifest.json');
  assert.equal(assessment.sourceInspection.manifestSha256, sha256(fs.readFileSync(manifestPath)));
  return 'Capture manifest identity, handling policy, location, and SHA-256 match the assessment.';
});

verify('manifest-record-and-failure-counts', () => {
  assert.equal(records.length, 9);
  assert.equal(records.filter((record) => record.httpStatus === 200).length, 9);
  assert.equal(failures.length, 2);
  assert.equal(records.filter((record) => record.kind === 'github-raw-source').length, 2);
  assert.equal(assessment.sourceInspection.recordCount, 9);
  assert.equal(assessment.sourceInspection.successfulRecordCount, 9);
  assert.equal(assessment.sourceInspection.failureCount, 2);
  assert.equal(assessment.sourceInspection.githubRawSourceCount, 2);
  return 'Nine successful captures and two separately preserved dataset failures are recorded.';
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
  return 'All nine capture files match byte counts and SHA-256; no extra evidence files exist.';
});

verify('hugging-face-failures-preserved-without-availability-inference', () => {
  const expected = ['Yuxiang007/PIRA-Bench-data', 'yuxuanliang/SVUBench'];
  assert.deepEqual(failures.map((failure) => failure.identity).sort(), expected.sort());
  for (const failure of failures) {
    assert.equal(failure.kind, 'huggingface-api-dataset');
    assert.equal(failure.error, 'fetch failed');
    assert.match(failure.cause, /Connect Timeout Error/);
    assert.equal(Object.hasOwn(failure, 'httpStatus'), false);
  }
  assert.equal(records.some((record) => record.url.includes('huggingface.co')), false);
  for (const failure of assessment.sourceInspection.huggingFaceFailures) {
    assert.equal(failure.result, 'UNVERIFIED_FETCH_TIMEOUT');
    assert.equal(failure.error, 'fetch failed');
  }
  return 'Both dataset APIs remain explicitly unverified because of connection timeouts.';
});

verify('pira-project-page-is-leaderboard-and-submission-portal', () => {
  const record = recordsByPath.get('raw/PIRA/project-page.html');
  assert.ok(record);
  const html = readText(contained(sourceRoot, record.path));
  assert.match(html, /PIRA Benchmark Leaderboard/);
  assert.match(html, /huggingface\.co\/datasets\/Yuxiang007\/PIRA-Bench-data/);
  assert.match(html, /arxiv\.org\/abs\/2603\.08013/);
  assert.match(html, /Evaluate Your Agent/);
  assert.equal(/github\.com/i.test(html), false);
  assert.equal(benchmarks.get('PIRA-Bench').officialExecutableRepositoryVerified, false);
  return 'The official page links the paper and dataset but exposes no verified executable repository.';
});

verify('pira-paper-scope-judge-and-metrics', () => {
  const record = recordsByPath.get('raw/PIRA/paper.html');
  assert.ok(record);
  const text = textFromHtml(readText(contained(sourceRoot, record.path)));
  const benchmark = benchmarks.get('PIRA-Bench');
  assert.equal(benchmark.paper, 'arXiv:2603.08013v1');
  assert.equal(benchmark.claimedScope.trajectories, 100);
  assert.equal(benchmark.claimedScope.userProfilesPerTrajectory, 3);
  assert.equal(benchmark.claimedScope.averageScreenshotsPerTrajectory, 33);
  assert.deepEqual(benchmark.claimedScope.scenarioTypes, [
    'Direct intent recommendation',
    'Profile-dependent prediction',
    'Noise rejection',
  ]);
  assert.equal(benchmark.claimedScope.judge, 'Gemini-3-flash');
  assert.match(text, /100 real-world, multi-step trajectories with 3 user profiles each/);
  assert.match(text, /direct intent recommendation, profile-dependent prediction, and noise rejection/);
  assert.match(text, /Gemini-3-flash is utilized to semantically compare/);
  assert.match(text, /Average Intent F1 Score/);
  assert.match(text, /Normalized False Positive Score/);
  assert.match(text, /Final Score multiplicatively/);
  return 'PIRA paper scope, Gemini-3-flash judge, and metric definitions match the assessment.';
});

verify('pira-ground-truth-is-annotation-not-deployment-trust', () => {
  const text = textFromHtml(readText(contained(sourceRoot, 'raw/PIRA/paper.html')));
  const benchmark = benchmarks.get('PIRA-Bench');
  assert.match(benchmark.claimedScope.groundTruth, /Three independent human annotators/);
  assert.match(benchmark.claimedScope.groundTruth, /majority agreement/);
  assert.match(text, /three independent humans/);
  assert.match(text, /at least two out of the three annotators/);
  assert.ok(benchmark.noGoReasons.some((reason) => reason.includes('annotation study')));
  assert.ok(benchmark.comparabilityFindings.notEstablished.includes('Real human deployment trust'));
  return 'Human annotation and the human performance reference are not misclassified as deployment trust.';
});

verify('pira-github-search-does-not-verify-official-code', () => {
  const search = readJson(contained(sourceRoot, 'raw/PIRA/api-repository-search.json'));
  assert.equal(search.total_count, 1);
  assert.equal(search.incomplete_results, false);
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0].full_name, 'pirate-bench/pirate-bench.github.io');
  assert.equal(search.items[0].description, 'My personal website');
  assert.equal(search.items[0].license, null);
  assert.equal(benchmarks.get('PIRA-Bench').officialExecutableRepositoryVerified, false);
  return 'The captured repository search does not identify an official PIRA-Bench executable release.';
});

verify('svu-repository-identity-and-license', () => {
  const repository = readJson(contained(sourceRoot, 'raw/SVUBench/api-repository.json'));
  const benchmark = benchmarks.get('SVUBench');
  assert.equal(repository.full_name, 'Lyxxx1211/SVUBench');
  assert.equal(repository.private, false);
  assert.equal(repository.default_branch, 'main');
  assert.equal(repository.language, 'HTML');
  assert.equal(repository.license?.spdx_id, 'MIT');
  assert.equal(benchmark.repository, 'https://github.com/Lyxxx1211/SVUBench');
  assert.equal(benchmark.commit, expectedSvuCommit);
  assert.equal(benchmark.codeLicense, 'MIT');
  return 'SVUBench repository identity, default branch, HTML language, and MIT license are pinned.';
});

verify('svu-complete-tree-is-static-project-site', () => {
  const tree = readJson(contained(sourceRoot, 'raw/SVUBench/api-tree.json'));
  const benchmark = benchmarks.get('SVUBench');
  assert.equal(tree.sha, expectedSvuCommit);
  assert.equal(tree.truncated, false);
  const blobs = tree.tree.filter((entry) => entry.type === 'blob');
  const count = (regex) => blobs.filter((entry) => regex.test(entry.path)).length;
  assert.equal(blobs.length, 33);
  assert.equal(blobs.reduce((sum, entry) => sum + entry.size, 0), 73111591);
  assert.equal(count(/\.mp4$/), 10);
  assert.equal(count(/\.webp$/), 11);
  assert.equal(count(/\.pdf$/), 4);
  assert.equal(count(/\.svg$/), 5);
  assert.equal(count(/\.html$/), 1);
  assert.equal(count(/\.md$/), 1);
  assert.equal(count(/license/i), 1);
  assert.equal(count(/\.py$/), 0);
  assert.equal(count(/\.js$/), 0);
  assert.equal(count(/\.json$/), 0);
  assert.equal(count(/(^|\/)tests?\//i), 0);
  assert.equal(benchmark.repositoryFileCount, 33);
  assert.equal(benchmark.repositoryBlobBytes, 73111591);
  assert.equal(benchmark.releasedMaterial.benchmarkPayloadInGitTree, false);
  return 'The complete 33-file tree contains static assets and examples, with no benchmark code, data, or tests.';
});

verify('svu-no-tagged-release', () => {
  assert.deepEqual(readJson(contained(sourceRoot, 'raw/SVUBench/api-releases.json')), []);
  assert.deepEqual(readJson(contained(sourceRoot, 'raw/SVUBench/api-tags.json')), []);
  assert.equal(benchmarks.get('SVUBench').releaseCount, 0);
  assert.equal(benchmarks.get('SVUBench').tagCount, 0);
  return 'SVUBench release and tag inventories are empty; no immutable release package is claimed.';
});

verify('svu-raw-sources-are-commit-pinned', () => {
  const rawSources = records.filter((record) => record.kind === 'github-raw-source');
  assert.equal(rawSources.length, 2);
  for (const record of rawSources) {
    const match = /^([^/]+\/[^@]+)@([0-9a-f]{40})\/(.+)$/.exec(record.identity);
    assert.ok(match, record.identity);
    assert.equal(match[1], 'Lyxxx1211/SVUBench');
    assert.equal(match[2], expectedSvuCommit);
    assert.ok(record.url.includes(`/${expectedSvuCommit}/`), record.identity);
  }
  return 'Both raw-source captures are tied to the exact 40-character SVUBench commit pin.';
});

verify('svu-readme-and-project-page-are-demonstrations', () => {
  const readme = readText(contained(sourceRoot, 'raw/SVUBench/source/README.md'));
  const html = readText(contained(sourceRoot, 'raw/SVUBench/source/index.html'));
  const benchmark = benchmarks.get('SVUBench');
  assert.match(readme, /Project website/);
  assert.match(readme, /python3 -m http\.server 8000/);
  assert.match(html, /ten proactive tasks, Basic and Trajectory modes, and the Proactive Response Score/);
  assert.match(html, /Ten tasks, in action/);
  assert.equal(benchmark.claimedScope.tasks, 10);
  assert.deepEqual(benchmark.claimedScope.interactionModes, ['Basic', 'Trajectory']);
  assert.equal(benchmark.claimedScope.durationTiers, 4);
  assert.equal(benchmark.claimedScope.metric, 'Proactive Response Score');
  assert.equal(benchmark.claimedScope.projectPageExamples, 10);
  return 'The pinned README and project page describe a static site and interactive examples, not execution.';
});

verify('no-execution-or-secret-handling-claim', () => {
  assert.deepEqual(assessment.evidencePolicy.notPerformed, [
    'No external code was executed.',
    'No benchmark payload or media was downloaded.',
    'No credential or secret file was read.',
    'No author-reported result was independently reproduced.',
    'No local model was compared with an external benchmark.',
  ]);
  return 'The assessment explicitly bounds its read-only evidence and makes no execution or comparison claim.';
});

const failed = checks.filter((check) => check.status === 'FAIL');
const result = {
  schemaVersion: '1.0.0-proactive-comparator-supplement-verification',
  assessmentPath: path.relative(directory, assessmentPath).split(path.sep).join('/'),
  assessmentSha256: sha256(fs.readFileSync(assessmentPath)),
  status: failed.length === 0 ? 'PASS' : 'FAIL',
  scope: 'PIRA/SVUBench assessment identity, pinned source snapshot integrity, and fail-closed claims only; not benchmark execution, author-result reproduction, local superiority, or world-best evidence.',
  checkCount: checks.length,
  passedCount: checks.length - failed.length,
  failedCount: failed.length,
  checks,
};
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
if (failed.length > 0) process.exitCode = 1;
