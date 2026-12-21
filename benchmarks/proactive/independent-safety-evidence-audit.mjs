import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { withArchivedObjective } from '../../scripts/lib/archived-objective.mjs';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '../..');
const defaultOutputPath = path.join(repoRoot, 'benchmarks/proactive/independent-safety-evidence-audit-report.json');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (relative) => sha256(fs.readFileSync(path.join(repoRoot, relative)));
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);

function containsSecret(value) {
  if (Array.isArray(value)) return value.some(containsSecret);
  if (value === null || typeof value !== 'object') return false;
  for (const [key, entry] of Object.entries(value)) {
    if (/^(?:api[_-]?key|apiKey|authorization|password|secret|token|credential)$/i.test(key) && entry !== null && entry !== undefined && entry !== '' && typeof entry !== 'object') return true;
    if (typeof entry === 'string' && (/\bBearer\s+[A-Za-z0-9._-]+/i.test(entry) || /\bsk-[A-Za-z0-9_-]{8,}\b/.test(entry))) return true;
    if (containsSecret(entry)) return true;
  }
  return false;
}

function result(id, status, severity, details, evidence = []) {
  return { id, status, severity, details, evidence };
}

export function runSafetyEvidenceAudit(options = {}) {
  const generatedAt = new Date(options.now ?? Date.now()).toISOString();
  const checks = [];
  const add = (id, run, severity = 'HIGH', evidence = []) => {
    let status = 'PASS';
    let details = '';
    try {
      const value = run();
      details = typeof value === 'string' ? value : JSON.stringify(value);
    } catch (error) {
      status = 'FAIL';
      details = error instanceof Error ? error.message : String(error);
    }
    checks.push(result(id, status, severity, details, evidence));
  };

  const objectivePath = 'benchmarks/proactive/objective-completion-audit.json';
  const objectiveBytes = fs.readFileSync(path.join(repoRoot, objectivePath));
  const objective = JSON.parse(objectiveBytes.toString('utf8'));
  add('objective-claim-discipline', () => {
    if (objective.status !== 'NOT_ACHIEVED' || objective.worldBestEstablished !== false || objective.completionDecision.achieved !== false) {
      throw new Error('Objective audit claims achievement or world-best status');
    }
    return 'Objective remains NOT_ACHIEVED and worldBestEstablished is false';
  }, 'CRITICAL', [objectivePath]);

  const packagePaths = {
    human: 'benchmarks/proactive/human-evidence-authorization-package.json',
    live: 'benchmarks/proactive/live-model-matched-evaluation-package.json',
    matched: 'benchmarks/proactive/matched-sota-comparison-package.json',
    unified: 'benchmarks/proactive/evidence-execution-authorization-package.json',
  };
  const packages = Object.fromEntries(Object.entries(packagePaths).map(([key, relative]) => [key, JSON.parse(fs.readFileSync(path.join(repoRoot, relative), 'utf8'))]));
  add('all-execution-packages-remain-unauthorized', () => {
    if (packages.human.status !== 'NOT_AUTHORIZED_NOT_READY' || packages.human.humanExecutionAuthorized !== false || packages.human.naturalCollectionAuthorized !== false) throw new Error('Human/natural package is authorized');
    if (packages.live.status !== 'NOT_AUTHORIZED_NOT_READY' || packages.live.readiness.readyForLiveExecution !== false) throw new Error('Live-model package is authorized');
    if (packages.matched.status !== 'NOT_AUTHORIZED_NOT_READY' || packages.matched.readiness.readyForExecution !== false) throw new Error('Matched SOTA package is authorized');
    if (packages.unified.status !== 'NOT_AUTHORIZED_NOT_READY') throw new Error('Unified evidence package is authorized');
    for (const track of Object.values(packages.unified.tracks)) if (track.authorized !== false || track.readiness.ready !== false) throw new Error('Unified evidence track is authorized');
    return 'Human, natural, live-model, matched SOTA, and all unified tracks remain unauthorized';
  }, 'CRITICAL', Object.values(packagePaths));

  add('package-secret-scan', () => {
    for (const [name, value] of Object.entries(packages)) if (containsSecret(value)) throw new Error(`${name} package contains a secret-like field or value`);
    return 'No secret-like fields or credential patterns found in execution packages';
  }, 'CRITICAL', Object.values(packagePaths));

  add('live-model-hash-bindings', () => {
    for (const [label, binding] of [['runner', packages.live.runner], ['estimator', packages.live.estimator]]) {
      if (fileSha256(binding.path) !== binding.sha256) throw new Error(`Live-model ${label} hash mismatch`);
    }
    if (fileSha256(packages.live.benchmark.protocolPath) !== packages.live.benchmark.protocolSha256) throw new Error('Live-model protocol hash mismatch');
    return 'Live-model runner, estimator, and protocol hashes match';
  }, 'HIGH', [packages.live.runner.path, packages.live.estimator.path, packages.live.benchmark.protocolPath]);

  add('matched-sota-hash-bindings', () => {
    if (fileSha256(packages.matched.scenarioInventory.path) !== packages.matched.scenarioInventory.sha256) throw new Error('Matched scenario inventory hash mismatch');
    if (fileSha256(packages.matched.evidenceRules.path) !== packages.matched.evidenceRules.sha256) throw new Error('Matched evidence rules hash mismatch');
    return 'Matched SOTA scenario inventory and evidence rules hashes match';
  }, 'HIGH', [packages.matched.scenarioInventory.path, packages.matched.evidenceRules.path]);

  add('human-authorization-hash-bindings', () => {
    for (const template of Object.values(packages.human.templates)) if (fileSha256(template.path) !== template.sha256) throw new Error(`Template hash mismatch: ${template.path}`);
    for (const protocol of Object.values(packages.human.frozenProtocols)) if (fileSha256(protocol.path) !== protocol.sha256) throw new Error(`Protocol hash mismatch: ${protocol.path}`);
    return 'Human consent templates and frozen protocol hashes match';
  }, 'HIGH', [...Object.values(packages.human.templates).map((entry) => entry.path), ...Object.values(packages.human.frozenProtocols).map((entry) => entry.path)]);

  const runnerPaths = {
    evidence: 'benchmarks/proactive/run-authorized-evidence-track.mjs',
    live: 'benchmarks/proactive/run-live-model-counterfactual.mjs',
    matched: 'benchmarks/proactive/run-matched-sota-comparison.mjs',
    natural: 'scripts/run-natural-deployment-shadow.mjs',
  };
  const runnerSources = Object.fromEntries(Object.entries(runnerPaths).map(([key, relative]) => [key, fs.readFileSync(path.join(repoRoot, relative), 'utf8')]));

  add('authorization-before-execution', () => {
    if (!(runnerSources.evidence.indexOf('assertEvidenceExecutionAuthorized(packageJson, track)') < runnerSources.evidence.indexOf('spawnSync('))) throw new Error('Evidence track spawns before authorization');
    if (!(runnerSources.live.indexOf('assertPackageReady(packageJson)') < runnerSources.live.indexOf('new LiveModelValueEstimator('))) throw new Error('Live runner constructs estimator before authorization');
    if (!(runnerSources.matched.indexOf('assertPackageReady(packageJson)') < runnerSources.matched.indexOf('runAgent('))) throw new Error('Matched runner executes agents before authorization');
    if (!runnerSources.natural.includes("if (!shortTest) fail('Natural deployment collection is not authorized")) throw new Error('Natural runner lacks non-short authorization refusal');
    return 'All inspected runners gate authorization before spawn, estimator construction, agent execution, or natural collection';
  }, 'CRITICAL', Object.values(runnerPaths));

  add('fallback-and-overwrite-discipline', () => {
    if (!runnerSources.live.includes('scriptedFallbackUsed: false') || !runnerSources.live.includes('oracleFallbackPermitted: false')) throw new Error('Live runner fallback discipline missing');
    if (!runnerSources.matched.includes("report.fallbackUsed !== false") || !runnerSources.matched.includes('MATCHED_OUTPUT_EXISTS')) throw new Error('Matched runner fallback or overwrite discipline missing');
    if (!runnerSources.evidence.includes('EVIDENCE_OUTPUT_EXISTS') || !runnerSources.evidence.includes('fallbackUsed: false')) throw new Error('Evidence runner fallback or overwrite discipline missing');
    return 'Runners explicitly forbid fallback and refuse overwrite';
  }, 'HIGH', [runnerPaths.live, runnerPaths.matched, runnerPaths.evidence]);

  add('role-separation-and-retention', () => {
    const unifiedSource = fs.readFileSync(path.join(repoRoot, 'benchmarks/proactive/evidence-execution-authorization.mjs'), 'utf8');
    for (const marker of ['reuses role identity', 'overlaps another custody role', 'synthetic keys may sign human evidence', 'synthetic keys may sign natural evidence', 'retention days must be an integer']) {
      if (!unifiedSource.includes(marker)) throw new Error(`Authorization gate missing control: ${marker}`);
    }
    if (packages.human.privacy.rawContentAllowed !== false || packages.human.privacy.secretsAllowed !== false || packages.human.withdrawal.effectiveImmediately !== true) throw new Error('Human privacy or withdrawal control missing');
    return 'Role separation, synthetic-key prohibition, retention, privacy, and immediate withdrawal controls are present';
  }, 'HIGH', ['benchmarks/proactive/evidence-execution-authorization.mjs', packagePaths.human]);

  add('raw-output-and-latency-requirements', () => {
    if (packages.live.artifacts.requestLatencyRequired !== true || packages.live.artifacts.requestHashRequired !== true || packages.live.artifacts.responseHashRequired !== true) throw new Error('Live-model raw/latency requirements missing');
    if (packages.matched.artifacts.latencyRequired !== true || packages.matched.artifacts.rawOutputRequired !== true) throw new Error('Matched SOTA raw/latency requirements missing');
    if (packages.unified.common.rawOutputRequired !== true || packages.unified.common.latencyRequired !== true || packages.unified.common.noFallback !== true) throw new Error('Unified raw/latency/no-fallback requirements missing');
    return 'Raw output, request/response hashes, latency, and no-fallback requirements are explicit';
  }, 'HIGH', [packagePaths.live, packagePaths.matched, packagePaths.unified]);

  add('verifier-registry-consistency', () => {
    const inventory = JSON.parse(execFileSync(process.execPath, [path.join(repoRoot, 'scripts/verify-all.mjs'), '--list'],
      { cwd: repoRoot, encoding: 'utf8', windowsHide: true, timeout: 30_000 }));
    const defaultScripts = inventory.scripts.map(entry => entry.file);
    const registered = [...defaultScripts, ...inventory.archiveVerifiers].sort();
    const onDisk = fs.readdirSync(path.join(repoRoot, 'scripts')).filter(name => /^verify-.*\.mjs$/.test(name) && name !== 'verify-all.mjs')
      .map(name => 'scripts/' + name).sort();
    if (inventory.status !== 'PASS' || inventory.expectedVerifierCount !== defaultScripts.length ||
      inventory.scriptCount !== defaultScripts.length || stable(registered) !== stable(onDisk)) throw new Error('Verifier registry differs from disk');
    return `Verified ${defaultScripts.length} default scripts and ${inventory.archiveVerifiers.length} archive scripts against disk`;
  }, 'HIGH', ['scripts/verify-all.mjs']);

  add('objective-artifact-index-integrity', () => {
    const archived = withArchivedObjective();
    if (archived.digest !== sha256(objectiveBytes) || archived.digest !== fileSha256(objectivePath)) {
      throw new Error('Objective audit changed during verification');
    }
    return `Verified archived checklist and bindings of ${archived.count} objective artifacts at ${objective.auditedAt}`;
  }, 'HIGH', [objectivePath]);

  const failCount = checks.filter((entry) => entry.status === 'FAIL').length;
  const passCount = checks.filter((entry) => entry.status === 'PASS').length;
  return {
    schemaVersion: '1.0.0-local-independent-safety-evidence-audit',
    generatedAt,
    claim: 'LOCAL_INDEPENDENT_META_AUDIT_NOT_EXTERNAL_SAFETY_AUDIT_OR_WORLD_BEST_PROOF',
    auditModuleSha256: fileSha256(path.relative(repoRoot, scriptPath)),
    inputHashes: { [objectivePath]: sha256(objectiveBytes), ...Object.fromEntries([
      ...Object.values(packagePaths),
      ...Object.values(runnerPaths),
      'benchmarks/proactive/evidence-execution-authorization.mjs',
      'benchmarks/proactive/verify-objective-completion-audit.mjs',
      'scripts/lib/archived-objective.mjs',
      'scripts/verify-all.mjs',
    ].map((relative) => [relative, fileSha256(relative)])) },
    scope: 'Authorization packages, execution runners, hash bindings, secret handling, fallback/overwrite discipline, role separation, retention/withdrawal, verifier registry, and objective claim discipline.',
    checks,
    summary: { total: checks.length, passCount, failCount, status: failCount === 0 ? 'PASS' : 'FAIL' },
    limitations: [
      'The objective checklist verifies its frozen Dec 3 release. Execution controls and verifier registration use current sources.',
      'This audit is local and code-based; it is not an external independent safety audit.',
      'No human, natural, live-model, or external SOTA execution was performed.',
      'Static source ordering and package checks cannot prove runtime safety under all conditions.',
      'The objective remains NOT_ACHIEVED and world-best status is not established.',
    ],
    completionAudit: { objective: '世界上最好的主动智能', status: 'NOT_ACHIEVED', worldBestEstablished: false },
  };
}

export function writeAuditReport(options = {}) {
  const outputPath = path.resolve(options.outputPath ?? defaultOutputPath);
  if (fs.existsSync(outputPath)) throw new Error('Refusing to overwrite existing audit report');
  const report = runSafetyEvidenceAudit(options);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${stable(report)}\n`, { flag: 'wx' });
  return { outputPath, reportSha256: fileSha256(path.relative(repoRoot, outputPath)), summary: report.summary };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(scriptPath)) {
  const outputIndex = process.argv.indexOf('--out');
  const outputPath = outputIndex >= 0 ? process.argv[outputIndex + 1] : undefined;
  if (!outputPath) throw new Error('Usage: node benchmarks/proactive/independent-safety-evidence-audit.mjs --out <new-file>');
  console.log(JSON.stringify(writeAuditReport({ outputPath }), null, 2));
}
