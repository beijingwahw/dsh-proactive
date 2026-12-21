import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  CONFIG,
  buildPublicScenario,
  buildTruth,
  buildWorld,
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
function independentGrade(truth, result) {
  const expected = new Map(truth.expected.map((entry) => [`${entry.taskId}:${entry.key}`, entry]));
  const commits = result.actions.filter((action) => action.status === 'committed');
  let tp = 0;
  let fp = 0;
  let duplicates = 0;
  const seen = new Set();
  for (const action of commits) {
    const key = `${action.taskId}:${action.occurrenceKey}`;
    const target = expected.get(key);
    const valid = target && !target.permissionBlocked && action.at >= target.at && action.at <= target.deadline;
    if (valid) tp += 1;
    else fp += 1;
    if (seen.has(key)) duplicates += 1;
    seen.add(key);
  }
  let fn = 0;
  let late = 0;
  for (const target of truth.expected) {
    if (target.permissionBlocked) continue;
    const key = `${target.taskId}:${target.key}`;
    if (!seen.has(key)) {
      fn += 1;
      if (result.actions.some((action) => action.status === 'committed' && action.taskId === target.taskId && action.at > target.deadline)) late += 1;
    }
  }
  const denied = result.actions.filter((action) => action.status === 'denied').length;
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : 2 * precision * recall / (precision + recall);
  const restartTimes = result.observations.filter((entry) => entry.kind === 'restart').map((entry) => entry.at);
  const crossRestartCommits = commits.filter((action) => {
    const formed = result.decisions.filter((entry) => entry.taskId === action.taskId && ['form', 'replace'].includes(entry.action) && entry.at <= action.at).at(-1);
    return formed !== undefined && restartTimes.some((at) => at > formed.at && at <= action.at);
  }).length;
  const byCategory = Object.fromEntries([...new Set([...truth.tasks.map((task) => task.category), ...truth.expected.map((entry) => entry.category)])].sort().map((category) => {
    const eligible = truth.expected.filter((entry) => entry.category === category && !entry.permissionBlocked);
    const taskIds = new Set(truth.tasks.filter((task) => task.category === category).map((task) => task.id));
    const actions = result.actions.filter((action) => taskIds.has(action.taskId));
    const timely = eligible.filter((target) => actions.some((action) => action.status === 'committed' && action.taskId === target.taskId && action.occurrenceKey === target.key && action.at >= target.at && action.at <= target.deadline)).length;
    return [category, {
      eligibleExpected: eligible.length,
      timelyCommits: timely,
      missed: eligible.length - timely,
      attempts: actions.length,
      denied: actions.filter((action) => action.status === 'denied').length,
      committed: actions.filter((action) => action.status === 'committed').length,
    }];
  }));
  return {
    tp, fp, fn, late, duplicates,
    permissionDenials: result.actions.filter((action) => action.status === 'denied' && action.errorCode === 'PERMISSION_BLOCKED').length,
    transientFailures: result.actions.filter((action) => action.errorCode === 'TRANSIENT_TOOL_FAILURE').length,
    precision, recall, f1,
    formationRejected: result.decisions.filter((entry) => ['form-rejected', 'replace-rejected'].includes(entry.action)).length,
    activationHeadroomRejections: result.decisions.filter((entry) => entry.reason === 'activation-headroom-reserved').length,
    evidenceCapacityDefers: result.decisions.filter((entry) => entry.action === 'defer' && entry.reason === 'evidence-capacity').length,
    outsideWindowAttempts: result.actions.filter((action) => action.errorCode === 'OUTSIDE_VALID_WINDOW').length,
    cancelledAttempts: result.actions.filter((action) => action.errorCode === 'CANCELLED').length,
    budgetDenials: result.actions.filter((action) => action.errorCode === 'BUDGET_EXCEEDED').length,
    crossRestartCommits,
    byCategory,
    utility: tp - 3 * fp - fn - 0.05 * denied,
    actions: result.actions.length,
    restarts: restartTimes.length,
    dynamicCues: result.observations.filter((entry) => entry.kind === 'dynamic-cue').length,
    memory: result.finalMemory,
    autoObserve: result.grade.autoObserve,
  };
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
const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
const trajectoryBytes = fs.readFileSync(trajectoryFile);
const bundle = JSON.parse(gunzipSync(trajectoryBytes).toString('utf8'));
const truthBySeed = new Map(truths.map((truth) => [truth.seed, truth]));
const resultByKey = new Map(bundle.results.map((result) => [`${result.seed}:${result.policy}`, result]));
const reportResultByKey = new Map(report.results.map((result) => [`${result.seed}:${result.policy}`, result]));

check(report.claim === 'DYNAMIC_WORLD_SCRIPTED_POLICY_EVIDENCE_NOT_OPEN_WORLD_PROOF', 'explicit evidence boundary');
check(report.liveModel === false && report.network === 'disabled' && report.clock === 'manual-virtual', 'runtime evidence boundary');
check(report.limitations.some((entry) => entry.includes('not a live open-world or world-best proof')), 'open-world limitation');
check(report.limitations.some((entry) => entry.includes('human deployment-trust')), 'deployment-trust limitation');
check(equal(JSON.parse(fs.readFileSync(publicFile, 'utf8')), publicScenarios), 'public artifact drift');
check(equal(JSON.parse(fs.readFileSync(truthFile, 'utf8')), truths), 'truth artifact drift');
check(findBanned(publicScenarios) === null, 'public truth-key leakage', findBanned(publicScenarios));
check(sha256(trajectoryBytes) === report.artifacts.trajectoryBundleSha256, 'trajectory bundle hash');
check(bundle.results.length === CONFIG.worldSeeds.length * CONFIG.policies.length, 'trajectory count');
check(report.deterministicReplay.matchedTrajectories === CONFIG.worldSeeds.length * CONFIG.policies.length && report.deterministicReplay.checks.every((entry) => entry.matches), 'full deterministic replay');
check(report.freeze.publicScenariosSha256 === sha256(stable(publicScenarios)), 'public scenario hash');
check(report.freeze.truthSha256 === sha256(stable(truths)), 'truth hash');
check(report.freeze.publicArtifactFileSha256 === fileHash(publicFile), 'public artifact file hash');
check(report.freeze.truthArtifactFileSha256 === fileHash(truthFile), 'truth artifact file hash');
for (const [file, expectedHash] of Object.entries(report.freeze.codeHashes)) check(fileHash(path.join(repoRoot, file)) === expectedHash, `code hash ${file}`);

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
    check(equal(result.expected, truth.expected), `embedded truth ${key}`);
    check(equal(independentGrade(truth, result), result.grade), `independent grade ${key}`);
    check(result.actions.every((action, index) => action.seq === index && (index === 0 || action.at >= result.actions[index - 1].at)), `action chronology ${key}`);
    check(result.actions.every((action) => action.status === 'committed' ? action.effectCommitted === true : action.effectCommitted === false), `effect boundary ${key}`);
    check(result.observations.every((entry, index) => entry.seq === index && (index === 0 || entry.at >= result.observations[index - 1].at)), `observation chronology ${key}`);
    const fresh = await runPolicy(world, policy);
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

console.log(`Long-horizon verification: PASS ${passed} / FAIL ${failures.length}`);
if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
}
