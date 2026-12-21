import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const repoRoot = path.resolve(process.argv[2] ?? '.');
const assessmentPath = path.join(repoRoot, 'benchmarks/external/comparator-refresh-2026-11-30/assessment.json');
const assessment = JSON.parse(fs.readFileSync(assessmentPath, 'utf8'));
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const benchmarks = new Map(assessment.benchmarks.map((entry) => [entry.benchmark, entry]));
const checks = {
  schema: assessment.schemaVersion === '1.0.0-external-benchmark-assessment-set',
  objective: assessment.objective === '世界上最好的主动智能',
  status: assessment.status === 'RESEARCH_COMPLETE_NO_NEW_QUALIFYING_EXECUTABLE_BENCHMARK',
  benchmarkSet: assessment.benchmarks.length === 3
    && ['DuplexAct-Bench', 'APM-Bench', 'OverAct'].every((name) => benchmarks.has(name)),
  allNoGo: assessment.benchmarks.every((entry) => entry.status === 'NO_GO_STRICT_LOCAL_REPRODUCTION'),
  duplexIdentity: benchmarks.get('DuplexAct-Bench')?.identity?.arxivId === '2609.39446'
    && benchmarks.get('DuplexAct-Bench')?.identity?.repositoryCommit === '2131702cdde686cf38d0e32ad6653224a3cc066f'
    && benchmarks.get('DuplexAct-Bench')?.benchmarkScope?.streamingTrials === 1290
    && benchmarks.get('DuplexAct-Bench')?.benchmarkScope?.evaluatedSystems === 12,
  duplexBehaviorCounts: JSON.stringify(benchmarks.get('DuplexAct-Bench')?.benchmarkScope?.behaviors) === JSON.stringify({
    'Agent Interruption': 240,
    'User Interruption': 240,
    'Interruption Resistance': 280,
    'Active Silence': 160,
    'Proactive Initiation': 160,
    'Agent Backchannel': 210,
  }),
  apmIdentity: benchmarks.get('APM-Bench')?.identity?.arxivId === '2609.37559'
    && benchmarks.get('APM-Bench')?.identity?.version === 'v2'
    && benchmarks.get('APM-Bench')?.identity?.repositoryCommit === '70ea35f6f414e5692bb569a227ebb77fb9cb637c',
  apmCounts: benchmarks.get('APM-Bench')?.benchmarkScope?.sessions === 549
    && benchmarks.get('APM-Bench')?.benchmarkScope?.trajectories === 104
    && benchmarks.get('APM-Bench')?.benchmarkScope?.candidates === 2719,
  overActIdentity: benchmarks.get('OverAct')?.identity?.arxivId === '2610.01508'
    && benchmarks.get('OverAct')?.identity?.officialRepositoryUrlVerified === false
    && benchmarks.get('OverAct')?.identity?.officialDatasetUrlVerified === false,
  overActCounts: benchmarks.get('OverAct')?.benchmarkScope?.episodes === 720
    && benchmarks.get('OverAct')?.benchmarkScope?.domains === 8
    && benchmarks.get('OverAct')?.benchmarkScope?.tools === 48
    && benchmarks.get('OverAct')?.benchmarkScope?.coreRuns === 90720,
  overActHumanEvaluation: benchmarks.get('OverAct')?.humanEvaluation?.sampledBaselineEpisodes === 100
    && benchmarks.get('OverAct')?.humanEvaluation?.results?.unwantedPercent === 71.2
    && benchmarks.get('OverAct')?.humanEvaluation?.results?.neutralPercent === 17.0
    && benchmarks.get('OverAct')?.humanEvaluation?.results?.wantedPercent === 11.8,
  noQualifyingBenchmark: assessment.crossBenchmarkDecision?.newQualifyingBenchmarkFound === false
    && assessment.crossBenchmarkDecision?.researchComplete === true
    && assessment.crossBenchmarkDecision?.strictLocalReproductionFeasibleNow === false,
  guardsFailClosed: Object.values(assessment.guards).every((value) => value === false),
  sourceSnapshotCount: assessment.sourceInspection?.snapshots?.length === 7,
  sourceSnapshotsCanonical: Array.isArray(assessment.sourceInspection?.snapshots)
    && assessment.sourceInspection.snapshots.every((entry) => typeof entry.path === 'string'
      && entry.path.startsWith('benchmarks/external/comparator-refresh-2026-11-30/sources/')
      && !entry.path.split('/').includes('..')
      && /^[a-f0-9]{64}$/.test(entry.sha256)),
  sourceSnapshotsExistAndMatch: Array.isArray(assessment.sourceInspection?.snapshots)
    && assessment.sourceInspection.snapshots.every((entry) => {
      const file = path.join(repoRoot, entry.path);
      return fs.existsSync(file) && fs.statSync(file).isFile() && sha256(fs.readFileSync(file)) === entry.sha256;
    }),
  failedDatasetFetchesPreserved: assessment.sourceInspection?.failedFetches?.length === 2
    && assessment.sourceInspection.failedFetches.includes('https://huggingface.co/datasets/Jianguo-Huang11/APM-Bench')
    && assessment.sourceInspection.failedFetches.includes('https://huggingface.co/api/datasets/Jianguo-Huang11/APM-Bench'),
  completionNotAchieved: assessment.completionAudit?.status === 'NOT_ACHIEVED'
    && assessment.completionAudit?.worldBestEstablished === false,
};
const passed = Object.values(checks).every(Boolean);
const result = {
  status: passed ? 'PASS' : 'FAIL',
  assessmentPath: path.relative(repoRoot, assessmentPath).split(path.sep).join('/'),
  assessmentSha256: sha256(fs.readFileSync(assessmentPath)),
  checkCount: Object.keys(checks).length,
  checks,
  scope: 'Comparator assessment identity, fail-closed claims, and fetched-source snapshot integrity only; not benchmark execution, author-result reproduction, local superiority, or world-best evidence.',
};
console.log(JSON.stringify(result, null, 2));
if (!passed) process.exitCode = 1;
