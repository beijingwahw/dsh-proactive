// Reconstruct the persisted learner of one fresh single-calendar actor from
// the scored settlement stream. No production learner or checkpoint restore.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { IndependentFileCalibration } from './file-evidence-learning-audit.mjs';
import { extend, matchesTracking, windowPrefix } from './score-terminal-prefix.mjs';
import { hullForecast, challengeDecision, matchesHull } from './score-hull-monitor.mjs';

const scopes = ['root', 'secondary'];
const context = 'file-task/1000';
const sha = text => createHash('sha256').update(text).digest('hex');
const cell = changes => 2 * Number(changes.root) + Number(changes.secondary);

function matchesForecast(event, windows, prefix, transfer) {
  const { originalReceipt: prior, receipt: action, queryReceipt: query } = event;
  const { task, query: read } = event.evidence.raw;
  // A 31-task calendar fits in the 32-window model. The entire preceding
  // prefix must already be observed before using it for this task.
  const n = windows.length, counts = [0, 0, 0, 0];
  const monitored = transfer?.version === 'window-transfer.v4' && task.phase === 'eval';
  const hull = monitored ? hullForecast(prefix) : undefined;
  for (const row of windows) counts[cell(row.changes)]++;
  const predictions = { root: (1 + counts[2] + counts[3]) / (n + 2),
    secondary: (1 + counts[1] + counts[3]) / (n + 2) };
  const forecast = { context, horizonMs: 1000, at: task.windowStart, priorAlpha: 1, priorBeta: 1,
    maxRecent: 32, predictions, samples: { root: n, secondary: n },
    joint: { version: 'joint-pair.v1', scopes, counts, windowIds: windows.map(w => w.id) } };
  for (const { context: c } of [prior, action]) {
    const menu = c.adaptiveWindow?.pairedSource;
    const decision = hull && challengeDecision(hull, menu);
    if (c.parameterAt !== task.windowStart || c.worldForecastTarget !== 'baseline-change-given-file-task'
      || !matchesHull(c.adaptiveWindow?.hull, decision ? { ...hull, decision } : hull, menu)
      || !matchesTracking(c.adaptiveWindow?.tracking, task.phase === 'train' ? undefined : prefix.tracking)
      || !equal(c.windowForecast, forecast) || !equal(c.rawPredictions, prior.predictions)) return false;
  }
  if (task.phase === 'train') {
    if (read || !equal(prior.predictions, predictions)) return false;
  } else {
    // The adaptive law replaces the raw marginals, but leaves the ordinary
    // window forecast above intact. Independent summation changes rounding.
    if (prefix.tracking && (!prior.policyVersion.endsWith('/' + transfer.version)
      || !equal(prior.context.adaptiveWindow.windowTransfer, transfer)
      || action.policyVersion !== prior.policyVersion)) return false;
    const { cells } = prior.context.adaptiveWindow;
    if (!Array.isArray(cells) || cells.length !== 4
      || !prefix.cells.every((p, i) => Number.isFinite(cells[i]) && Math.abs(p - cells[i]) <= 1e-12)
      || !equal(prior.predictions, { root: cells[2] + cells[3], secondary: cells[1] + cells[3] })) return false;
  }
  if (!read) return equal(action.predictions, prior.predictions);
  const { scope, qualifies } = read.observation;
  const option = query.context.windowPlan.options.find(row => row.probe === scope);
  return equal(action.predictions, option.responses[Number(qualifies)].predictions);
}

function observeArm(arms, id, at, success) {
  // Every executed action observes zero model tokens and no currency charge.
  // Work-credit tariffs are accounted for separately by the trajectory scorer.
  const arm = arms.get(id) ?? {
    evidence: { weightedSuccesses: .5, weightedFailures: .5, lastDecayedAt: at },
    tokensN: 0, tokensMean: 0, tokensM2: 0, costSum: 0, costN: 0, availabilityIncidents: 0, lastInfraAt: 0,
  };
  const e = arm.evidence, decay = .5 ** ((at - e.lastDecayedAt) / (30 * 86_400_000));
  e.weightedSuccesses = e.weightedSuccesses * decay + Number(success);
  e.weightedFailures = e.weightedFailures * decay + Number(!success);
  e.lastDecayedAt = at;
  arm.tokensN++;
  arms.set(id, arm);
}

export function singleLearnerMatches(state, events) {
  try {
    const c = state.config;
    if (c.mode !== 'full' || c.objective !== 'change' || c.forecast !== 'task-window'
      || c.byteChangeModel !== 'joint-pair.v1' || c.actionSampling !== 'epsilon-uniform-48.v1'
      || c.seed !== 1 || !equal(c.scopes, scopes) || !Array.isArray(events) || events.length !== 31
      || !Array.isArray(state.records) || state.records.length !== events.length) return false;
    const windows = [], hazards = [], journal = [], received = [], decisions = [];
    const arms = new Map(), calibration = new IndependentFileCalibration();
    let prefix = windowPrefix(c.windowTransfer), chainHead = '0'.repeat(64);
    for (const [i, event] of events.entries()) {
      const { originalReceipt: prior, receipt: action, evidence: { raw, verdict } } = event;
      const { task: { phase, windowStart, windowEnd }, observation: { files, at }, baseline } = raw;
      const r = state.records[i], success = verdict.goalAchieved;
      if (phase !== (i < 10 ? 'train' : 'eval') || windowEnd - windowStart !== 1000
        || !Number.isSafeInteger(at) || at < windowEnd || windows.at(-1)?.observedAt > windowStart
        || r.applied !== true || r.task.id !== event.taskId || typeof success !== 'boolean'
        || !equal(r.priorDecision, prior) || !equal(r.decision, action) || !equal(r.verdict, verdict)
        || !equal(r.observation, raw.observation) || !equal(r.baseline, baseline)
        || !matchesForecast(event, windows, prefix, c.windowTransfer)) return false;
      const changes = Object.fromEntries(scopes.map(s => [s, files[s] !== baseline[s]]));
      if (!equal(changes, verdict.changed)) return false;
      windows.push({ id: prior.id + '/window', context, windowStart, windowEnd, observedAt: at, changes });
      for (const scope of scopes) if (changes[scope]) hazards.push({ scope, observedAt: at });
      prefix = extend(prefix, cell(changes));

      // Only the final action gives a learning label. Both policy receipts
      // are retained, while the query lives in the separate decision ledger.
      decisions.push(prior, action);
      const { id: decisionId, taskType: taskContext, chosenModel } = action;
      const forecastP = action.predictions[chosenModel], taskId = 'decision:' + decisionId;
      const agentId = 'model:' + chosenModel, evidenceKind = 'verified-goal', source = 'direct';
      if (!scopes.includes(chosenModel) || !Number.isFinite(forecastP) || forecastP < 0 || forecastP > 1) return false;
      const contributors = [{ agentId, success, tokens: 0 }];
      chainHead = sha([chainHead, taskId, agentId + ':0::' + Number(success) + ':', Number(success),
        forecastP, at, taskContext, 'decision:' + JSON.stringify([decisionId, evidenceKind])].join('|'));
      journal.push({ taskId, decisionId, forecastP, success, at, taskContext, source, evidenceKind, contributors, hash: chainHead });
      received.push([taskId, sha(JSON.stringify([taskId, decisionId, evidenceKind, source, success, forecastP,
        at, taskContext, [[agentId, success, null, 0, null]]]))]);
      observeArm(arms, agentId, at, success);
      calibration.observe(forecastP, Number(success));
    }
    const world = { stats: [], calibrations: [], scopeWindows: { version: 'scope-window.v1', records: windows },
      scopeHazard: { schemaVersion: 'dsh.scope-hazard.v2', events: hazards.slice(-32),
        config: { clusterGapMs: 0, forecastHorizonMs: 1000, topK: 2, hazardPriorAlpha: .01,
          periodicForecastEnabled: false, periodicMinIntervals: 5, periodicToleranceMs: 1000, maxEvents: 32 } } };
    const plasticity = { version: 2, events: journal.slice(-10), chainAnchor: journal.at(-11).hash, chainHead,
      received, decisions, learner: { arms: [...arms], calibrator: calibration.snapshot() },
      rejections: 0, randomState: 0, autoWindowCount: 0 };
    return equal(state.learner, { world, plasticity, randomState: 1, staticArm: null, lastEvidenceAt: windows.at(-1).observedAt });
  } catch {
    return false;
  }
}
