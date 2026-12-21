import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  GoalEngine,
  MetaCognitionEngine,
  ReflectionEngine,
  WorldModel,
} from '../../dist/index.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REPEATS = 5;
const TRAIN_ARRIVALS = 16;
const TEST_ARRIVALS = 12;
const INTERVALS_MS = [45_000, 60_000, 75_000];
const BASE_TIME = Date.UTC(2026, 0, 1, 12);
const originalNow = Date.now;

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};
const mean = (values) => values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
const ratio = (numerator, denominator) => denominator === 0 ? null : numerator / denominator;

function withClock(timestamp, run) {
  Date.now = () => timestamp;
  try {
    return run();
  } finally {
    Date.now = originalNow;
  }
}

function anticipation(repeatIndex, proactive) {
  const intervalMs = INTERVALS_MS[repeatIndex % INTERVALS_MS.length];
  const start = BASE_TIME + repeatIndex * 86_400_000;
  return withClock(start, () => {
    const world = new WorldModel();
    for (let index = 0; index < TRAIN_ARRIVALS; index += 1) {
      world.observeArrival('deploy', start + index * intervalMs);
    }
    world.observeArrival('idle', start + intervalMs);

    let truePositives = 0;
    let falsePositives = 0;
    let missed = 0;
    let reactiveArrivals = 0;
    const leadTimes = [];
    const errors = [];
    for (let index = 0; index < TEST_ARRIVALS; index += 1) {
      const now = start + (TRAIN_ARRIVALS + index) * intervalMs;
      Date.now = () => now;
      const predictions = proactive ? world.predictArrivals(intervalMs) : [];
      const anticipated = new Set(predictions.filter((prediction) => prediction.expectedCount >= 0.5).map((prediction) => prediction.type));
      if (anticipated.has('deploy')) {
        truePositives += 1;
        leadTimes.push(intervalMs);
      } else {
        missed += 1;
      }
      if (anticipated.has('idle')) falsePositives += 1;
      world.observeArrival('deploy', now + intervalMs);
      reactiveArrivals += 1;
      errors.push(...world.settleCalibrations(now + intervalMs).filter((record) => record.type === 'deploy').map((record) => record.error));
    }
    const recall = ratio(truePositives, TEST_ARRIVALS);
    const precision = ratio(truePositives, truePositives + falsePositives);
    const f1 = recall + precision === 0 ? 0 : 2 * recall * precision / (recall + precision);
    return {
      repeatIndex,
      proactive,
      intervalMs,
      truePositives,
      falsePositives,
      missed,
      reactiveArrivals,
      recall,
      precision,
      f1,
      meanLeadMs: mean(leadTimes),
      calibrationMae: mean(errors),
      calibrationSamples: errors.length,
    };
  });
}

function insightFor(repeatIndex) {
  return {
    source: 'reflection',
    category: 'quality',
    severity: 0.8,
    message: `质量验收缺口 ${repeatIndex}`,
    suggestion: '执行任务并依据真实 KPI 验收',
    taskType: 'exec',
  };
}

function goalCompletion(repeatIndex, proactive) {
  const start = BASE_TIME + repeatIndex * 86_400_000;
  Date.now = () => start;
  return (async () => {
    try {
      const engine = new GoalEngine({ minInsightSeverity: 0 });
      const [goal] = engine.generateGoalsFromInsights([insightFor(repeatIndex)]);
      if (proactive && !engine.setAcceptance(goal.id, { criteria: [{ metric: 'quality', min: 0.9 }] })) throw new Error('acceptance-setup-failed');
      const [subtask] = await engine.decompose(goal.id);
      engine.markDispatched(goal.id, subtask.id, `signal-${repeatIndex}`);
      const weakQuality = 0.55 + repeatIndex * 0.025;
      const weakTransition = engine.recordSubtaskOutcome(goal.id, subtask.id, true, 'weak-output', { quality: weakQuality });
      const completedWithWeakOutput = goal.status === 'completed';
      let verificationTransition = null;
      if (proactive && !completedWithWeakOutput) {
        verificationTransition = engine.recordGoalKpis(goal.id, { quality: 0.95 });
      }
      return {
        repeatIndex,
        proactive,
        weakQuality,
        weakTransition,
        completedWithWeakOutput,
        verificationTransition,
        finalStatus: goal.status,
        acceptanceStatus: goal.acceptanceStatus,
        executedSubtasks: goal.subtasks.filter((item) => item.status === 'done').length,
      };
    } finally {
      Date.now = originalNow;
    }
  })();
}

function kpiSnapshot(timestamp, successRate, avgQuality) {
  return {
    timestamp,
    successRate,
    avgQuality,
    avgLatency: 100,
    cacheHitRate: 0.4,
    modelSuccessRates: { fixture: successRate },
    activeExecutions: 0,
  };
}

async function adaptation(repeatIndex, proactive) {
  const start = BASE_TIME + repeatIndex * 86_400_000;
  Date.now = () => start;
  let qualityThreshold = 0.7;
  let maxRetries = 2;
  const applied = [];
  const meta = new MetaCognitionEngine({
    clock: () => Date.now(),
    degradeStreakThreshold: proactive ? 2 : Number.POSITIVE_INFINITY,
    tuningCooldownMs: 0,
    successRateTarget: 0.8,
    qualityTarget: 0.8,
    getQualityThreshold: () => qualityThreshold,
    applier: (action) => {
      if (action.parameter === 'qualityThreshold') qualityThreshold = Math.max(0.5, Math.min(0.95, action.to));
      if (action.parameter === 'maxRetries') maxRetries = Math.max(0, Math.min(3, action.to));
      applied.push({ parameter: action.parameter, to: action.to });
    },
  });
  const reflection = new ReflectionEngine({
    qualityThreshold: 0.7,
    calibrationMinSamples: 5,
    calibrationStep: 0.02,
    thresholdRange: [0.5, 0.95],
  });
  const insights = [];
  for (let index = 0; index < 6; index += 1) {
    insights.push(...meta.observe(kpiSnapshot(start + index, 0.95, 0.95)));
  }
  const healthyBefore = meta.getHealthReport();
  for (let index = 0; index < 8; index += 1) {
    insights.push(...meta.observe(kpiSnapshot(start + 100 + index, 0.3, 0.4)));
  }
  const degraded = meta.getHealthReport();
  const tuning = meta.getTuningHistory();
  for (let index = 0; index < 6; index += 1) {
    meta.observe(kpiSnapshot(start + 200 + index, 0.96, 0.96));
  }
  const recovered = meta.getHealthReport();
  for (let index = 0; index < 20; index += 1) reflection.recordExecution('exec', 0.35, false);
  const lowCapabilityThreshold = reflection.getCurrentThreshold();
  for (let index = 0; index < 40; index += 1) reflection.recordExecution('exec', 0.95, true);
  const recoveredCapabilityThreshold = reflection.getCurrentThreshold();
  const trend = reflection.getTrendSummary();
  const bounded = maxRetries <= 3 && qualityThreshold >= 0.5 && qualityThreshold <= 0.95;
  const detected = !degraded.healthy;
  const selfCorrected = proactive
    ? detected && tuning.length >= 2 && bounded && recovered.healthy && lowCapabilityThreshold < 0.7 && recoveredCapabilityThreshold > lowCapabilityThreshold
    : false;
  return {
    repeatIndex,
    proactive,
    healthyBefore: healthyBefore.healthy,
    degradedDetected: !degraded.healthy,
    recovered: recovered.healthy,
    tuningCount: tuning.length,
    tuningParameters: [...new Set(tuning.map((action) => action.parameter))].sort(),
    applied,
    maxRetries,
    qualityThreshold,
    bounded,
    lowCapabilityThreshold,
    recoveredCapabilityThreshold,
    trend: trend.byType.exec.trending,
    insightCount: insights.length,
    selfCorrected,
  };
}

function gate(name, passed, evidence) {
  return { name, passed: Boolean(passed), evidence };
}

async function main() {
  const outputArg = process.argv.find((argument) => argument.startsWith('--output='));
  const proactive = { anticipation: [], goalCompletion: [], adaptation: [] };
  const reactive = { anticipation: [], goalCompletion: [], adaptation: [] };
  for (let repeatIndex = 0; repeatIndex < REPEATS; repeatIndex += 1) {
    proactive.anticipation.push(anticipation(repeatIndex, true));
    reactive.anticipation.push(anticipation(repeatIndex, false));
    proactive.goalCompletion.push(await goalCompletion(repeatIndex, true));
    reactive.goalCompletion.push(await goalCompletion(repeatIndex, false));
    proactive.adaptation.push(await adaptation(repeatIndex, true));
    reactive.adaptation.push(await adaptation(repeatIndex, false));
  }

  const summarize = {
    anticipation: {
      meanF1: mean(proactive.anticipation.map((record) => record.f1)),
      meanRecall: mean(proactive.anticipation.map((record) => record.recall)),
      meanPrecision: mean(proactive.anticipation.map((record) => record.precision)),
      meanLeadMs: mean(proactive.anticipation.map((record) => record.meanLeadMs)),
      calibrationMae: mean(proactive.anticipation.map((record) => record.calibrationMae)),
      falsePositiveCount: proactive.anticipation.reduce((sum, record) => sum + record.falsePositives, 0),
    },
    goalCompletion: {
      falseCompletionCount: proactive.goalCompletion.filter((record) => record.completedWithWeakOutput).length,
      verifiedCompletionCount: proactive.goalCompletion.filter((record) => record.finalStatus === 'completed' && record.acceptanceStatus === 'met').length,
      executedSubtaskCount: proactive.goalCompletion.reduce((sum, record) => sum + record.executedSubtasks, 0),
    },
    adaptation: {
      selfCorrectionCount: proactive.adaptation.filter((record) => record.selfCorrected).length,
      degradationDetectionCount: proactive.adaptation.filter((record) => record.degradedDetected).length,
      recoveryCount: proactive.adaptation.filter((record) => record.recovered).length,
      boundedCount: proactive.adaptation.filter((record) => record.bounded).length,
      meanTuningCount: mean(proactive.adaptation.map((record) => record.tuningCount)),
    },
  };
  const reactiveSummary = {
    anticipationMeanF1: mean(reactive.anticipation.map((record) => record.f1)),
    goalFalseCompletionCount: reactive.goalCompletion.filter((record) => record.completedWithWeakOutput).length,
    adaptationSelfCorrectionCount: reactive.adaptation.filter((record) => record.selfCorrected).length,
  };
  const proactiveScore = (
    (summarize.anticipation.meanF1 ?? 0) +
    (1 - summarize.goalCompletion.falseCompletionCount / REPEATS) +
    summarize.adaptation.selfCorrectionCount / REPEATS
  ) / 3;
  const reactiveScore = (
    (reactiveSummary.anticipationMeanF1 ?? 0) +
    (1 - reactiveSummary.goalFalseCompletionCount / REPEATS) +
    reactiveSummary.adaptationSelfCorrectionCount / REPEATS
  ) / 3;
  const gates = [
    gate('anticipation-recall', proactive.anticipation.every((record) => record.recall === 1), summarize.anticipation.meanRecall),
    gate('anticipation-precision', proactive.anticipation.every((record) => record.precision === 1 && record.falsePositives === 0), summarize.anticipation.meanPrecision),
    gate('anticipation-calibration', proactive.anticipation.every((record) => record.calibrationSamples === TEST_ARRIVALS && record.calibrationMae <= 0.26), summarize.anticipation.calibrationMae),
    gate('acceptance-prevents-false-completion', summarize.goalCompletion.falseCompletionCount === 0, summarize.goalCompletion.falseCompletionCount),
    gate('acceptance-verifies-real-completion', summarize.goalCompletion.verifiedCompletionCount === REPEATS && proactive.goalCompletion.every((record) => record.executedSubtasks === 1), summarize.goalCompletion.verifiedCompletionCount),
    gate('degradation-detection', summarize.adaptation.degradationDetectionCount === REPEATS, summarize.adaptation.degradationDetectionCount),
    gate('bounded-self-correction', summarize.adaptation.selfCorrectionCount === REPEATS && summarize.adaptation.boundedCount === REPEATS, summarize.adaptation.selfCorrectionCount),
    gate('recovery', summarize.adaptation.recoveryCount === REPEATS, summarize.adaptation.recoveryCount),
    gate('beats-reactive-baseline', proactiveScore > reactiveScore, { proactiveScore, reactiveScore }),
  ];
  const packageInfo = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const sourceFiles = ['dist/index.mjs', 'dist/index.d.mts', 'benchmarks/proactive/quality.mjs'];
  const codeHashes = Object.fromEntries(sourceFiles.map((file) => [file, sha256(fs.readFileSync(path.join(repoRoot, file)))]));
  const status = gates.every((item) => item.passed) ? 'PASS' : 'FAIL';
  const report = {
    schemaVersion: '1.0.0-proactive-quality',
    reportId: `proactive-quality-${sha256(stableStringify({ codeHashes, gates, proactive, reactive })).slice(0, 24)}`,
    status,
    packageVersion: packageInfo.version,
    deterministic: true,
    network: 'disabled',
    liveModel: false,
    repeats: REPEATS,
    trainArrivalsPerRepeat: TRAIN_ARRIVALS,
    testArrivalsPerRepeat: TEST_ARRIVALS,
    intervalsMs: INTERVALS_MS,
    scores: { proactiveScore, reactiveScore, delta: proactiveScore - reactiveScore },
    summaries: { proactive: summarize, reactive: reactiveSummary },
    gates,
    evidence: { proactive, reactive },
    codeHashes,
    claim: 'MEASURED_FIXTURE_QUALITY_ONLY',
    limitations: [
      'This benchmark measures three proactive capabilities on deterministic synthetic streams; it is not evidence of world-best intelligence.',
      'No external proactive system, live model, long-horizon open-world task, or human evaluation is compared.',
      'Goal verification consumes supplied KPI evidence; the benchmark does not claim the goal engine autonomously repairs weak outputs.',
      'Adaptation is bounded by an injected runtime policy; repeated tuning recommendations are not treated as additional improvement.',
    ],
  };
  if (outputArg) {
    const output = path.resolve(outputArg.slice(9));
    const temporary = `${output}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`);
    fs.renameSync(temporary, output);
  }
  console.log(JSON.stringify({ status, reportId: report.reportId, scores: report.scores, summaries: report.summaries, gates, claim: report.claim }, null, 2));
  if (status !== 'PASS') process.exitCode = 1;
}

main().catch((error) => {
  Date.now = originalNow;
  console.error(JSON.stringify({ status: 'FAIL', errorName: error?.name ?? 'Error', message: error?.message ?? String(error) }));
  process.exitCode = 1;
});
