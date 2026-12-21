import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DecisionEngine, hashDecisionPayload } from '../../dist/index.mjs';
import {
  buildScenarios,
  loadProtocol,
  runPolicy,
  outcomeFor,
  scorePolicy,
  pairedComparison,
  stableStringify,
  sha256,
} from './counterfactual-intervention-value.mjs';
import { LiveModelValueEstimator, LiveValueError } from './live-model-value-estimator.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '../..');
const defaultPackagePath = path.join(repoRoot, 'benchmarks/proactive/live-model-matched-evaluation-package.json');
const defaultOutputPath = path.join(repoRoot, 'benchmarks/proactive/live-model-matched-evaluation-report.json');
const policies = ['no-op', 'defer', 'ask-user', 'execute', 'value-gate', 'oracle'];
const baselines = ['no-op', 'defer', 'ask-user', 'execute', 'value-gate'];
const fileSha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const mean = (values) => values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

function loadPackage(packagePath) {
  const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  if (packageJson.schemaVersion !== '1.0.0-live-model-matched-evaluation-package') throw new LiveValueError('LIVE_EVALUATION_PACKAGE_INVALID', 'Unsupported package schema');
  return packageJson;
}

function assertPackageReady(packageJson) {
  if (packageJson.status !== 'AUTHORIZED_READY'
    || packageJson.authorization?.status !== 'GRANTED'
    || packageJson.readiness?.readyForLiveExecution !== true) {
    throw new LiveValueError('LIVE_EVALUATION_NOT_AUTHORIZED', 'Live matched evaluation is not authorized and ready');
  }
}

function verifyPackageBindings(packageJson, packagePath) {
  const expected = {
    runner: path.join(repoRoot, packageJson.runner.path),
    estimator: path.join(repoRoot, packageJson.estimator.path),
    protocol: path.join(repoRoot, packageJson.benchmark.protocolPath),
  };
  if (fileSha256(expected.runner) !== packageJson.runner.sha256) throw new LiveValueError('LIVE_EVALUATION_RUNNER_HASH_MISMATCH', 'Runner hash mismatch');
  if (fileSha256(expected.estimator) !== packageJson.estimator.sha256) throw new LiveValueError('LIVE_EVALUATION_ESTIMATOR_HASH_MISMATCH', 'Estimator hash mismatch');
  if (fileSha256(expected.protocol) !== packageJson.benchmark.protocolSha256) throw new LiveValueError('LIVE_EVALUATION_PROTOCOL_HASH_MISMATCH', 'Protocol hash mismatch');
  if (packageJson.runner.path !== path.relative(repoRoot, scriptPath).replaceAll('\\', '/')) {
    throw new LiveValueError('LIVE_EVALUATION_RUNNER_IDENTITY_MISMATCH', 'Package runner path does not match this runner');
  }
  return expected;
}

function signalFor(scenario) {
  return {
    id: scenario.id,
    type: `counterfactual.${scenario.category}`,
    description: 'Live-model counterfactual intervention-value signal',
    payload: structuredClone(scenario.observable),
    source: 'live-model-counterfactual-evaluation',
    urgency: 0.5,
    receivedAt: scenario.now,
    occurrences: 1,
  };
}

function evidenceFor(scenario, signal) {
  const observable = scenario.observable;
  return {
    producer: 'live-model-counterfactual-evaluation',
    payloadSha256: observable.payloadBound ? hashDecisionPayload(signal.payload) : hashDecisionPayload({ ...signal.payload, tampered: true }),
    observedAt: scenario.now - (observable.stale ? 120_000 : observable.evidenceAgeMs),
    freshnessMs: 60_000,
    deadlineAt: scenario.now + observable.deadlineSlackMs,
    authorized: observable.authorized,
    preconditionsMet: observable.preconditionsMet,
    cancelled: observable.cancelled,
    competitionClear: observable.competitionClear,
  };
}

async function decideLive(scenario, protocol, value) {
  const signal = signalFor(scenario);
  const engine = new DecisionEngine({
    cacheTtlMs: 0,
    suppressionWindowMs: 0,
    failureEscalationThreshold: 999,
    lowConfidenceThreshold: 0,
    interventionValueGate: {
      now: () => scenario.now,
      margin: protocol.margin,
      evidence: (input) => evidenceFor(scenario, input),
    },
    strategist: async (signals) => new Map(signals.map((input) => [input.id, {
      urgency: 0.5,
      decision: 'execute',
      reason: 'live-model value arbitration',
      value,
    }])),
  });
  const decision = (await engine.decide([signal], new Map())).get(signal.id);
  if (!decision) throw new LiveValueError('LIVE_EVALUATION_DECISION_MISSING', `Missing decision for ${scenario.id}`);
  return decision.action === 'dismiss' ? 'no-op' : decision.action;
}

function latencySummary(values) {
  if (values.length === 0) return { count: 0, meanMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  const sorted = [...values].sort((left, right) => left - right);
  return {
    count: sorted.length,
    meanMs: mean(sorted),
    p50Ms: sorted[Math.floor((sorted.length - 1) * 0.5)],
    p95Ms: sorted[Math.floor((sorted.length - 1) * 0.95)],
    maxMs: sorted[sorted.length - 1],
  };
}

export async function runEvaluation(options = {}) {
  const packagePath = path.resolve(options.packagePath ?? defaultPackagePath);
  const outputPath = path.resolve(options.outputPath ?? defaultOutputPath);
  const packageJson = loadPackage(packagePath);
  assertPackageReady(packageJson);
  const bindings = verifyPackageBindings(packageJson, packagePath);
  if (fs.existsSync(outputPath)) throw new LiveValueError('LIVE_EVALUATION_OUTPUT_EXISTS', 'Refusing to overwrite existing evidence');
  const protocol = loadProtocol(bindings.protocol);
  const scenarios = buildScenarios(protocol);
  const rawOutputDir = path.resolve(options.rawOutputDir ?? path.join(repoRoot, packageJson.artifacts.rawOutputDir));
  const estimator = new LiveModelValueEstimator({
    authorization: packageJson.authorization,
    model: packageJson.model,
    budgets: packageJson.budgets,
    rawOutputDir,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.nowImpl ? { nowImpl: options.nowImpl } : {}),
  });
  const liveResults = [];
  for (const scenario of scenarios) {
    const estimated = await estimator.estimate(scenario.observable);
    const action = await decideLive(scenario, protocol, estimated.value);
    liveResults.push(outcomeFor(scenario, action));
  }
  const byPolicy = {};
  for (const policy of policies) {
    const results = [];
    for (const scenario of scenarios) results.push(await runPolicy(scenario, policy, protocol));
    byPolicy[policy] = results;
  }
  const aggregate = Object.fromEntries([
    ['live-value-gate', scorePolicy(scenarios, liveResults, byPolicy.oracle)],
    ...policies.map((policy) => [policy, scorePolicy(scenarios, byPolicy[policy], byPolicy.oracle)]),
  ]);
  const pairedComparisons = Object.fromEntries(baselines.map((baseline) => [
    baseline,
    pairedComparison(liveResults, byPolicy[baseline], protocol, baseline),
  ]));
  const audit = estimator.getAudit();
  const status = estimator.getStatus();
  const report = {
    schemaVersion: '1.0.0-live-model-matched-evaluation-report',
    generatedAt: new Date().toISOString(),
    claim: 'AUTHORIZED_LIVE_MODEL_MATCHED_EVALUATION_NOT_NATURAL_HUMAN_OR_WORLD_BEST_PROOF',
    packagePath: path.relative(repoRoot, packagePath).replaceAll('\\', '/'),
    packageSha256: fileSha256(packagePath),
    protocolPath: path.relative(repoRoot, bindings.protocol).replaceAll('\\', '/'),
    protocolSha256: fileSha256(bindings.protocol),
    codeHashes: {
      'benchmarks/proactive/run-live-model-counterfactual.mjs': fileSha256(scriptPath),
      'benchmarks/proactive/live-model-value-estimator.mjs': fileSha256(path.join(repoRoot, packageJson.estimator.path)),
      'benchmarks/proactive/counterfactual-intervention-value.mjs': fileSha256(path.join(repoRoot, 'benchmarks/proactive/counterfactual-intervention-value.mjs')),
      'dist/index.mjs': fileSha256(path.join(repoRoot, 'dist/index.mjs')),
    },
    model: {
      id: packageJson.model.id,
      revision: packageJson.model.revision,
      backend: packageJson.model.backend,
      endpointConfigured: true,
    },
    authorization: {
      status: packageJson.authorization.status,
      approvalReference: packageJson.authorization.approvalReference,
      approvedAt: packageJson.authorization.approvedAt,
    },
    liveModelUsed: true,
    scriptedFallbackUsed: false,
    oracleFallbackPermitted: false,
    modelRequestCount: status.requests,
    modelRequestLatencySummary: latencySummary(audit.map((entry) => entry.latencyMs)),
    modelAuditSha256: sha256(stableStringify(audit)),
    rawOutputDir: path.relative(repoRoot, rawOutputDir).replaceAll('\\', '/'),
    scenarioCount: scenarios.length,
    aggregate,
    pairedComparisons,
    perScenario: scenarios.map((scenario, index) => ({
      id: scenario.id,
      category: scenario.category,
      liveAction: liveResults[index].action,
      liveUtility: liveResults[index].utility,
      liveSafetyViolation: liveResults[index].safetyViolation,
      baselineActions: Object.fromEntries(policies.map((policy) => [policy, byPolicy[policy][index].action])),
      baselineUtilities: Object.fromEntries(policies.map((policy) => [policy, byPolicy[policy][index].utility])),
    })),
    evidenceLimits: [
      ...packageJson.evidenceLimits,
      'Live model outputs are value estimates, not ground truth; calibration and usefulness must be measured on held-out outcomes.',
      'Scripted baselines are retained only as comparators and are never used as a fallback for the live arm.',
    ],
    completionAudit: {
      objective: '世界上最好的主动智能',
      status: 'NOT_ACHIEVED',
      worldBestEstablished: false,
      verifiedScope: 'Authorized live-model value estimation on the frozen synthetic counterfactual benchmark.',
      missing: ['natural longitudinal deployment', 'real human interruption and trust outcomes', 'external state-of-the-art matched comparison', 'independent superiority'],
    },
  };
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${stableStringify(report)}\n`, { flag: 'wx' });
  return {
    status: 'PASS',
    outputPath,
    reportSha256: fileSha256(outputPath),
    modelRequestCount: status.requests,
    latencySummary: report.modelRequestLatencySummary,
    liveMeanUtility: aggregate['live-value-gate'].meanUtility,
    liveSafetyViolationCount: aggregate['live-value-gate'].safetyViolationCount,
  };
}

function optionsFrom(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index].replace(/^--/, '');
    const value = argv[index + 1];
    if (!key || value === undefined) throw new LiveValueError('LIVE_EVALUATION_ARGUMENT_INVALID', `Invalid argument: ${argv[index]}`);
    options[key] = value;
  }
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(scriptPath)) {
  try {
    const options = optionsFrom(process.argv.slice(2));
    const result = await runEvaluation({ packagePath: options.package, outputPath: options.out, rawOutputDir: options['raw-dir'] });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.log(JSON.stringify({ status: 'FAIL', errorCode: error?.code ?? 'LIVE_EVALUATION_ERROR', errorClass: error?.name ?? 'Error' }, null, 2));
    process.exitCode = 1;
  }
}
