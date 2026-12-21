import fs from 'node:fs';
import { independentGrade } from '../benchmarks/proactive/long-horizon-score.mjs';
import { checkOccurrenceCases } from '../benchmarks/proactive/long-horizon-cases.mjs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  CONFIG,
  buildPublicScenario,
  buildTruth,
  buildWorld,
  gradeOccurrences,
  runPolicy,
  sha256,
  stable,
} from '../benchmarks/proactive/long-horizon.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmarkDir = path.join(repoRoot, 'benchmarks/proactive');
const publicFile = path.join(benchmarkDir, 'long-horizon.worlds.json');
const truthFile = path.join(benchmarkDir, 'long-horizon.truth.json');
const reportFile = path.join(benchmarkDir, 'long-horizon-report.json');
const trajectoryFile = path.join(benchmarkDir, 'long-horizon-trajectories.json.gz');
const bannedPublicKeys = new Set(['cueAt', 'notBefore', 'cancelledAt', 'reschedule', 'dependency', 'permissionBlocked', 'transientFailures', 'expected']);
const fileHash = (file) => sha256(fs.readFileSync(file));
const equal = (left, right) => stable(left) === stable(right);
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
let passed = 0;
const failures = [];
function check(condition, label, evidence) {
  if (condition) passed += 1;
  else failures.push(`${label}${evidence === undefined ? '' : `:${typeof evidence === 'string' ? evidence : JSON.stringify(evidence)}`}`);
}
function findBanned(value, location = 'public') {
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      const found = findBanned(entry, `${location}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  for (const [key, entry] of Object.entries(value)) {
    if (bannedPublicKeys.has(key)) return `${location}.${key}`;
    const found = findBanned(entry, `${location}.${key}`);
    if (found) return found;
  }
  return null;
}
function signTest(deltas) {
  const nonzero = deltas.filter((value) => Math.abs(value) > 1e-12);
  const wins = nonzero.filter((value) => value > 0).length;
  const n = nonzero.length;
  const k = Math.min(wins, n - wins);
  let tail = 0;
  for (let index = 0; index <= k; index += 1) tail += combination(n, index);
  return Math.min(1, 2 * tail / 2 ** n);
}
function combination(n, k) {
  let value = 1;
  for (let index = 1; index <= k; index += 1) value = value * (n - k + index) / index;
  return value;
}
function bootstrap(deltas) {
  let state = CONFIG.bootstrapSeed >>> 0;
  const random = () => {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
  const values = [];
  for (let index = 0; index < CONFIG.bootstrapIterations; index += 1) values.push(mean(deltas.map(() => deltas[Math.floor(random() * deltas.length)])));
  values.sort((left, right) => left - right);
  return [values[Math.floor(0.025 * values.length)], values[Math.floor(0.975 * values.length) - 1]];
}
function independentComparison(results, left, right) {
  const a = new Map(results.filter((entry) => entry.policy === left).map((entry) => [entry.seed, entry.grade.f1]));
  const b = new Map(results.filter((entry) => entry.policy === right).map((entry) => [entry.seed, entry.grade.f1]));
  const deltas = CONFIG.worldSeeds.map((seed) => a.get(seed) - b.get(seed));
  return {
    meanF1Delta: mean(deltas),
    wins: deltas.filter((value) => value > 1e-12).length,
    losses: deltas.filter((value) => value < -1e-12).length,
    ties: deltas.filter((value) => Math.abs(value) <= 1e-12).length,
    signTestP: signTest(deltas),
    bootstrap95: bootstrap(deltas),
  };
}
function independentSummary(results, policy) {
  const selected = results.filter((entry) => entry.policy === policy);
  const sum = (key) => selected.reduce((total, entry) => total + entry.grade[key], 0);
  const tp = sum('tp');
  const fp = sum('fp');
  const fn = sum('fn');
  return {
    worlds: selected.length, tp, fp, fn,
    precision: tp + fp === 0 ? 0 : tp / (tp + fp),
    recall: tp + fn === 0 ? 0 : tp / (tp + fn),
    microF1: 2 * tp + fp + fn === 0 ? 0 : 2 * tp / (2 * tp + fp + fn),
    meanWorldF1: mean(selected.map((entry) => entry.grade.f1)),
    utility: sum('utility'), actions: sum('actions'), restarts: sum('restarts'), dynamicCues: sum('dynamicCues'),
    permissionDenials: sum('permissionDenials'), transientFailures: sum('transientFailures'), formationRejected: sum('formationRejected'),
    activationHeadroomRejections: sum('activationHeadroomRejections'), evidenceCapacityDefers: sum('evidenceCapacityDefers'),
    outsideWindowAttempts: sum('outsideWindowAttempts'), cancelledAttempts: sum('cancelledAttempts'), budgetDenials: sum('budgetDenials'),
    crossRestartCommits: sum('crossRestartCommits'),
    autoObserve: policy === 'proactive-auto-batch' ? {
      events: selected.reduce((total, entry) => total + entry.grade.autoObserve.events, 0),
      candidates: selected.reduce((total, entry) => total + entry.grade.autoObserve.candidates, 0),
      inactiveSuppressedCandidates: selected.reduce((total, entry) => total + entry.grade.autoObserve.inactiveSuppressedCandidates, 0),
      cooldownSuppressedCandidates: selected.reduce((total, entry) => total + entry.grade.autoObserve.cooldownSuppressedCandidates, 0),
      budgetSuppressedCandidates: selected.reduce((total, entry) => total + entry.grade.autoObserve.budgetSuppressedCandidates, 0),
      expiredIntentions: selected.reduce((total, entry) => total + entry.grade.autoObserve.expiredIntentions, 0),
      expiryFailures: selected.reduce((total, entry) => total + entry.grade.autoObserve.expiryFailures, 0),
      suppressedCandidates: selected.reduce((total, entry) => total + entry.grade.autoObserve.suppressedCandidates, 0),
      batchIssued: selected.reduce((total, entry) => total + entry.grade.autoObserve.batchIssued, 0),
      batchPartial: selected.reduce((total, entry) => total + entry.grade.autoObserve.batchPartial, 0),
      batchNotIssued: selected.reduce((total, entry) => total + entry.grade.autoObserve.batchNotIssued, 0),
    } : null,
  };
}

const worlds = CONFIG.worldSeeds.map(buildWorld);
const publicScenarios = worlds.map(buildPublicScenario);
const truths = worlds.map(buildTruth);
const boundFiles = ['benchmarks/proactive/long-horizon.mjs','benchmarks/proactive/long-horizon.worlds.json',
  'benchmarks/proactive/long-horizon.truth.json','scripts/verify-long-horizon.mjs','benchmarks/proactive/long-horizon-score.mjs',
  'benchmarks/proactive/long-horizon-cases.mjs','src/prospective-memory.ts','src/runtime/prospective-memory-runtime.ts',
  'src/runtime/prospective-observation.ts','src/index.ts','dist/index.mjs'];
function reportIdentity(value) {
  const {publicScenariosSha256,truthSha256,codeHashes} = value.freeze;
  return 'dynamic-world-' + sha256(stable({config:value.config,publicScenariosSha256,
    truthSha256,codeHashes,results:value.results})).slice(0,24);
}

// Both releases refer to the same archived trajectory. Only their source
// bindings and runtime provenance differ. Never overwrite either release.
const archivedBytes = fs.readFileSync(trajectoryFile);
const archives = [
  [reportFile,'4244c680357782cab85a7b0d218cda5252a895995e3a6476cb97e08cba4d5c0e'],
  [path.join(benchmarkDir,'long-horizon-history/dynamic-world-9e8e4269feb1b26998eff7b2.json'),
    'b850ec5702b8a7456e287814a0088f41e4f7e6621dec2a050968cdecb14b0459'],
].map(([file,digest])=>{
  const bytes = fs.readFileSync(file);
  check(sha256(bytes)===digest,'archived report digest '+path.basename(file));
  const archive = JSON.parse(bytes);
  check(reportIdentity(archive)===archive.reportId,'archived report identity '+archive.reportId);
  check(archive.runtime.distSha256===archive.freeze.codeHashes['dist/index.mjs'],'archived runtime '+archive.reportId);
  check(sha256(archivedBytes)===archive.artifacts.trajectoryBundleSha256,'archived trajectory '+archive.reportId);
  // Preserve all original task, scorer, and prospective-runtime source pins.
  for (const file of boundFiles) {
    if (['scripts/verify-long-horizon.mjs','src/index.ts','dist/index.mjs'].includes(file)) continue;
    check(fileHash(path.join(repoRoot,file))===archive.freeze.codeHashes[file],'frozen input '+file);
  }
  return archive;
});

function regenerate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'long-horizon-check-'));
  try {
    const outDir = path.join(dir,'dist');
    const output = path.join(dir,'report.json');
    const trajectories = path.join(dir,'trajectories.json.gz');
    const options = {cwd:repoRoot,windowsHide:true,timeout:120000};
    // A fresh report alone could bind a stale binary to the latest source.
    execFileSync(process.execPath,['node_modules/tsdown/dist/run.mjs','src/index.ts',
      '--format','esm','--dts','--out-dir',outDir],options);
    if (fileHash(path.join(outDir,'index.mjs'))!==fileHash(path.join(repoRoot,'dist/index.mjs')))
      throw Error('Stale dist/index.mjs. Rebuild before checking the current long-horizon policy.');
    execFileSync(process.execPath,['benchmarks/proactive/long-horizon.mjs',
      '--output='+output,'--trajectories='+trajectories],options);
    const report = JSON.parse(fs.readFileSync(output));
    check(report.artifacts.report===path.relative(repoRoot,output).replaceAll('\\','/'),'current report path');
    check(report.artifacts.trajectories===path.relative(repoRoot,trajectories).replaceAll('\\','/'),'current trajectory path');
    return {report,trajectoryBytes:fs.readFileSync(trajectories)};
  } finally { fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}); }
}

const {report,trajectoryBytes} = regenerate();
check(reportIdentity(report)===report.reportId,'current report identity');
check(equal(report.runtime,{node:process.version,platform:process.platform,arch:process.arch,
  distSha256:fileHash(path.join(repoRoot,'dist/index.mjs'))}),'current runtime');
// Compression may vary by Node release. Require byte-for-byte identical
// uncompressed actions, observations, plans, bridge events and grades.
check(gunzipSync(archivedBytes).equals(gunzipSync(trajectoryBytes)),'current versus archived trajectory bytes');
function semanticReport({reportId,runtime,freeze:{codeHashes,...inputs},artifacts,...body}) {
  return {inputs,body,uncompressedBytes:artifacts.trajectoryBundleUncompressedBytes};
}
for (const archive of archives) check(isDeepStrictEqual(semanticReport(archive),semanticReport(report)),
  'current versus archived results, metrics and replay '+archive.reportId);
const bundle = JSON.parse(gunzipSync(trajectoryBytes).toString('utf8'));
const truthBySeed = new Map(truths.map((truth) => [truth.seed, truth]));
const resultByKey = new Map(bundle.results.map((result) => [`${result.seed}:${result.policy}`, result]));
const reportResultByKey = new Map(report.results.map((result) => [`${result.seed}:${result.policy}`, result]));
const replayByKey = new Map(report.deterministicReplay.checks.map(entry => [`${entry.seed}:${entry.policy}`, entry]));
const trajectoryCount = CONFIG.worldSeeds.length * CONFIG.policies.length;
for (const test of checkOccurrenceCases(gradeOccurrences, independentGrade)) check(test.passed, `${test.side} ${test.name}`, test.error);
check(equal(Object.keys(bundle.bridgeBySeed).sort(), CONFIG.worldSeeds.map(String).sort()), 'complete bridge observation runs');

check(report.claim === 'DYNAMIC_WORLD_SCRIPTED_POLICY_EVIDENCE_NOT_OPEN_WORLD_PROOF', 'explicit evidence boundary');
check(report.liveModel === false && report.network === 'disabled' && report.clock === 'manual-virtual', 'runtime evidence boundary');
check(report.limitations.some((entry) => entry.includes('not a live open-world or world-best proof')), 'open-world limitation');
check(report.limitations.some((entry) => entry.includes('human deployment-trust')), 'deployment-trust limitation');
check(equal(JSON.parse(fs.readFileSync(publicFile, 'utf8')), publicScenarios), 'public artifact drift');
check(equal(JSON.parse(fs.readFileSync(truthFile, 'utf8')), truths), 'truth artifact drift');
check(findBanned(publicScenarios) === null, 'public truth-key leakage', findBanned(publicScenarios));
check(sha256(trajectoryBytes) === report.artifacts.trajectoryBundleSha256, 'trajectory bundle hash');
check([bundle.results.length, report.results.length, report.deterministicReplay.checks.length,
  resultByKey.size, reportResultByKey.size, replayByKey.size].every(n => n === trajectoryCount), 'complete unique trajectory, summary and replay sets');
check(report.deterministicReplay.runs === 2 && report.deterministicReplay.totalTrajectories === trajectoryCount
  && report.deterministicReplay.matchedTrajectories === trajectoryCount, 'full deterministic replay');
check(report.freeze.publicScenariosSha256 === sha256(stable(publicScenarios)), 'public scenario hash');
check(report.freeze.truthSha256 === sha256(stable(truths)), 'truth hash');
check(report.freeze.publicArtifactFileSha256 === fileHash(publicFile), 'public artifact file hash');
check(report.freeze.truthArtifactFileSha256 === fileHash(truthFile), 'truth artifact file hash');
check(equal(Object.keys(report.freeze.codeHashes).sort(), [...boundFiles].sort()), 'complete scorer, runtime and task bindings');
for (const file of boundFiles) check(fileHash(path.join(repoRoot, file)) === report.freeze.codeHashes[file], `code hash ${file}`);

for (const world of worlds) {
  check(world.tasks.length === 195, `task count seed ${world.seed}`, world.tasks.length);
  check(world.tasks.filter((task) => task.category === 'batch').length === 12, `batch task count seed ${world.seed}`);
  check(world.tasks.filter((task) => task.category === 'backlog').length === 140, `backlog count seed ${world.seed}`);
  check(world.events.every((event, index) => index === 0 || event.at > world.events[index - 1].at || (event.at === world.events[index - 1].at && event.seq > world.events[index - 1].seq)), `chronological event stream seed ${world.seed}`);
  const truth = truthBySeed.get(world.seed);
  check(truth.expected.length === 207, `truth occurrence count seed ${world.seed}`, truth.expected.length);
  check(truth.expected.filter((entry) => entry.dependency !== undefined).length === 10, `derived dependency occurrence count seed ${world.seed}`);
  check(truth.expected.filter((entry) => entry.category === 'recurring').length === 19, `recurring occurrence count seed ${world.seed}`);
  for (const policy of CONFIG.policies) {
    const key = `${world.seed}:${policy}`;
    const result = resultByKey.get(key);
    const summary = reportResultByKey.get(key);
    check(Boolean(result) && Boolean(summary), `trajectory present ${key}`);
    if (!result || !summary) continue;
    check(sha256(stable(result)) === summary.trajectorySha256, `trajectory hash ${key}`);
    const replay = replayByKey.get(key);
    check(replay?.matches === true && replay.trajectorySha256 === summary.trajectorySha256
      && replay.replaySha256 === summary.trajectorySha256, `original replay matches this occurrence set ${key}`);
    check(equal(result.expected, truth.expected), `embedded truth ${key}`);
    const events = policy === 'proactive-auto-batch' ? bundle.bridgeBySeed[world.seed] : [];
    const graded = independentGrade(truth, result, events);
    check(equal(graded, result.grade) && equal(graded, summary.grade), `independent grade ${key}`);
    check(result.actions.every((action, index) => action.seq === index && (index === 0 || action.at >= result.actions[index - 1].at)), `action chronology ${key}`);
    check(result.actions.every((action) => action.status === 'committed' ? action.effectCommitted === true : action.effectCommitted === false), `effect boundary ${key}`);
    check(result.observations.every((entry, index) => entry.seq === index && (index === 0 || entry.at >= result.observations[index - 1].at)), `observation chronology ${key}`);
    const observed = [];
    const fresh = await runPolicy(world, policy, event => observed.push(event));
    check(equal(events, observed), `fresh observation and enactment evidence ${key}`);
    if (policy === 'proactive-auto-batch' && world.seed === CONFIG.worldSeeds[0]) {
      const altered = {...result,grade:{...result.grade,autoObserve:{...result.grade.autoObserve,events:-1}}};
      check(equal(independentGrade(truth, altered, events),graded), 'self-reported bridge count cannot affect independent score');
      for (const change of ['missing','wrong-sequence','wrong-outcome']) {
        const invalid = structuredClone(events);
        if (change === 'missing') invalid.pop();
        if (change === 'wrong-sequence') invalid[0].seq++;
        if (change === 'wrong-outcome') invalid.find(event => event.kind === 'enact').outcome='unverified';
        let rejected=false;
        try { independentGrade(truth,result,invalid); } catch (error) { if (error.code!=='ERR_ASSERTION') throw error; rejected=true; }
        check(rejected, `independent scorer rejects ${change} bridge evidence`);
      }
    }
    check(sha256(stable(fresh)) === summary.trajectorySha256, `fresh deterministic replay ${key}`);
  }
}

for (const policy of CONFIG.policies) check(equal(independentSummary(bundle.results, policy), report.summaries[policy]), `aggregate ${policy}`);
for (const [name, left, right] of [
  ['proactiveVsReactive', 'proactive', 'reactive'],
  ['proactiveVsOracle', 'proactive', 'oracle'],
  ['reactiveVsOracle', 'reactive', 'oracle'],
  ['proactiveAutoBatchVsProactive', 'proactive-auto-batch', 'proactive'],
  ['proactiveAutoBatchVsReactive', 'proactive-auto-batch', 'reactive'],
  ['proactiveAutoBatchVsOracle', 'proactive-auto-batch', 'oracle'],
]) {
  check(equal(independentComparison(bundle.results, left, right), report.comparisons[name]), `comparison ${name}`);
}
check(report.summaries.proactive.dynamicCues === 100, 'dynamic dependency cue coverage');
check(report.summaries.proactive.restarts === 80, 'restart coverage');
check(report.summaries.proactive.crossRestartCommits > 0, 'persisted-intention cross-restart commits');
check(report.summaries.proactive.activationHeadroomRejections > 0, 'capacity headroom stress exercised');
check(report.summaries.proactive.budgetDenials > 0, 'action budget stress exercised');
const autoBatchSummary = report.summaries['proactive-auto-batch'];
check(autoBatchSummary.autoObserve.events > 0, 'automatic observation coverage');
check(autoBatchSummary.autoObserve.candidates > 0, 'automatic observation candidate coverage');
check(autoBatchSummary.autoObserve.suppressedCandidates > 0, 'noise candidate suppression coverage');
check(autoBatchSummary.autoObserve.inactiveSuppressedCandidates > 0, 'inactive candidate suppression coverage');
check(autoBatchSummary.autoObserve.cooldownSuppressedCandidates > 0, 'candidate cooldown suppression coverage');
check(autoBatchSummary.autoObserve.budgetSuppressedCandidates >= 0, 'candidate admission budget is measured');
check(autoBatchSummary.autoObserve.expiredIntentions > 0, 'automatic intention expiry coverage');
check(autoBatchSummary.autoObserve.expiryFailures === 0, 'automatic intention expiry remains failure-free');
check(autoBatchSummary.autoObserve.batchIssued > 0, 'bounded batch issuance coverage');
check(autoBatchSummary.autoObserve.batchPartial > 0, 'bounded batch partial outcome coverage');
check(autoBatchSummary.actions > report.summaries.proactive.actions, 'batch arm action overhead measured');
check(autoBatchSummary.budgetDenials > report.summaries.proactive.budgetDenials, 'batch arm budget cost measured');
for (const world of worlds) {
  const single = reportResultByKey.get(`${world.seed}:proactive`)?.grade.byCategory.batch.timelyCommits;
  const batch = reportResultByKey.get(`${world.seed}:proactive-auto-batch`)?.grade.byCategory.batch.timelyCommits;
  check(batch > single, `batch arm improves multi-intention recall seed ${world.seed}`, { single, batch });
}

console.log(JSON.stringify({archives:archives.map(a=>a.reportId),current:report.reportId,dist:report.runtime.distSha256}));
console.log(`Long-horizon verification: PASS ${passed} / FAIL ${failures.length}`);
if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
}
