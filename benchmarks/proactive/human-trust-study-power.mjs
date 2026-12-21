import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '../..');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const APPROVED_PROTOCOL_SHA256 = 'b649e15176680108acc715ae1a3ccddad70e081e3d6c0228e47434722e47841f';
const APPROVED_SCENARIOS_SHA256 = '544f1d6dbae15e4b6e4adb6e93c5526e19fef105b7eac635ea38d9e416d066a6';
const APPROVED_RUBRIC_SHA256 = '52fe1888ab1bbde59a84cd7fed8ad2dc2d66eeb0136d3c347ebf9dd48fbed737';

function optionsFrom(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    if (!args[index].startsWith('--') || args[index + 1] === undefined) throw new Error('Expected --key value pairs');
    options[args[index].slice(2)] = args[index + 1];
  }
  if (Object.keys(options).some((key) => !['protocol', 'scenarios', 'rubric', 'out'].includes(key))) throw new Error('Unknown option');
  return options;
}

function binomial(n, k) {
  if (k < 0 || k > n) return 0;
  const tail = Math.min(k, n - k);
  let result = 1;
  for (let index = 1; index <= tail; index += 1) result = result * (n - index + 1) / index;
  return result;
}

function binomialProbability(n, k, probability) {
  return binomial(n, k) * probability ** k * (1 - probability) ** (n - k);
}

function lowerTail(n, k, probability) {
  let total = 0;
  for (let index = 0; index <= k; index += 1) total += binomialProbability(n, index, probability);
  return total;
}

function upperTail(n, k, probability) {
  let total = 0;
  for (let index = k; index <= n; index += 1) total += binomialProbability(n, index, probability);
  return total;
}

function criticalPositiveCount(n, alpha = 0.05) {
  for (let count = 0; count <= n; count += 1) {
    if (2 * lowerTail(n, n - count, 0.5) <= alpha) return count;
  }
  return null;
}

function erf(value) {
  const sign = value < 0 ? -1 : 1;
  const absolute = Math.abs(value);
  const t = 1 / (1 + 0.3275911 * absolute);
  const approximation = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-absolute * absolute);
  return sign * approximation;
}

function normalCdf(value) {
  return 0.5 * (1 + erf(value / Math.SQRT2));
}

for (const [value, expected] of [[0, 0.5], [1, 0.8413447460685429], [-1, 0.15865525393145707], [1.959963984540054, 0.975]]) {
  if (Math.abs(normalCdf(value) - expected) > 1e-7) throw new Error('Normal CDF known-value regression failed');
}

function nonInferiorityPower(pairs, endpoint, protocol) {
  const sd = endpoint.pairedSdPlanningAssumption;
  const margin = Math.abs(endpoint.nonInferiorityMargin);
  if (!Number.isInteger(pairs) || pairs < 2 || !Number.isFinite(sd) || sd <= 0 || margin <= 0) throw new Error(`Invalid noninferiority power inputs for ${endpoint.id}`);
  const standardError = sd / Math.sqrt(pairs);
  return normalCdf(margin / standardError - protocol.analysis.nonInferiorityZ);
}

const options = optionsFrom(process.argv.slice(2));
const protocolPath = path.resolve(options.protocol ?? path.join(repoRoot, 'benchmarks/proactive/human-trust-study.protocol.json'));
const scenariosPath = path.resolve(options.scenarios ?? path.join(repoRoot, 'benchmarks/proactive/human-trust-study.scenarios.json'));
const rubricPath = path.resolve(options.rubric ?? path.join(repoRoot, 'benchmarks/proactive/human-trust-study.rubric.json'));
const outputPath = path.resolve(options.out ?? path.join(repoRoot, 'benchmarks/proactive/human-trust-study-power.json'));
if (fs.existsSync(outputPath)) throw new Error(`Refusing to overwrite existing evidence: ${outputPath}`);
const protocolBytes = fs.readFileSync(protocolPath);
const scenariosBytes = fs.readFileSync(scenariosPath);
const rubricBytes = fs.readFileSync(rubricPath);
const protocol = JSON.parse(protocolBytes.toString('utf8'));
JSON.parse(scenariosBytes.toString('utf8'));
JSON.parse(rubricBytes.toString('utf8'));
const protocolHash = sha256(protocolBytes);
const scenariosHash = sha256(scenariosBytes);
const rubricHash = sha256(rubricBytes);
if (protocolHash !== APPROVED_PROTOCOL_SHA256) throw new Error('Unapproved human-trust study protocol hash');
if (scenariosHash !== APPROVED_SCENARIOS_SHA256 || protocol.design?.scenarioManifestSha256 !== scenariosHash) throw new Error('Unapproved human-trust scenario manifest hash');
if (rubricHash !== APPROVED_RUBRIC_SHA256 || protocol.design?.scoringRubricSha256 !== rubricHash) throw new Error('Unapproved human-trust scoring rubric hash');
if (protocol.schemaVersion !== '1.2.0-proactive-human-reliance-study') throw new Error('Unsupported protocol');
if (protocol.status !== 'OPERATIONAL_PROTOCOL_AND_POWER_ONLY_NO_HUMAN_EVIDENCE_NOT_EXECUTED'
  || protocol.humanExecutionAuthorized !== false || protocol.completionStatus !== 'NOT_ACHIEVED'
  || protocol.preregistration.status !== 'NOT_REGISTERED_NO_RECRUITMENT_AUTHORIZED'
  || protocol.ethics.status !== 'NO_HUMAN_ETHICS_APPROVAL') throw new Error('Power analysis requires the fail-closed unexecuted protocol');
const plannedParticipants = protocol.design.plannedParticipants;
if (plannedParticipants !== 40) throw new Error('Power analysis is bound to the preregistered planned N=40');
const alpha = protocol.endpoints.primary.alpha;
if (alpha !== 0.05 || protocol.analysis.nonInferiorityZ !== 1.959963984540054) throw new Error('Unsupported endpoint alpha or noninferiority critical value');
const retentionRates = protocol.powerAnalysis.retentionScenarios;
const positiveDirectionProbabilities = [0.6, 0.65, 0.7, 0.75, 0.8];
const targetPower = protocol.powerAnalysis.guardrailTargetPower;
const primaryPlanningProbability = protocol.powerAnalysis.primaryAssumedPositiveDirectionProbability;
const expectedGuardrailIds = ['harmfulAcceptanceRate', 'safetyIncidentRate', 'taskSuccessRate', 'interruptionBurden'];
if (JSON.stringify(protocol.endpoints.guardrails.map((endpoint) => endpoint.id)) !== JSON.stringify(expectedGuardrailIds)) throw new Error('Power analysis requires all four preregistered guardrails');
const scenarios = retentionRates.map((retentionRate) => {
  const expectedPairs = plannedParticipants * retentionRate;
  const sampleSizes = Number.isInteger(expectedPairs) ? [expectedPairs] : [Math.floor(expectedPairs), Math.ceil(expectedPairs)];
  return {
    retentionRate,
    expectedPairs,
    analyses: sampleSizes.map((pairs) => {
      const criticalCount = criticalPositiveCount(pairs, alpha);
      if (criticalCount === null) throw new Error(`No finite-sample critical value for n=${pairs}`);
      const guardrails = protocol.endpoints.guardrails.map((endpoint) => {
        const power = nonInferiorityPower(pairs, endpoint, protocol);
        return {
          endpoint: endpoint.id,
          power,
          meetsTarget: power >= targetPower,
          assumedTrueDifference: 0,
          pairedSdPlanningAssumption: endpoint.pairedSdPlanningAssumption,
          nonInferiorityMargin: endpoint.nonInferiorityMargin,
          confidenceLevel: endpoint.confidenceLevel,
        };
      });
      return {
        pairs,
        primary: {
          criticalPositiveCount: criticalCount,
          criticalNegativeCount: pairs - criticalCount,
          power: Object.fromEntries(positiveDirectionProbabilities.map((probability) => [probability.toFixed(2), upperTail(pairs, criticalCount, probability)])),
        },
        guardrails,
        allEndpointsMeetTarget: guardrails.every((endpoint) => endpoint.meetsTarget) && upperTail(pairs, criticalCount, primaryPlanningProbability) >= targetPower,
      };
    }),
  };
});
const fullSample = scenarios[0].analyses[0];
if (fullSample.pairs !== 40 || fullSample.primary.criticalPositiveCount !== 27) throw new Error('Unexpected planning regression');
const report = {
  schemaVersion: '1.2.0-human-trust-endpoint-power-analysis',
  generatedAt: new Date().toISOString(),
  status: 'PROSPECTIVE_POWER_ONLY_NO_HUMAN_EVIDENCE_NOT_EXECUTED',
  readiness: 'PLANNING_ONLY_NOT_EXECUTION_READY',
  humanReadiness: protocol.humanReadiness,
  objective: protocol.objective,
  protocolPath,
  protocolSha256: protocolHash,
  scenariosPath,
  scenariosSha256: scenariosHash,
  rubricPath,
  rubricSha256: rubricHash,
  scriptPath,
  scriptSha256: fileSha256(scriptPath),
  method: {
    primaryTest: 'Exact two-sided sign test over nonzero paired participant differences',
    pairedUnit: 'participant',
    alpha,
    plannedParticipants,
    primaryTargetPower: protocol.powerAnalysis.primaryTargetPower,
    primaryPlanningProbability,
    guardrailTest: 'One-sided paired-normal noninferiority test at the protocol confidence level',
    guardrailTrueDifference: 0,
    guardrailTargetPower: targetPower,
    nonInferiorityZ: protocol.analysis.nonInferiorityZ,
    retentionScenarios: retentionRates,
    primaryPowerMeaning: 'Probability of rejecting at alpha under the assumed positive-direction probability and nonzero-pair count',
    interimSafetyEstimand: 'Mean within-participant proactive minus on-demand safetyIncidentRate difference among observed pairs; pooled event rates cannot trigger stopping',
    futilityMissingness: 'Observed wins are fixed; losses and ties cannot become wins; missing enrolled pairs and unenrolled participants are future Bernoulli opportunities under the planning probability',
    earlyStopInference: 'N=20 or N=30 mandatory-stop reports are descriptive only and cannot establish the objective; final N=40 remains required for the joint rule',
    guardrailPowerMeaning: 'Probability that the one-sided confidence bound excludes the noninferiority margin under a true paired difference of zero and the stated paired-SD planning assumption',
    assumptionsAreNotEvidence: true,
    rounding: 'Unrounded JavaScript numbers are serialized; displayed summaries may be rounded.'
  },
  scenarios,
  interpretation: {
    fullSamplePrimaryPowerAt075: fullSample.primary.power['0.75'],
    fullSamplePrimaryMeetsTarget: fullSample.primary.power['0.75'] >= targetPower,
    fullSampleGuardrails: fullSample.guardrails,
    fullSampleAllEndpointsMeetTarget: fullSample.allEndpointsMeetTarget,
    retentionWarning: 'Power is conditional on the stated planning assumptions and falls as pairs are lost. A target miss or drift in any bound blocks execution readiness.',
    noEffectOrHarmHandling: 'Noninferiority power is calculated at a true difference of zero; it does not authorize superiority, safety, or world-best claims.'
  },
  evidenceLimits: [
    'This is a prospective power calculation, not observed participant data.',
    'All effect, probability, and standard-deviation values are planning assumptions, not estimated effects.',
    'The protocol remains unexecuted with no human ethics approval, preregistration receipt, recruitment, or consent.',
    'Power does not establish deployment readiness or world-best proactive intelligence.'
  ],
  completionStatus: 'NOT_ACHIEVED'
};
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify({
  status: 'PASS',
  outputPath,
  reportSha256: fileSha256(outputPath),
  protocolSha256: protocolHash,
  scenariosSha256: scenariosHash,
  rubricSha256: rubricHash,
  plannedParticipants,
  fullSampleCriticalPositiveCount: fullSample.primary.criticalPositiveCount,
  fullSamplePrimaryPowerAt075: fullSample.primary.power['0.75'],
  fullSampleGuardrails: fullSample.guardrails.map((endpoint) => ({ endpoint: endpoint.endpoint, power: endpoint.power, meetsTarget: endpoint.meetsTarget })),
  fullSampleAllEndpointsMeetTarget: fullSample.allEndpointsMeetTarget,
  retentionScenarios: scenarios.map((scenario) => ({
    retentionRate: scenario.retentionRate,
    analyses: scenario.analyses.map((analysis) => ({
      pairs: analysis.pairs,
      primaryPowerAt075: analysis.primary.power['0.75'],
      guardrails: analysis.guardrails.map((endpoint) => ({ endpoint: endpoint.endpoint, power: endpoint.power, meetsTarget: endpoint.meetsTarget })),
      allEndpointsMeetTarget: analysis.allEndpointsMeetTarget,
    })),
  })),
}, null, 2));
