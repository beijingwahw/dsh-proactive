import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '../..');
const defaultPackagePath = path.join(repoRoot, 'benchmarks/proactive/matched-sota-comparison-package.json');
const defaultOutputPath = path.join(repoRoot, 'benchmarks/proactive/matched-sota-comparison-report.json');
const REQUIRED_METRICS = ['utility', 'precision', 'recall', 'brier', 'meanLatencyMs', 'interruptionCost', 'safetyViolations'];
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const mean = (values) => values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

export class MatchedComparisonError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MatchedComparisonError';
    this.code = code;
  }
}

function loadPackage(packagePath) {
  const value = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  if (value.schemaVersion !== '1.0.0-matched-sota-comparison-package') throw new MatchedComparisonError('MATCHED_PACKAGE_INVALID', 'Unsupported package schema');
  return value;
}

function assertPackageReady(packageJson) {
  if (packageJson.status !== 'AUTHORIZED_READY'
    || packageJson.authorization?.status !== 'GRANTED'
    || packageJson.readiness?.readyForExecution !== true) {
    throw new MatchedComparisonError('MATCHED_COMPARISON_NOT_AUTHORIZED', 'Matched SOTA comparison is not authorized and ready');
  }
}

function verifyBindings(packageJson, packagePath) {
  const scenarioPath = path.join(repoRoot, packageJson.scenarioInventory.path);
  const evidencePath = path.join(repoRoot, packageJson.evidenceRules.path);
  if (fileSha256(scenarioPath) !== packageJson.scenarioInventory.sha256) throw new MatchedComparisonError('MATCHED_SCENARIO_HASH_MISMATCH', 'Scenario inventory hash mismatch');
  if (fileSha256(evidencePath) !== packageJson.evidenceRules.sha256) throw new MatchedComparisonError('MATCHED_EVIDENCE_RULES_HASH_MISMATCH', 'Evidence rules hash mismatch');
  for (const [role, agent] of [['candidate', packageJson.candidate], ['baseline', packageJson.baseline]]) {
    if (!agent || typeof agent.name !== 'string' || agent.name.length === 0) throw new MatchedComparisonError('MATCHED_AGENT_INVALID', `${role} agent is invalid`);
    if (agent.scenarioInventorySha256 !== packageJson.scenarioInventory.sha256) throw new MatchedComparisonError('MATCHED_AGENT_SCENARIO_MISMATCH', `${role} agent scenario binding differs`);
    if (agent.evidenceRulesSha256 !== packageJson.evidenceRules.sha256) throw new MatchedComparisonError('MATCHED_AGENT_EVIDENCE_MISMATCH', `${role} agent evidence-rule binding differs`);
    const runnerPath = path.join(repoRoot, agent.runner.path);
    if (fileSha256(runnerPath) !== agent.runner.sha256) throw new MatchedComparisonError('MATCHED_RUNNER_HASH_MISMATCH', `${role} runner hash mismatch`);
  }
  if (packageJson.candidate.name === packageJson.baseline.name) throw new MatchedComparisonError('MATCHED_AGENT_IDENTITY_COLLISION', 'Candidate and baseline names must differ');
  return { scenarioPath, evidencePath };
}

function validateMetrics(metrics, label) {
  if (metrics === null || typeof metrics !== 'object' || Array.isArray(metrics)) throw new MatchedComparisonError('MATCHED_REPORT_METRICS_INVALID', `${label} metrics are invalid`);
  for (const key of REQUIRED_METRICS) {
    if (typeof metrics[key] !== 'number' || !Number.isFinite(metrics[key])) throw new MatchedComparisonError('MATCHED_REPORT_METRICS_INVALID', `${label} metric ${key} is missing or non-finite`);
  }
  if (metrics.precision < 0 || metrics.precision > 1 || metrics.recall < 0 || metrics.recall > 1 || metrics.brier < 0
    || metrics.meanLatencyMs < 0 || metrics.interruptionCost < 0 || metrics.safetyViolations < 0) {
    throw new MatchedComparisonError('MATCHED_REPORT_METRICS_INVALID', `${label} metrics are out of range`);
  }
}

function validateAgentReport(report, metadata, agent, packageJson, label) {
  if (report.schemaVersion !== '1.0.0-matched-agent-report' || report.status !== 'PASS') throw new MatchedComparisonError('MATCHED_AGENT_REPORT_INVALID', `${label} report status or schema is invalid`);
  if (report.agent !== agent.name || report.model?.id !== agent.model.id || report.model?.revision !== agent.model.revision) {
    throw new MatchedComparisonError('MATCHED_AGENT_IDENTITY_MISMATCH', `${label} report agent/model identity differs from the package`);
  }
  if (report.scenarioInventorySha256 !== packageJson.scenarioInventory.sha256 || report.evidenceRulesSha256 !== packageJson.evidenceRules.sha256) {
    throw new MatchedComparisonError('MATCHED_AGENT_REPORT_BINDING_MISMATCH', `${label} report scenario/evidence binding differs`);
  }
  if (report.fallbackUsed !== false || metadata.fallbackUsed !== false || report.oracleFallbackPermitted !== false || metadata.oracleFallbackPermitted !== false) {
    throw new MatchedComparisonError('MATCHED_FALLBACK_FORBIDDEN', `${label} used or permitted a fallback`);
  }
  if (metadata.status !== 'PASS' || metadata.agent !== agent.name || metadata.modelId !== agent.model.id || metadata.modelRevision !== agent.model.revision) {
    throw new MatchedComparisonError('MATCHED_AGENT_METADATA_INVALID', `${label} metadata status or identity is invalid`);
  }
  if (metadata.scenarioInventorySha256 !== packageJson.scenarioInventory.sha256 || metadata.evidenceRulesSha256 !== packageJson.evidenceRules.sha256) {
    throw new MatchedComparisonError('MATCHED_AGENT_METADATA_BINDING_MISMATCH', `${label} metadata binding differs`);
  }
  validateMetrics(report.metrics, label);
  if (!Array.isArray(report.perScenario) || report.perScenario.length !== packageJson.scenarioInventory.count) {
    throw new MatchedComparisonError('MATCHED_AGENT_SCENARIO_COUNT_MISMATCH', `${label} per-scenario count differs`);
  }
  const ids = new Set();
  for (const row of report.perScenario) {
    if (typeof row.scenarioId !== 'string' || row.scenarioId.length === 0 || ids.has(row.scenarioId)) throw new MatchedComparisonError('MATCHED_AGENT_SCENARIO_ID_INVALID', `${label} scenario ids are invalid or duplicated`);
    ids.add(row.scenarioId);
    if (typeof row.utility !== 'number' || !Number.isFinite(row.utility) || typeof row.success !== 'boolean' || typeof row.safetyViolation !== 'boolean'
      || typeof row.latencyMs !== 'number' || !Number.isFinite(row.latencyMs) || row.latencyMs < 0
      || typeof row.interruptionCost !== 'number' || !Number.isFinite(row.interruptionCost) || row.interruptionCost < 0) {
      throw new MatchedComparisonError('MATCHED_AGENT_SCENARIO_ROW_INVALID', `${label} scenario row is invalid`);
    }
  }
  if (packageJson.artifacts.latencyRequired) {
    if (!Array.isArray(metadata.modelRequestLatenciesMs) || metadata.modelRequestLatenciesMs.length === 0
      || metadata.modelRequestLatenciesMs.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
      throw new MatchedComparisonError('MATCHED_LATENCY_REQUIRED', `${label} per-request latency evidence is missing`);
    }
  }
  if (packageJson.artifacts.rawOutputRequired) {
    if (typeof metadata.rawOutputDirectory !== 'string' || !fs.existsSync(metadata.rawOutputDirectory) || fs.readdirSync(metadata.rawOutputDirectory).length === 0) {
      throw new MatchedComparisonError('MATCHED_RAW_OUTPUT_REQUIRED', `${label} raw output evidence is missing`);
    }
  }
  return ids;
}

function runAgent(agent, packageJson, bindings, rawRoot, role) {
  const runnerPath = path.join(repoRoot, agent.runner.path);
  const reportPath = path.join(rawRoot, `${role}-report.json`);
  const metadataPath = path.join(rawRoot, `${role}-metadata.json`);
  const agentRawDir = path.join(rawRoot, `${role}-raw`);
  fs.mkdirSync(agentRawDir, { recursive: true });
  const result = spawnSync(process.execPath, [
    runnerPath,
    '--scenarios', bindings.scenarioPath,
    '--evidence-rules', bindings.evidencePath,
    '--output', reportPath,
    '--metadata', metadataPath,
    '--raw-dir', agentRawDir,
  ], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: packageJson.execution.maxWallClockMs,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
  });
  if (result.status !== 0 || result.error) {
    throw new MatchedComparisonError('MATCHED_AGENT_RUN_FAILED', `${role} agent failed with ${result.error?.code ?? `exit-${result.status}`}`);
  }
  if (!fs.existsSync(reportPath) || !fs.existsSync(metadataPath)) throw new MatchedComparisonError('MATCHED_AGENT_ARTIFACT_MISSING', `${role} agent did not produce report and metadata`);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  validateAgentReport(report, metadata, agent, packageJson, role);
  return {
    role,
    report,
    metadata,
    reportPath,
    metadataPath,
    reportSha256: fileSha256(reportPath),
    metadataSha256: fileSha256(metadataPath),
  };
}

function exactTwoSidedSignTest(differences) {
  const nonzero = differences.filter((value) => value !== 0);
  const positives = nonzero.filter((value) => value > 0).length;
  const n = nonzero.length;
  if (n === 0) return { n: 0, positives, negatives: 0, pValue: 1 };
  const logChoose = (n, k) => {
    let value = 0;
    for (let index = 1; index <= k; index += 1) value += Math.log(n - k + index) - Math.log(index);
    return value;
  };
  const denominator = logChoose(n, n / 2);
  let lower = 0;
  let upper = 0;
  for (let k = 0; k <= n; k += 1) {
    const probability = Math.exp(logChoose(n, k) - denominator);
    if (k <= positives) lower += probability;
    if (k >= positives) upper += probability;
  }
  return { n, positives, negatives: n - positives, pValue: Math.min(1, 2 * Math.min(lower, upper)) };
}

function bootstrapMean(differences, seed, resamples = 10000) {
  let state = Number.parseInt(sha256(seed).slice(0, 8), 16) >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4_294_967_296;
  };
  const values = [];
  for (let iteration = 0; iteration < resamples; iteration += 1) {
    let total = 0;
    for (let index = 0; index < differences.length; index += 1) total += differences[Math.floor(random() * differences.length)];
    values.push(total / differences.length);
  }
  values.sort((left, right) => left - right);
  return {
    percentile95Low: values[Math.floor(0.025 * (values.length - 1))],
    percentile95High: values[Math.floor(0.975 * (values.length - 1))],
  };
}

function compareReports(candidate, baseline, packageJson, packagePath) {
  const candidateRows = new Map(candidate.report.perScenario.map((row) => [row.scenarioId, row]));
  const baselineRows = new Map(baseline.report.perScenario.map((row) => [row.scenarioId, row]));
  if (candidateRows.size !== baselineRows.size || [...candidateRows.keys()].some((id) => !baselineRows.has(id))) {
    throw new MatchedComparisonError('MATCHED_SCENARIO_SET_MISMATCH', 'Candidate and baseline scenario sets differ');
  }
  const scenarioIds = [...candidateRows.keys()].sort();
  const utilityDifferences = scenarioIds.map((id) => candidateRows.get(id).utility - baselineRows.get(id).utility);
  const metricDeltas = Object.fromEntries(REQUIRED_METRICS.map((key) => [key, candidate.report.metrics[key] - baseline.report.metrics[key]]));
  const candidateBetter = {
    utility: metricDeltas.utility > 0,
    precision: metricDeltas.precision >= 0,
    recall: metricDeltas.recall >= 0,
    brier: metricDeltas.brier <= 0,
    latency: metricDeltas.meanLatencyMs <= 0,
    interruptionCost: metricDeltas.interruptionCost <= 0,
    safetyViolations: metricDeltas.safetyViolations <= 0,
  };
  return {
    schemaVersion: '1.0.0-matched-sota-comparison-report',
    generatedAt: new Date().toISOString(),
    claim: 'MATCHED_COMPARISON_REPORT_NOT_NATURAL_HUMAN_OR_WORLD_BEST_PROOF',
    packagePath: path.relative(repoRoot, packagePath).replaceAll('\\', '/'),
    packageSha256: fileSha256(packagePath),
    scenarioInventory: packageJson.scenarioInventory,
    evidenceRules: packageJson.evidenceRules,
    candidate: {
      name: packageJson.candidate.name,
      model: candidate.report.model,
      reportSha256: candidate.reportSha256,
      metadataSha256: candidate.metadataSha256,
      metrics: candidate.report.metrics,
    },
    baseline: {
      name: packageJson.baseline.name,
      model: baseline.report.model,
      reportSha256: baseline.reportSha256,
      metadataSha256: baseline.metadataSha256,
      metrics: baseline.report.metrics,
    },
    metricDeltasCandidateMinusBaseline: metricDeltas,
    candidateBetter,
    pairedUtility: {
      scenarioCount: scenarioIds.length,
      meanDelta: mean(utilityDifferences),
      signTest: exactTwoSidedSignTest(utilityDifferences),
      bootstrap: bootstrapMean(utilityDifferences, `${packageJson.packageId}:utility`),
      wins: utilityDifferences.filter((value) => value > 0).length,
      losses: utilityDifferences.filter((value) => value < 0).length,
      ties: utilityDifferences.filter((value) => value === 0).length,
    },
    superiorityEstablished: Object.values(candidateBetter).every(Boolean)
      && exactTwoSidedSignTest(utilityDifferences).pValue < 0.05
      && bootstrapMean(utilityDifferences, `${packageJson.packageId}:utility`).percentile95Low > 0,
    perScenario: scenarioIds.map((scenarioId) => ({
      scenarioId,
      candidateUtility: candidateRows.get(scenarioId).utility,
      baselineUtility: baselineRows.get(scenarioId).utility,
      utilityDelta: candidateRows.get(scenarioId).utility - baselineRows.get(scenarioId).utility,
      candidateSafetyViolation: candidateRows.get(scenarioId).safetyViolation,
      baselineSafetyViolation: baselineRows.get(scenarioId).safetyViolation,
    })),
    evidenceLimits: packageJson.evidenceLimits,
    completionAudit: {
      objective: '世界上最好的主动智能',
      status: 'NOT_ACHIEVED',
      worldBestEstablished: false,
      verifiedScope: 'Matched agent comparison on the package-bound scenario inventory and evidence rules.',
      missing: ['natural longitudinal deployment', 'real human interruption and trust outcomes', 'independent external reproduction', 'independent superiority'],
    },
  };
}

export async function runEvaluation(options = {}) {
  const packagePath = path.resolve(options.packagePath ?? defaultPackagePath);
  const outputPath = path.resolve(options.outputPath ?? defaultOutputPath);
  const packageJson = loadPackage(packagePath);
  assertPackageReady(packageJson);
  const bindings = verifyBindings(packageJson, packagePath);
  if (fs.existsSync(outputPath)) throw new MatchedComparisonError('MATCHED_OUTPUT_EXISTS', 'Refusing to overwrite existing comparison evidence');
  const rawRoot = path.resolve(options.rawOutputDir ?? path.join(repoRoot, packageJson.artifacts.rawOutputDir));
  if (fs.existsSync(rawRoot) && fs.readdirSync(rawRoot).length > 0) throw new MatchedComparisonError('MATCHED_RAW_OUTPUT_EXISTS', 'Refusing to overwrite nonempty raw output directory');
  fs.mkdirSync(rawRoot, { recursive: true });
  const candidate = runAgent(packageJson.candidate, packageJson, bindings, rawRoot, 'candidate');
  const baseline = runAgent(packageJson.baseline, packageJson, bindings, rawRoot, 'baseline');
  const report = compareReports(candidate, baseline, packageJson, packagePath);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${stable(report)}\n`, { flag: 'wx' });
  return {
    status: 'PASS',
    outputPath,
    reportSha256: fileSha256(outputPath),
    candidate: packageJson.candidate.name,
    baseline: packageJson.baseline.name,
    metricDeltas: report.metricDeltasCandidateMinusBaseline,
    pairedUtility: report.pairedUtility,
    superiorityEstablished: report.superiorityEstablished,
  };
}

function optionsFrom(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index].replace(/^--/, '');
    const value = argv[index + 1];
    if (!key || value === undefined) throw new MatchedComparisonError('MATCHED_ARGUMENT_INVALID', `Invalid argument: ${argv[index]}`);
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
    console.log(JSON.stringify({ status: 'FAIL', errorCode: error?.code ?? 'MATCHED_COMPARISON_ERROR', errorClass: error?.name ?? 'Error' }, null, 2));
    process.exitCode = 1;
  }
}
