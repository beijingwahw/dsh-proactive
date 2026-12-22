import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { inspectTrajectoryOutcome } from './file-trajectory-evidence.mjs';
import { validTrialAssignment } from './lib/score-adaptive-support.mjs';
import { buildPersistence, checkPersistence, stepPersistence } from './lib/score-channel-persistence.mjs';
import { persistenceRule, signalRule } from './lib/score-file-signal.mjs';
import { directedEvent, guardedEvent, checkGuardSequence } from './lib/score-guard-sequence.mjs';
import { ageRule, isReleaseRule, pricedReleaseRule, releaseRule } from './lib/score-age-guard.mjs';
import { scoreFrozenRelease } from './lib/score-release-forecast.mjs';
import { policyTags } from './lib/score-policy-tags.mjs';
import { renewalPlans, verifyEvidenceHorizon } from './file-evidence-horizon-score.mjs';

const canonical = value => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? (Object.is(value, -0) ? '-0' : String(value)) : 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object') return 'null';
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
};
const digest = value => crypto.createHash('sha256').update(canonical(value)).digest('hex');
const finite = value => typeof value === 'number' && Number.isFinite(value);
const COST_KEYS = ['reasoning', 'waiting', 'action', 'verification', 'failure', 'information', 'total'];
const exactKeys = (record, keys) => record && typeof record === 'object' && !Array.isArray(record)
  && Object.keys(record).length === keys.length && keys.every(key => Object.hasOwn(record, key));
const validSource = id => typeof id === 'string' && /^[a-zA-Z0-9._/-]{1,128}$/.test(id);
const bestOf = (candidates, scores) => candidates.reduce((a, b) => scores[b] > scores[a] ? b : a);
const LOCKED_SUCCESSOR = 'locked-successor.v1';
const EVIDENCE_HORIZON = 'evidence-horizon.v1';
const precommitted = [LOCKED_SUCCESSOR,EVIDENCE_HORIZON,...renewalPlans];
const same = (a, b) => canonical(a) === canonical(b);
const near = (a, b) => finite(a) && finite(b) && Math.abs(a - b) <= 1e-12;
const hasPlan = (event, version) => event.originalReceipt?.context?.informationLookahead === version
  || event.receipt.context.informationLookahead === version
  || event.queryReceipt?.context?.learningRollout?.version === version;

function verifyChain(exported, options = {}) {
  if (!exported || exported.version !== 'file-trajectory-export.v1' || exported.cursorSource !== 'record-ordinal' || !Array.isArray(exported.events)) return { ok: false, reason: 'invalid-export' };
  if (exported.operations?.version !== 1 || !Array.isArray(exported.operations.records)) return { ok: false, reason: 'missing-operation-ledger' };
  const tasks = new Set(), decisions = new Set();
  let previous = '0'.repeat(64);
  for (let i = 0; i < exported.events.length; i += 1) {
    const event = exported.events[i];
    if (!event || event.tenantId !== exported.tenantId || tasks.has(event.taskId)
      || !['train','eval'].includes(event.receipt?.context?.phase)
      || event.evidence?.raw?.task?.phase !== event.receipt.context.phase) return { ok: false, reason: 'invalid-task-identity' };
    tasks.add(event.taskId);
    for (const receipt of [event.receipt, event.originalReceipt, event.queryReceipt].filter(Boolean)) {
      if (!receipt.id || decisions.has(receipt.id)) return { ok: false, reason: 'duplicate-decision-id' };
      if (typeof receipt.policyVersion !== 'string' || !receipt.policyVersion || !receipt.context
        || !Array.isArray(receipt.candidates) || !receipt.candidates.length)
        return { ok: false, reason: 'invalid-decision' };
      decisions.add(receipt.id);
    }
    if (event.sequence !== i + 1 || event.previousHash !== previous) return { ok: false, reason: 'cursor-or-chain-gap' };
    const { hash, ...body } = event;
    if (digest(body) !== hash) return { ok: false, reason: 'event-hash-mismatch' };
    previous = hash;
  }
  if (exported.head !== previous) return { ok: false, reason: 'head-mismatch' };
  const directed = exported.events.some(directedEvent), guarded = exported.events.some(guardedEvent);
  const releaseMechanisms = [];
  if (directed && guarded) return { ok: false, reason: 'mixed-signal-programs' };
  if (!guarded && exported.events.some(e => [e.receipt,e.originalReceipt,e.queryReceipt].some(d => d &&
    (isReleaseRule(d.context.signalTrial) || d.context.windowPlan?.release !== undefined
      || d.context.adaptiveWindow?.releaseForecast !== undefined || d.context.adaptiveWindow?.releaseVersion !== undefined
      || policyTags(d,e.receipt.context).some(isReleaseRule))))) return { ok: false, reason: 'unbound-release-trial' };
  if (directed || guarded) {
    const reason = checkGuardSequence(exported, checkDecisions, directed, releaseMechanisms, options.windowTransfer);
    if (reason) return { ok: false, reason };
  } else if (exported.events.some(e => e.receipt.context.adaptiveWindow?.persistence !== undefined
    || e.originalReceipt?.context?.adaptiveWindow?.persistence !== undefined
    || policyTags(e.receipt).includes(persistenceRule))) {
    let memory = buildPersistence(), scopes;
    for (const e of exported.events) {
      const p = e.originalReceipt?.context, w = p?.adaptiveWindow;
      const renewed = policyTags(e.receipt).includes(persistenceRule);
      if (e.receipt.context.phase === 'train') {
        if (renewed || memory.windows || w?.persistence !== undefined
          || e.receipt.context.adaptiveWindow?.persistence !== undefined || e.queryReceipt?.chosenModel !== 'none')
          return { ok: false, reason: 'renewal-outside-evaluation' };
        continue;
      }
      scopes ??= e.originalReceipt?.candidates;
      if ((!renewed && !/^[0-9a-f]{64}$/.test(p?.policyDefinitionHash)) || p?.acquisitionRule !== signalRule
        || w?.mode !== 'full' || w.signalLearning !== 'active' || scopes?.length !== 2
        || !same(scopes, e.originalReceipt.candidates) || !same(w, e.receipt.context.adaptiveWindow)
        || !checkPersistence(memory, w.persistence)) return { ok: false, reason: 'invalid-signal-persistence' };
      const evidence = inspectTrajectoryOutcome(e, exported.operations);
      if (!evidence.ok) return { ok: false, reason: evidence.reason };
      const { query, observation, baseline, task } = e.evidence.raw;
      const read = query?.observation;
      memory = stepPersistence(memory, read && observation.at <= task.deadlineAt
        ? { source: scopes.indexOf(read.scope), truth: Number(observation.files[read.scope] !== baseline[read.scope]),
          signal: Number(read.qualifies) } : null);
    }
  }
  if (!directed && !guarded && exported.events.some(e => e.receipt.context.signalTrial !== undefined
    || policyTags(e.receipt).includes('paired-query.v1'))) {
    let index = 0;
    for (const e of exported.events) {
      const p = e.originalReceipt?.context, plan = e.queryReceipt?.context?.windowPlan;
      if (e.receipt.context.phase === 'train') {
        if (index || p?.signalTrial !== undefined || e.queryReceipt?.context?.randomization !== undefined)
          return { ok: false, reason: 'trial-outside-evaluation' };
        continue;
      }
      const funded = p?.informationPolicy === 'value' && p.informationAllowance?.remaining > 0;
      const eligible = index % 2 === 0 && p?.remainingTasks > 1 && funded;
      if (p?.acquisitionRule !== 'adaptive-window-budget.v2' || !['none', 'value'].includes(p.informationPolicy)
        || !finite(plan?.total) || !validTrialAssignment(e, index, eligible,
          funded && plan.total > 1e-12 ? 'inspect:' + plan.probe : 'none'))
        return { ok: false, reason: 'invalid-query-trial' };
      index++;
    }
  }
  if (exported.events.some(e => [e.receipt,e.originalReceipt,e.queryReceipt].some(r => r && (
    r.context.horizonTraining !== undefined || policyTags(r, e.receipt.context).some(v =>
      ['paired-coverage.v1','pair-investment.v1','pair-budget.v1'].includes(v))))))
    return {ok:false,reason:'requires-horizon-training-audit'};
  if (exported.events.some(e => hasPlan(e, LOCKED_SUCCESSOR))) {
    const reason = checkSuccessorSequence(exported);
    if (reason) return { ok: false, reason };
  }
  if (exported.events.some(e => {
    const tags = policyTags(e.receipt);
    return renewalPlans.some(v => hasPlan(e, v) || tags.includes(v))
      || hasPlan(e, EVIDENCE_HORIZON) || e.originalReceipt?.context?.horizon !== undefined
      || e.receipt.context.horizon !== undefined || tags.includes(EVIDENCE_HORIZON);
  }))
    return verifyEvidenceHorizon(exported, options.horizonSource);
  return { ok: true, releaseMechanisms };
}

// Quota and task cadence are run-level facts. A local allowance that adds
// up correctly can still refund a previous inspection after a restart.
function checkSuccessorSequence({ events, operations }) {
  const first = events[0].originalReceipt?.context;
  let spent = 0;
  for (const [index, event] of events.entries()) {
    const p = event.originalReceipt?.context, a = event.receipt.context;
    const allowance = p?.informationAllowance;
    if (!p || !first || !allowance || p.phase !== 'eval' || p.informationLookahead !== LOCKED_SUCCESSOR
      || !Number.isSafeInteger(p.remainingTasks) || p.remainingTasks < 1 || p.remainingTasks > 128
      || p.remainingTasks !== first.remainingTasks - index || p.windowStart !== first.windowStart + index * 3000
      || p.nextTaskAt !== p.windowStart + 3000 || allowance.limit !== first.informationAllowance.limit
      || allowance.spent !== spent || allowance.remaining !== allowance.limit - spent
      || !same(p.skill, first.skill) || !same(p.conditionalMemory, first.conditionalMemory)
      || !['remainingTasks','nextTaskAt','conditionalMemory','conditionalEvidence','skill'].every(k => same(p[k], a[k])))
      return 'invalid-successor-sequence';
    const skill = p.skill;
    if (skill !== undefined && (!skill?.sourceTenant || !Number.isSafeInteger(skill.sourceCutoff)
      || skill.sourceCutoff > first.windowStart || !/^[0-9a-f]{64}$/.test(skill.digest))) return 'invalid-successor-source';
    const tag = policyTags(event.receipt);
    if (p.policyDefinitionHash === undefined
      ? !tag.includes(LOCKED_SUCCESSOR) || !tag.includes('query-budget.' + allowance.limit)
        || tag[0] !== p.metric || tag[1] !== p.mode
        || p.informationAccess !== 'unavailable' && !tag.includes('inspection.' + p.informationPolicy)
        || (tag.find(t => t.startsWith('skill.')) ?? null) !== (skill ? 'skill.' + skill.digest : null)
      : !/^[0-9a-f]{64}$/.test(p.policyDefinitionHash)
        || !event.queryReceipt?.policyVersion.includes('/' + event.receipt.policyVersion + '/' + LOCKED_SUCCESSOR + '/'))
      return 'invalid-successor-policy';
    if (index > 0) {
      const previous = events[index-1];
      const outcome = inspectTrajectoryOutcome(previous, operations);
      if (!outcome.ok) return outcome.reason;
      if (!checkSuccessorUpdate(previous, p)) return 'invalid-successor-update';
    }
    spent += event.evidence.queryAttemptCount ?? 0;
  }
}

// Independent two-file reconstruction. Each of 12 cells contains a regime
// and two validity bits. Both moving regimes have the same one-bit flip rate.
// Marginalizing the regime change directly avoids invoking the planner.
const bit = (i, j) => Number(Boolean(i & (2 >> j)));
// Compare all twelve cells, not just the two marginals. A read whose bytes
// changed again before settlement is excluded from the next posterior.
function checkSuccessorUpdate(previous, next) {
  const { receipt: action, evidence: { raw } } = previous;
  const state = action.context.conditionalEvidence, after = next.conditionalEvidence;
  if (!Array.isArray(state?.mass) || state.mass.length !== 12 || !Array.isArray(after?.mass)
    || after.mass.length !== 12 || !same(state.scopes, action.candidates) || next.mode !== action.context.mode) return false;
  if (['frozen','static'].includes(next.mode)) return same(state, after);
  if (next.mode === 'reset') return after.tick === 1 && after.mass.every(x => near(x,1/12));
  if (after.tick !== state.tick + 1 || after.taskAt !== next.windowStart || !same(after.observed, {})) return false;
  const { observation, baseline, task, query } = raw;
  const labels = new Map(), read = query?.observation, scope = action.chosenModel;
  if (next.mode !== 'value-frozen' && observation.at <= task.deadlineAt) {
    if (read && read.bytes === observation.files[read.scope] && read.bytes !== baseline[read.scope])
      labels.set(read.scope, Number(read.qualifies));
    let manifest;
    try { manifest = JSON.parse(observation.artifact); } catch { /* no verified label */ }
    const bytes = observation.files[scope];
    if (manifest?.version === action.context.metric && manifest.taskId === previous.taskId
      && manifest.operationId === previous.operationId && manifest.decisionId === action.id && manifest.scope === scope
      && bytes !== baseline[scope] && manifest.digest === crypto.createHash('sha256').update(Buffer.from(bytes,'base64')).digest('hex'))
      labels.set(scope, Number(isValidConfigBytes(bytes)));
  }
  const keep = 2 ** (-1 / state.halfLifeTasks);
  const posterior = state.mass.map((x,i) => {
    for (const [s,observed] of labels) {
      const j = action.candidates.indexOf(s);
      if (bit(i,next.mode === 'shuffled' ? 1-j : j) !== observed) return 0;
    }
    return x;
  });
  const total = posterior.reduce((a,b) => a+b,0);
  if (!(total > 0)) return false;
  return after.mass.every((value,j) => {
    const regime = Math.floor(j / 4);
    const expected = posterior.reduce((sum,x,i) => {
      const probability = (1-keep)/3 + keep * Number(Math.floor(i/4) === regime);
      const flips = Number(bit(i,0) !== bit(j,0)) + Number(bit(i,1) !== bit(j,1));
      const transition = regime === 0 ? Number(flips === 0) : regime === 1 ? keep ** (2-flips) * (1-keep) ** flips
        : flips === 0 ? keep : flips === 2 ? 1-keep : 0;
      return sum + x * probability * transition;
    },0);
    return near(value, expected / total);
  });
}

function successorMarginals(mass, keep) {
  return [0, 1].map(j => mass.reduce((sum, weight, i) => {
    const flip = (1 - keep) * (2 * (1 - keep) / 3 + keep * Number(i >= 4));
    return sum + weight * (bit(i, j) ? 1 - flip : flip);
  }, 0));
}

function checkSuccessorEvidence(event) {
  const { originalReceipt: prior, receipt: action, queryReceipt: q } = event;
  const { context: p, candidates: scopes } = prior;
  const { conditionalEvidence: belief, conditionalMemory: model, rawPredictions: change, windowForecast: window } = p;
  const { learningRollout: plan, predictedGain: gains } = q.context;
  if (p.metric !== 'valid-config-change.v1' || belief?.version !== model.version
    || !same(belief.scopes, scopes) || !Number.isSafeInteger(model.halfLifeTasks) || model.halfLifeTasks < 1
    || model.halfLifeTasks > 128 || belief.halfLifeTasks !== model.halfLifeTasks
    || !Array.isArray(belief.mass) || belief.mass.length !== 12
    || belief.mass.some(x => !finite(x) || x < 0 || x > 1) || !near(belief.mass.reduce((a,b) => a+b,0), 1)
    || !exactKeys(change, scopes) || !exactKeys(p.conditionalPredictions, scopes)
    || !same(window?.predictions, change) || !exactKeys(window?.samples, scopes)
    || window.maxRecent !== 32 || window.at !== p.windowStart || window.horizonMs !== 1000
    || window.priorAlpha !== 1 || window.priorBeta !== 1) return false;
  const keep = 2 ** (-1 / model.halfLifeTasks), mass = belief.mass;
  const validity = ['frozen','static'].includes(p.mode) && belief.tick > 0
    ? successorMarginals(mass, keep)
    : scopes.map((_, j) => mass.reduce((s, x, i) => s + x * bit(i,j), 0));
  const observed = event.evidence.raw.query?.observation;
  const nextCounts = [];
  for (const [j,s] of scopes.entries()) {
    const n = window.samples[s], hits = Math.round(change[s] * (n + 2) - 1);
    if (!Number.isSafeInteger(n) || n < 0 || n > 32 || hits < 0 || hits > n
      || change[s] !== (hits + 1) / (n + 2) || !near(p.conditionalPredictions[s], validity[j])
      || !near(prior.predictions[s], change[s] * validity[j])) return false;
    // The v1 export stores counts, not the oldest source bit. At the rolling
    // boundary test both feasible evictions, never infer one from the label.
    nextCounts.push(n < 32 ? [hits] : [hits, hits - 1].filter(h => h >= 0 && h <= 31));
    if (!observed || observed.scope === s) continue;
    let expected = prior.predictions[s];
    if (observed.bytes !== event.evidence.raw.baseline[observed.scope]) {
      const weights = mass.map((x, i) => bit(i, 1 - j) === Number(observed.qualifies) ? x : 0);
      expected = change[s] * weights.reduce((sum,x,i) => sum + x * bit(i,j),0) / weights.reduce((a,b) => a+b,0);
    }
    if (!near(action.predictions[s], expected)) return false;
  }
  const keys = scopes.map(s => 'inspect:' + s);
  if (p.remainingTasks === 1 || p.informationAllowance.remaining === 0 || p.mode !== 'full') {
    return keys.every(k => gains[k] === -.4) && plan.sensitivity === undefined
      && same(plan.extraLabelProbability, {}) && same(plan.preferenceChangeProbability, {});
  }
  if (plan.sensitivity?.scenario !== 'invert-both-successor-labels.v1') return false;
  // Evaluate the two frozen downstream lotteries in the same latent state.
  // Only an inspection of a changed, unchosen scope can add information.
  const grid = 2 ** 48;
  const cell = [19,1].map(n => Math.floor(n * grid / 20) / grid);
  const matches = (hits, read) => {
    const key = keys[read], other = 1 - read;
    const extra = prior.behaviorProbabilities[scopes[other]] * change[scopes[read]];
    let gain = -.4, reversal = -.4, switches = 0;
    for (const changed of [0,1]) {
      const world = extra * (changed ? change[scopes[other]] : 1 - change[scopes[other]]);
      const next = scopes.map((s,j) => (1 + hits[j] + (j === read ? 1 : changed)) / (3 + Math.min(31,window.samples[s])));
      for (const label of [0,1]) {
        if (!changed && label === 1) continue;
        const base = mass.map((x,i) => !changed || bit(i,other) === label ? x : 0);
        const projected = weights => {
          const sum = weights.reduce((a,b) => a+b,0);
          const future = successorMarginals(weights,keep).map((x,j) => x * next[j] / sum);
          return { sum, gap: future[0] - future[1], preferred: Number(future[1] > future[0]) };
        };
        const blind = projected(base);
        for (const seen of [0,1]) {
          const informed = projected(base.map((x,i) => bit(i,read) === seen ? x : 0));
          if (!informed.sum || informed.preferred === blind.preferred) continue;
          const probability = world * informed.sum;
          const shift = 10.5 * probability * (cell[informed.preferred] - cell[blind.preferred]);
          gain += shift * informed.gap;
          reversal += shift * (next[0] - next[1] - informed.gap);
          switches += probability;
        }
      }
    }
    const stress = plan.sensitivity;
    const threshold = stress.breakEvenReversal?.[key];
    return near(gains[key], gain) && near(plan.extraLabelProbability?.[key],extra)
      && near(plan.preferenceChangeProbability?.[key],switches) && near(stress.reversalGain?.[key],reversal)
      && (gain > 0 && reversal <= 0 ? near(threshold,gain / (gain - reversal)) : threshold === null);
  };
  return nextCounts[0].some(a => nextCounts[1].some(b => matches([a,b],0) && matches([a,b],1)));
}

function validateTimeSplit(events, options) {
  const split = options.timeSplit;
  if (split === undefined) return { ok: true };
  if (!split || !finite(split.trainUntil) || !finite(split.evalFrom) || split.trainUntil > split.evalFrom) {
    return { ok: false, reason: 'invalid-time-split' };
  }
  const training = events.filter(event => event.receipt?.context?.phase === (options.trainPhase ?? 'train'));
  const evaluation = events.filter(event => event.receipt?.context?.phase === (options.phase ?? 'eval'));
  const firstAt = event => (event.originalReceipt ?? event.receipt).at;
  const settled = event => event.evidence?.raw?.observation?.at;
  if (training.some(event => !finite(settled(event)) || settled(event) > split.trainUntil)
    || evaluation.some(event => !finite(firstAt(event)) || firstAt(event) < split.evalFrom)) {
    return { ok: false, reason: 'time-split-violation' };
  }
  return { ok: true, trainingSamples: training.length, evaluationSamples: evaluation.length };
}

// Replay the integer sampling law independently, including the floor at
// each boundary. A positive probability for the logged choice alone does
// not establish support for a target action on the other contexts.
function checkLaw(receipt, stage) {
  const { candidates, behaviorProbabilities: law, chosenModel: picked, context } = receipt;
  if (!Array.isArray(candidates) || !candidates.includes(picked) || new Set(candidates).size !== candidates.length
    || !exactKeys(law, candidates)
    || candidates.some(s => !Object.hasOwn(law,s) || !finite(law[s]) || law[s] < 0 || law[s] > 1)
    || Math.abs(candidates.reduce((n,s) => n + law[s],0) - 1) > 1e-12) return 'unknown-behavior-probabilities';
  if (law[picked] === 0) return 'support-violation';
  if (!exactKeys(receipt.predictions, candidates) || candidates.some(s => !finite(receipt.predictions[s]) || receipt.predictions[s] < 0 || receipt.predictions[s] > 1)) return 'unknown-action-prediction';
  if (!context || typeof receipt.policyVersion !== 'string') return 'unbound-action-draw';
  const { actionSampling, actionDistribution: distribution, actionRandomization: draw, actionEntropy: host } = context;
  if ([actionSampling, distribution, draw, host].every(x => x === undefined)) {
    return policyTags(receipt).includes('epsilon-uniform-48.v1') ? 'unbound-action-draw' : undefined;
  }
  const grid = 2 ** 48;
  const observed = stage === 'action' && context.dispatchPolicy === 'observed-value' && !!context.observedRevision;
  if (actionSampling !== (observed ? 'observed-best-48.v1' : 'epsilon-uniform-48.v1')
    || candidates.length < 2 || candidates.length > 16 || observed && candidates.length !== 2
    || !exactKeys(distribution, ['version', 'grid', 'preferred', 'thresholds'])
    || distribution.version !== actionSampling || !exactKeys(distribution.thresholds, candidates)
    || distribution.grid !== grid || !candidates.includes(distribution.preferred)
    || !exactKeys(draw, host ? ['stage','method','sourceId','numerator'] : ['stage','method','numerator'])
    || draw?.stage !== stage || draw.method !== (host?.method ?? 'crypto-uniform-48')
    || draw.sourceId !== host?.sourceId || host !== undefined && (!exactKeys(host, ['method','sourceId'])
      || host.method !== 'host-uniform-48.v1' || !validSource(host.sourceId))
    || !Number.isSafeInteger(draw.numerator) || draw.numerator < 0 || draw.numerator >= grid) return 'unbound-action-draw';
  let lower = 0, cumulative = 0;
  for (const s of candidates) {
    cumulative += 1 + (s === distribution.preferred ? 9 * candidates.length : 0);
    const upper = observed ? (s === distribution.preferred ? grid : lower)
      : Number(BigInt(cumulative) * BigInt(grid) / BigInt(10 * candidates.length));
    if (distribution.thresholds?.[s] !== upper || law[s] !== (upper - lower) / grid
      || (s === picked) !== (lower <= draw.numerator && draw.numerator < upper)) return 'action-draw-mismatch';
    lower = upper;
  }
}

function checkDecisions(event) {
  const prior = event.originalReceipt, action = event.receipt;
  const error = (prior && checkLaw(prior, 'prior')) || checkLaw(action, prior ? 'action' : 'prior');
  if (error) return error;
  const ctx = action.context, p = prior?.context;
  const tags = policyTags(action);
  const locked = precommitted.find(version => hasPlan(event,version) || tags.includes(version));
  if (locked && (!p?.lockedActionDraw || p.informationLookahead !== locked || ctx.informationLookahead !== locked
    || canonical(p.lockedActionDraw) !== canonical(ctx.actionRandomization)
    || canonical(p.lockedActionDraw) !== canonical(ctx.lockedActionDraw)
    || ctx.actionLawSource !== prior.id || p.actionSampling !== 'epsilon-uniform-48.v1')) return 'unbound-precommitted-action';
  if (locked === LOCKED_SUCCESSOR) {
    const q = event.queryReceipt, plan = q?.context.learningRollout;
    const keys = ['none', ...prior.candidates.map(s => 'inspect:' + s)];
    const gains = q?.context.predictedGain, allowance = p.informationAllowance;
    const current = prior.candidates.reduce((n,s) => n + prior.predictions[s] * prior.behaviorProbabilities[s], 0);
    if (!q || p.conditionalMemory?.version !== 'coupled-task-evidence.v1' || prior.candidates.length !== 2
      || !Number.isSafeInteger(p.remainingTasks) || p.remainingTasks < 1 || !allowance
      || plan?.version !== LOCKED_SUCCESSOR || plan.remainingTasks !== p.remainingTasks
      || plan.remainingReads !== allowance.remaining || plan.currentActionGain !== 0 || plan.verifiedReturn !== false
      || plan.continuationReads !== 0 || plan.learningAt !== p.windowEnd || plan.nextTaskAt !== p.nextTaskAt
      || !same(q.candidates, keys)
      || plan.horizon !== (p.remainingTasks > 1 ? 2 : 1)
      || !exactKeys(gains, keys) || !exactKeys(q.predictions, keys) || !exactKeys(q.behaviorProbabilities, keys)
      || gains.none !== 0 || q.context.quotedCost !== .4
      || keys.some(k => !finite(gains[k]) || q.predictions[k] !== current)
      || !['value','none','always'].includes(p.informationPolicy) || !checkSuccessorEvidence(event)) return 'invalid-successor-plan';
    const best = bestOf(keys.slice(1), gains);
    const buy = p.remainingTasks > 1 && allowance.remaining > 0 && (p.informationPolicy === 'always'
      || p.informationPolicy === 'value' && gains[best] > 0);
    if (q.chosenModel !== (buy ? best : 'none') || keys.some(k => q.behaviorProbabilities[k] !== Number(k === q.chosenModel)))
      return 'invalid-successor-choice';
  }
  if (event.queryReceipt) {
    const { candidates, behaviorProbabilities: law, chosenModel: chosen, predictions } = event.queryReceipt;
    if (!candidates.includes(chosen) || new Set(candidates).size !== candidates.length
      || !exactKeys(law, candidates) || !exactKeys(predictions, candidates)
      || candidates.some(s => !finite(law[s]) || law[s] < 0 || law[s] > 1
        || !finite(predictions[s]) || predictions[s] < 0 || predictions[s] > 1)
      || !law[chosen] || Math.abs(candidates.reduce((n,s) => n + law[s],0) - 1) > 1e-12
      || ctx.informationPolicy === 'none' && (chosen !== 'none' || law.none !== 1)) return 'unknown-query-probabilities';
  }
  if (!prior) return;
  if (p.actionSampling !== ctx.actionSampling && ctx.actionSampling !== 'observed-best-48.v1') return 'action-law-mismatch';
  if (!p.actionSampling) return;
  // Check the preferred arm as well as its grid. For plain valid-config
  // decisions the frozen tariff gives the prior ranking. Static, adaptive
  // and history-dependent controllers may deliberately override that rank.
  if (p.metric === 'valid-config-change.v1' && ['full','frozen','reset','shuffled'].includes(p.mode)
    && !p.acquisitionRule && !p.evidenceContinuation && !p.finiteEvidence) {
    const values = Object.fromEntries(prior.candidates.map(s => {
      const x = prior.predictions[s];
      return [s, 10 * x - 0.2 - 0.1 - 1 - 0.4 - 0.5 * (1 - x)];
    }));
    // The independent sequence audit has already recomputed both experiment returns.
    const experiment=renewalPlans.includes(locked)?p.horizon?.experiment:undefined;
    if ((experiment?.preferred??bestOf(prior.candidates,values)) !== p.actionDistribution.preferred) return 'prior-preference-mismatch';
  }
  if (ctx.actionLawSource !== undefined && (ctx.actionLawSource !== prior.id || !locked && !p.acquisitionRule)) return 'unbound-action-law-source';
  if (event.queryReceipt?.chosenModel === 'none' || ctx.actionLawSource === prior.id) {
    if (canonical(ctx.actionDistribution) !== canonical(p.actionDistribution)
      || canonical(action.behaviorProbabilities) !== canonical(prior.behaviorProbabilities)) return 'action-law-mismatch';
  } else if (p.adaptiveWindow?.persistence) {
    const [a, b] = action.candidates;
    const preferred = action.predictions[b] > action.predictions[a] + 1e-12 ? b : a;
    if (ctx.actionDistribution.preferred !== preferred) return 'action-preference-mismatch';
  } else if (ctx.actionDistribution.preferred !== bestOf(action.candidates, action.predictions)) return 'action-preference-mismatch';
}

function pairedEvents(exported, options) {
  const phase = options.phase ?? 'eval';
  const byTask = new Map();
  for (const event of exported.events.filter(item => item.receipt?.context?.phase === phase)) {
    if (byTask.has(event.taskId)) return { ok: false, reason: 'duplicate-task-id' };
    byTask.set(event.taskId, event);
  }
  return { ok: true, byTask };
}

function isValidConfigBytes(base64) {
  if (typeof base64 !== 'string') return false;
  try {
    const value = JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
    return value && !Array.isArray(value) && Object.keys(value).sort().join(',') === 'revision,schema,unit,value'
      && value.schema === 'config.v1' && value.unit === 'ms' && Number.isSafeInteger(value.revision)
      && value.revision >= 0 && finite(value.value) && value.value >= 0 && value.value <= 1000;
  } catch { return false; }
}

function changedValid(raw, scope) {
  return typeof raw?.baseline?.[scope] === 'string'
    && typeof raw?.observation?.files?.[scope] === 'string'
    && raw.observation.files[scope] !== raw.baseline[scope]
    && isValidConfigBytes(raw.observation.files[scope]);
}

// The provisional choice uses a separate draw. Holding the action-stage
// draw fixed isolates a response to information from a change of seed.
function sameDrawReference(event) {
  const prior = event.originalReceipt;
  const draw = event.receipt.context.actionRandomization;
  if (prior?.context.actionSampling !== 'epsilon-uniform-48.v1' || !draw) return undefined;
  return prior.candidates.find(s => draw.numerator < prior.context.actionDistribution.thresholds[s]);
}

/** Score the realized value of a query from its original receipt and raw
 * query bytes. This is a descriptive same-world decision contrast. It never
 * upgrades the result into a causal policy effect without a randomized design.
 */
export function scoreFileInformationValue(exported, options = {}) {
  const chain = verifyChain(exported, options);
  if (!chain.ok) return { identifiable: false, reason: chain.reason, samples: 0 };
  const split = validateTimeSplit(exported.events, options);
  if (!split.ok) return { identifiable: false, reason: split.reason, samples: 0 };
  if (options.benefit !== undefined && options.benefit !== 10) return { identifiable: false, reason: 'invalid-benefit', samples: 0 };
  const rows = exported.events.filter(event => event.receipt?.context?.phase === (options.phase ?? 'eval') && event.queryReceipt);
  if (!rows.length) return { identifiable: false, reason: 'no-query-events', samples: 0 };
  if (!Number.isSafeInteger(options.minSamples ?? 1) || (options.minSamples ?? 1) < 1 || rows.length < (options.minSamples ?? 1))
    return { identifiable:false, reason:'insufficient-query-samples', samples:rows.length };
  const scored = [];
  for (const event of rows) {
    const independent = inspectTrajectoryOutcome(event, exported.operations);
    if (!independent.ok) return { identifiable: false, reason: independent.reason, samples: scored.length };
    const error = checkDecisions(event);
    if (error) return { identifiable: false, reason: error, samples: scored.length };
    if (event.receipt.context.metric !== 'valid-config-change.v1') return { identifiable: false, reason: 'unsupported-goal-metric', samples: scored.length };
    const raw = event.evidence?.raw, query = raw?.query, q = event.queryReceipt, prior = event.originalReceipt;
    if (!raw || !query || !prior || q.id !== query.decisionId || query.operationId !== event.evidence.queryOperationId
      || event.evidence.queryAttemptCount !== 1 || event.evidence.queryState !== 'effect-confirmed'
      || query.observation.at < raw.task.windowEnd || query.observation.at > raw.task.deadlineAt
      || query.observation.scope !== q.chosenModel?.replace(/^inspect:/, '')
      || query.observation.operationId !== query.operationId || !Array.isArray(q.candidates)
      || !q.behaviorProbabilities || !finite(prior.predictions[query.observation.scope])) {
      return { identifiable: false, reason: 'unbound-query-evidence', samples: scored.length };
    }
    const scope = query.observation.scope;
    const queryLabel = query.observation.bytes !== raw.baseline[scope] && query.observation.qualifies === true;
    const reference = sameDrawReference(event);
    if (!reference) return { identifiable: false, reason: 'unknown-reference-action', samples: scored.length };
    const priorTarget = reference === event.receipt.chosenModel ? independent.goal :
      Number(raw.observation.at <= raw.task.deadlineAt && changedValid(raw, reference));
    const finalTarget = independent.goal;
    const informationCost = finite(event.evidence.verdict?.costs?.information) ? event.evidence.verdict.costs.information : undefined;
    if (informationCost === undefined) return { identifiable: false, reason: 'unknown-information-cost', samples: scored.length };
    scored.push({ taskId: event.taskId, reference, queryLabel: Number(queryLabel), forecast: prior.predictions[scope], actionDelta: finalTarget - priorTarget,
      netDecisionValue: (finalTarget - priorTarget) * 10.5 - informationCost, informationCost });
  }
  const mean = key => scored.reduce((sum, row) => sum + row[key], 0) / scored.length;
  return { identifiable: true, samples: scored.length, queryLabelRate: mean('queryLabel'), forecastBrier: scored.reduce((sum, row) => sum + (row.forecast - row.queryLabel) ** 2, 0) / scored.length, meanActionDelta: mean('actionDelta'), meanNetDecisionValue: mean('netDecisionValue'), totalInformationCost: scored.reduce((sum, row) => sum + row.informationCost, 0), unit: 'work-credit', decisionValueIdentifiable: true, policyEffectIdentifiable: false, policyEffectReason: 'same-world-contrast-without-randomized-counterfactual', rows: scored };
}

/** Score randomized query assignment as a finite-sample arm contrast. The
 * assignment is taken from the frozen query receipt, while outcomes are
 * reconstructed from raw trajectory bytes. No learner prediction is used as a
 * result label and no missing arm is filled with a fabricated value. */
export function scoreFileInformationRandomizedValue(exported, options = {}) {
  const chain = verifyChain(exported, options);
  if (!chain.ok) return { identifiable: false, reason: chain.reason, samples: 0 };
  const phase = options.phase ?? 'eval', benefit = 10, minimum = options.minPerArm ?? 2;
  if (phase !== 'eval') return { identifiable: false, reason: 'randomized-eval-only', samples: 0 };
  if (options.benefit !== undefined && options.benefit !== benefit) return { identifiable: false, reason: 'invalid-benefit', samples: 0 };
  if (!Number.isSafeInteger(minimum) || minimum < 1) return { identifiable: false, reason: 'invalid-sample-threshold', samples: 0 };
  const split = validateTimeSplit(exported.events, options);
  if (!split.ok) return { identifiable: false, reason: split.reason, samples: 0 };
  const rows = exported.events.filter(event => event.receipt?.context?.phase === phase);
  if (rows.some(event => !event.queryReceipt)) return { identifiable: false, reason: 'incomplete-randomized-cohort', samples: 0 };
  if (!rows.length) return { identifiable: false, reason: 'no-randomized-query-events', samples: 0 };
  const sourceIds = new Set(), protocols = new Set(), scored = [];
  for (const event of rows) {
    const q = event.queryReceipt, raw = event.evidence?.raw;
    const lawError = checkDecisions(event);
    if (lawError) return { identifiable: false, reason: lawError, samples: scored.length };
    // Reconstruct the complete action, inspection, manifest, state, and cost
    // contract before using this row in a causal contrast. A valid export hash
    // only proves that the row was recorded consistently. It does not prove
    // that the reported result came from the bound operation ledger.
    const independent = inspectTrajectoryOutcome(event, exported.operations);
    if (!independent.ok) return { identifiable: false, reason: independent.reason, samples: scored.length };
    const randomization = q.context?.randomization, prior = event.originalReceipt;
    const inspections = event.receipt.candidates.map(s => 'inspect:' + s);
    const candidates = ['none', ...inspections];
    const { predictedGain: gains, quotedCost } = q.context;
    const { resourceBudget, actionSampling, informationLookahead } = event.receipt.context;
    if (!raw || !raw.observation || event.receipt.context.metric !== 'valid-config-change.v1' || event.receipt?.context?.mode !== 'frozen'
      || event.receipt?.context?.informationPolicy !== 'randomized' || !randomization || randomization.method !== 'host-uniform-48.v1'
      || !validSource(randomization.sourceId) || !exactKeys(randomization, ['method','sourceId','numerator'])
      || actionSampling !== 'epsilon-uniform-48.v1' || informationLookahead !== undefined
      || resourceBudget.informationAttempts !== 1
      || randomization.sourceId !== event.receipt.context.informationEntropy?.sourceId
      || randomization.method !== event.receipt.context.informationEntropy?.method
      || randomization.sourceId === event.receipt.context.actionEntropy?.sourceId
      || !Number.isSafeInteger(randomization.numerator) || randomization.numerator < 0 || randomization.numerator >= 2 ** 48
      || canonical(q.candidates) !== canonical(candidates) || !exactKeys(q.behaviorProbabilities, candidates)
      || !exactKeys(q.predictions, candidates) || !exactKeys(gains, candidates)
      || candidates.some(key => !finite(q.predictions[key]) || q.predictions[key] < 0 || q.predictions[key] > 1)
      || gains.none !== 0 || q.predictions.none !== prior.candidates.reduce((n,s) => n + prior.predictions[s] * prior.behaviorProbabilities[s], 0)
      || inspections.some(key => gains[key] !== 10.5 * (q.predictions[key] - q.predictions.none) - quotedCost)) {
      return { identifiable: false, reason: 'unbound-randomized-assignment', samples: scored.length };
    }
    const randomizedQuery = bestOf(inspections, gains);
    if (candidates.some(key => q.behaviorProbabilities[key] !== (key === 'none' || key === randomizedQuery ? .5 : 0))) {
      return { identifiable: false, reason: 'randomized-law-mismatch', samples: scored.length };
    }
    const assigned = randomization.numerator < 2 ** 47 ? 'none' : randomizedQuery;
    if (q.chosenModel !== assigned) return { identifiable: false, reason: 'randomized-draw-mismatch', samples: scored.length };
    protocols.add(canonical([event.policyVersion, q.policyVersion, candidates, resourceBudget, event.receipt.context.actionEntropy]));
    sourceIds.add(randomization.sourceId);
    const treated = q.chosenModel !== 'none';
    const propensity = q.behaviorProbabilities[q.chosenModel];
    const reference = sameDrawReference(event);
    if (!reference) return { identifiable: false, reason: 'unknown-reference-action', samples: scored.length };
    const before = reference === event.receipt.chosenModel ? independent.goal :
      Number(raw.observation.at <= raw.task.deadlineAt && changedValid(raw, reference));
    const after = independent.goal;
    const informationCost = finite(independent.costs?.information) ? independent.costs.information : undefined;
    if (informationCost === undefined || informationCost < 0) return { identifiable: false, reason: 'unknown-information-cost', samples: scored.length };
    const finalGoal = independent.goal;
    const outcome = independent.net;
    scored.push({ taskId: event.taskId, treated, propensity, before, after, finalGoal, actionDelta: after - before, informationCost, netDecisionValue: outcome });
  }
  if (sourceIds.size !== 1) return { identifiable: false, reason: 'randomization-source-mismatch', samples: scored.length };
  if (protocols.size !== 1) return { identifiable: false, reason: 'randomized-protocol-mismatch', samples: scored.length };
  // Shared execution costs cancel. A failure costs 0.5 more, only treated
  // tasks spend 0.4 on inspection, and either arm can use its result budget.
  const queryBudget = 0.4 * (rows[0].receipt.context.resourceBudget.resultQueries ?? 0);
  const treatedRows = scored.filter(row => row.treated), controlRows = scored.filter(row => !row.treated);
  if (treatedRows.length < minimum || controlRows.length < minimum) {
    return { identifiable: false, reason: 'insufficient-randomized-arm-samples', samples: scored.length, treated: treatedRows.length, control: controlRows.length };
  }
  const weightedMean = rows => {
    const weights = rows.map(row => 1 / row.propensity);
    const mass = weights.reduce((sum, value) => sum + value, 0);
    return { mean: rows.reduce((sum, row, index) => sum + weights[index] * row.netDecisionValue, 0) / mass, ess: mass * mass / weights.reduce((sum, value) => sum + value * value, 0), mass };
  };
  const treated = weightedMean(treatedRows), control = weightedMean(controlRows);
  const actionMean = rows => rows.reduce((sum, row) => sum + row.actionDelta, 0) / rows.length;
  const goalMean = rows => rows.reduce((sum, row) => sum + row.finalGoal, 0) / rows.length;
  return {
    identifiable: true,
    design: 'host-randomized-information.v1',
    samples: scored.length,
    treated: treatedRows.length,
    control: controlRows.length,
    randomizationSourceId: [...sourceIds][0],
    support: { minPropensity: Math.min(...scored.map(row => row.propensity)), maxPropensity: Math.max(...scored.map(row => row.propensity)), treatedEss: treated.ess, controlEss: control.ess },
    arms: { treated: { verifiedGoalRate: goalMean(treatedRows), actionDelta: actionMean(treatedRows), netDecisionValue: treated.mean, informationCost: treatedRows.reduce((sum, row) => sum + row.informationCost, 0) / treatedRows.length }, control: { verifiedGoalRate: goalMean(controlRows), actionDelta: actionMean(controlRows), netDecisionValue: control.mean, informationCost: 0 } },
    policyEffect: { identifiable: false, reason: 'randomization-receipt-needs-external-anchor', armDifference: { verifiedGoalRate: goalMean(treatedRows) - goalMean(controlRows), netDecisionValue: treated.mean - control.mean },
      returnBounds: { lower: -benefit - 0.5 - 0.4 - queryBudget, upper: benefit + 0.5 - 0.4 + queryBudget, unit: 'work-credit', estimand: 'query-minus-no-query' } },
    rows: scored,
  };
}

// Match the grants and random draws, not their consequences. In particular,
// spending the last inspection on one path changes its next task's allowance.
function strictPairError(left, right) {
  const budget = event => {
    const { resourceBudget: b, informationAllowance: quota, informationAccess } = event.receipt.context;
    return [event.receipt.budget, b?.unit, b?.modelTokens, b?.actionAttempts, b?.resultQueries ?? 0,
      quota ? ['run', quota.limit] : ['task', b?.informationAttempts], informationAccess];
  };
  const draws = event => [(event.originalReceipt ?? event.receipt).context.actionRandomization,
    event.receipt.context.actionRandomization, event.queryReceipt?.context?.randomization];
  if (left.events.length !== right.events.length) return 'paired-order-mismatch';
  let evaluation = false;
  for (const [i,a] of left.events.entries()) {
    const b = right.events[i], p = a.receipt.context, q = b.receipt.context;
    if (a.taskId !== b.taskId || p.phase !== q.phase || p.phase === 'train' && evaluation
      || i && (p.windowStart <= left.events[i-1].receipt.context.windowStart
        || q.windowStart <= right.events[i-1].receipt.context.windowStart)) return 'paired-order-mismatch';
    evaluation ||= p.phase === 'eval';
    if (!same(p.skill,q.skill) || !same(p.skill,(a.originalReceipt ?? a.receipt).context.skill)
      || !same(q.skill,(b.originalReceipt ?? b.receipt).context.skill)
      || p.skill && (!p.skill.sourceTenant || !Number.isSafeInteger(p.skill.sourceCutoff)
        || p.skill.sourceCutoff > p.windowStart || !/^[0-9a-f]{64}$/.test(p.skill.digest))) return 'paired-source-mismatch';
    if (!same(budget(a),budget(b))) return 'paired-budget-mismatch';
    if (!p.actionRandomization || !q.actionRandomization || !same(draws(a), draws(b))) return 'paired-draw-mismatch';
    if (p.phase !== 'train') continue;
    // Independent replays can have different receipt IDs. Compare the
    // verified training facts themselves, including what was observed.
    const source = event => {
      const { task, baseline, observation, query } = event.evidence.raw;
      return [task, baseline, observation?.at, observation?.files, event.receipt.chosenModel,
        event.queryReceipt?.chosenModel, query?.observation?.bytes, query?.observation?.at];
    };
    const x = inspectTrajectoryOutcome(a, left.operations), y = inspectTrajectoryOutcome(b, right.operations);
    if (!x.ok || !y.ok || checkDecisions(a) || checkDecisions(b) || !same(source(a),source(b))
      || x.goal !== y.goal || x.net !== y.net) return 'paired-source-mismatch';
  }
}

/** Compare two independent policy exports on frozen common tasks. */
export function compareFileTrajectories(candidate, comparator, options = {}) {
  const left = verifyChain(candidate, options), right = verifyChain(comparator, options);
  if (!left.ok || !right.ok) return { identifiable: false, reason: left.ok ? `comparator-${right.reason}` : left.reason };
  if (candidate.tenantId !== comparator.tenantId) return { identifiable: false, reason: 'tenant-mismatch' };
  const minimum = options.minPairs ?? 2;
  if (!Number.isSafeInteger(minimum) || minimum < 1) return { identifiable: false, reason: 'invalid-sample-threshold' };
  for (const run of [candidate, comparator]) {
    const split = validateTimeSplit(run.events, options);
    if (!split.ok) return { identifiable: false, reason: split.reason };
  }
  if (options.strictPairing) {
    const reason = strictPairError(candidate,comparator);
    if (reason) return { identifiable: false, reason };
  }
  const a = pairedEvents(candidate, options), b = pairedEvents(comparator, options);
  if (!a.ok || !b.ok) return { identifiable: false, reason: a.ok ? `comparator-${b.reason}` : a.reason };
  if (a.byTask.size !== b.byTask.size) return { identifiable: false, reason: 'unmatched-task-set' };
  const pairs = [];
  let candidateCost = 0, comparatorCost = 0, candidateNet = 0, comparatorNet = 0;
  for (const [taskId, event] of a.byTask) {
    const other = b.byTask.get(taskId);
    if (!other) return { identifiable: false, reason: 'unmatched-task-set', taskId };
    if (checkDecisions(event) || checkDecisions(other)) return { identifiable: false, reason: 'invalid-paired-decision', taskId };
    if (event.receipt.context.metric !== other.receipt.context.metric
      || canonical(event.receipt.candidates) !== canonical(other.receipt.candidates)
      || canonical(event.evidence.raw.observation?.files) !== canonical(other.evidence.raw.observation?.files))
      return { identifiable: false, reason: 'paired-world-mismatch', taskId };
    if (event.evidence?.baselineDigest !== other.evidence?.baselineDigest
      || JSON.stringify(event.evidence?.raw?.task) !== JSON.stringify(other.evidence?.raw?.task)
      || JSON.stringify(event.evidence?.raw?.baseline) !== JSON.stringify(other.evidence?.raw?.baseline)) return { identifiable: false, reason: 'paired-context-mismatch', taskId };
    const candidateEvidence = inspectTrajectoryOutcome(event, candidate.operations);
    const comparatorEvidence = inspectTrajectoryOutcome(other, comparator.operations);
    if (!candidateEvidence.ok || !comparatorEvidence.ok) return { identifiable: false, reason: 'unbound-paired-outcome', taskId };
    if (options.artifactVersions && !options.artifactVersions.includes(event.receipt.context.metric)) return { identifiable: false, reason: 'unsupported-goal-metric', taskId };
    candidateCost += candidateEvidence.costs.total;
    comparatorCost += comparatorEvidence.costs.total;
    candidateNet += candidateEvidence.net;
    comparatorNet += comparatorEvidence.net;
    pairs.push({ taskId, candidate: candidateEvidence.goal, comparator: comparatorEvidence.goal });
  }
  if (pairs.length < minimum) return { identifiable: false, reason: 'insufficient-paired-samples', pairs: pairs.length };
  const candidateMean = pairs.reduce((sum, pair) => sum + pair.candidate, 0) / pairs.length;
  const comparatorMean = pairs.reduce((sum, pair) => sum + pair.comparator, 0) / pairs.length;
  return { identifiable: true, pairs: pairs.length,
    candidate: { verifiedChangeRate: candidateMean, totalCost: candidateCost, realizedNet: candidateNet },
    comparator: { verifiedChangeRate: comparatorMean, totalCost: comparatorCost, realizedNet: comparatorNet },
    delta: { verifiedChangeRate: candidateMean - comparatorMean, realizedNet: candidateNet - comparatorNet },
    returnBounds: { lower: -1, upper: 1, unit: 'verified-change-indicator-difference' }, costUnit: 'work-credit',
    causalEffect: { identifiable: false, reason: 'randomized-pairing-contract-not-provided' }, pairsByTask: pairs };
}

// Keep complete registered opportunities including skips and failed goals.
// The assignment is joint over acquisition and label timing.
function releasePairs(scored, mechanisms) {
  const reject = reason => ({ identifiable: false, reason, promotionAuthorized: false });
  if (scored.at(-1).event.originalReceipt.context.remainingTasks !== 1) return reject('incomplete-registered-horizon');
  const pairs = [];
  const policyVersion = scored[0].event.policyVersion;
  const version = scored[0].event.originalReceipt.context.signalTrial;
  if (!isReleaseRule(version)) return reject('unknown-release-version');
  for (const [index, { event, net }] of scored.entries()) {
    const p = event.originalReceipt.context, plan = event.queryReceipt.context.windowPlan;
    if (event.policyVersion !== policyVersion || p.policyDefinitionHash !== undefined || p.informationPolicy !== 'value'
      || p.signalTrial !== version) return reject('release-policy-changed-or-paused');
    if (p.remainingTasks !== scored.length - index || event.attemptIds.length !== 1
      || event.evidence.resultQueryDigests.length !== 0) return reject('invalid-release-cohort');
    if (!plan.release) continue;
    const next = scored[index + 1];
    if (!next || index % 2 || next.event.queryReceipt.context.randomization !== undefined)
      return reject('overlapping-or-incomplete-release-pair');
    const { arm, propensity } = plan.release;
    const forecast = p.adaptiveWindow.releaseForecast;
    pairs.push({ taskId: event.taskId, successorId: next.event.taskId, arm, propensity,
      ...(version === pricedReleaseRule ? { paidNet: forecast?.paidNet, learningNet: forecast?.learningNet } : {}),
      firstNet: net, successorNet: next.net, reason: p.adaptiveWindow.guard.reason ?? 'positive-model-floor',
      source: plan.probe, firstDelayMs: p.dispatchDelayMs,
      successorDelayMs: next.event.receipt.context.dispatchDelayMs,
      firstQuery: event.queryReceipt.chosenModel, successorQuery: next.event.queryReceipt.chosenModel,
      firstGoal: scored[index].target, successorGoal: next.target,
      firstQueryCost: scored[index].costs.information, successorQueryCost: next.costs.information });
  }
  if (!mechanisms || mechanisms.length !== pairs.length || mechanisms.some((m,i) =>
    m.taskId !== pairs[i].taskId || m.successorId !== pairs[i].successorId || m.arm !== pairs[i].arm))
    return reject('missing-release-reconstruction');
  const usable = mechanisms.filter(m => m.evaluable);
  const calibration = version === pricedReleaseRule ? scoreFrozenRelease(scored) : undefined;
  if (version === pricedReleaseRule && (!calibration || calibration.randomized.count !== pairs.length))
    return reject('unbound-release-successor-forecast');
  return { ...reject(pairs.length ? 'requires-independent-release-archive' : 'no-eligible-pairs'),
    ...(calibration ? { calibration } : {}),
    mechanism: { estimand: 'paid-pair-successor-rule-sensitivity', evaluable: usable.length,
      queryChanges: usable.filter(m => m.queryChanged).length,
      possibleActionChanges: usable.filter(m => m.actionCanChange).length,
      unchangedRules: usable.filter(m => !m.actionCanChange && !m.queryChanged).length, rows: mechanisms },
    version, policyVersion, eligiblePairs: pairs.length, unpairedTasks: scored.length % 2,
    nonrandomizedPairs: Math.floor(scored.length / 2) - pairs.length, unit: 'work-credit', pairs };
}

// Reading changes neither the final bytes nor the seed here. The alternate
// manifest is unobserved, so report an interval for redirections.
function summarizeScheduledReads(scored, mechanisms) {
  const groups = new Map();
  const failures = [];
  const revisits = [];
  let low = 0, high = 0, audits = 0, redirected = 0, reads = 0, auditCost = 0;
  for (const { event, target, costs } of scored) {
    const raw = event.evidence.raw, read = raw.query?.observation;
    if (!read) continue;
    const guard = event.originalReceipt.context.adaptiveWindow.guard;
    const audit = guard.reason === 'scheduled-audit';
    const blind = sameDrawReference(event), chosen = event.receipt.chosenModel;
    const timely = raw.observation.at <= raw.task.deadlineAt;
    const changed = scope => raw.observation.files[scope] !== raw.baseline[scope];
    const row = guard.options[guard.probe];
    const key = JSON.stringify([read.scope, row.estimate.bucketMs]);
    const group = groups.get(key) ?? { source: read.scope, delayUpperMs: row.estimate.bucketMs,
      acquisitions: 0, agreed: 0, disagreed: 0, unverified: 0, audits: 0, redirected: 0, cost: 0 };
    groups.set(key, group);
    group.acquisitions++;
    group.cost += costs.information;
    reads++;
    if (audit) { audits++; group.audits++; auditCost += costs.information; }
    if (audit && guard.auditTrigger === 'stale-alternative')
      revisits.push({ taskId: event.taskId, source: read.scope, cost: costs.information });
    if (!timely) group.unverified++;
    else if (changed(read.scope) === read.qualifies) group.agreed++;
    else group.disagreed++;
    if (blind !== chosen) { redirected++; group.redirected++; }
    const maxBlindGoal = blind === chosen ? target : Number(timely && changed(blind));
    const minBlindGoal = blind === chosen ? target : 0;
    const minDelta = 10.5 * (target - maxBlindGoal) - costs.information;
    const maxDelta = 10.5 * (target - minBlindGoal) - costs.information;
    low += minDelta;
    high += maxDelta;
    if (!audit && (!target || maxDelta < 0)) failures.push({ taskId: event.taskId, chosen, blind,
      target, source: read.scope, timely, predictedLower: row.net.low, minDelta, maxDelta });
  }
  return { reads, audits, auditCost, revisits, redirected, bySourceAndDelay: [...groups.values()], failures,
    immediateContrast: { low, high, unit: 'work-credit', aggregation: 'sum',
      assumption: 'same final files, deadline, action draw and non-query charges' },
    downstreamEffect: scored[0].event.receipt.context.signalTrial === releaseRule
      ? releasePairs(scored, mechanisms) : { identifiable: false, reason: 'deterministic-acquisition-no-alternative-query-support' } };
}

/** Independent score. It accepts only the exported JSON and never calls the domain or learner. */
export function scoreFileTrajectory(exported, options = {}) {
  const chain = verifyChain(exported, options);
  if (!chain.ok) return { identifiable: false, reason: chain.reason, samples: 0 };
  const split = validateTimeSplit(exported.events, options);
  if (!split.ok) return { identifiable: false, reason: split.reason, samples: 0 };
  const evaluation = exported.events.filter(event => event.receipt?.context?.phase === (options.phase ?? 'eval'));
  const scored = [];
  const categories = Object.fromEntries(['not-executed', 'tool-completed', 'goal-verified', 'manual-confirmed', 'infrastructure-failure', 'capability-failure', 'result-missing', 'outcome-unknown'].map(kind => [kind, evaluation.filter(event => event.outcome === kind).length]));
  const refuse = reason => ({ identifiable: false, reason, samples: scored.length, categories, policyEffect: { identifiable: false, reason } });
  const targetAction = options.targetAction;
  const remaining = evaluation.at(-1)?.receipt.context.remainingTasks;
  if (targetAction !== undefined && remaining !== undefined && remaining !== 1)
    return refuse('incomplete-registered-horizon');
  if (!Number.isSafeInteger(options.minSamples ?? 2) || (options.minSamples ?? 2) < 1
    || !finite(options.minEss ?? 2) || (options.minEss ?? 2) < 1) return refuse('invalid-sample-threshold');
  if (new Set(evaluation.map(event => event.receipt.context.metric)).size > 1) return refuse('mixed-goal-metrics');
  for (const event of evaluation) {
    const evidence = inspectTrajectoryOutcome(event, exported.operations);
    if (!evidence.ok) return refuse(evidence.reason);
    if (options.artifactVersions && !options.artifactVersions.includes(event.receipt.context.metric)) return refuse('unsupported-goal-metric');
    const reason = checkDecisions(event);
    if (reason) return refuse(reason);
    const d = event.receipt;
    if (targetAction !== undefined && precommitted.includes(d.context.informationLookahead)) return refuse('precommitted-action');
    if (targetAction !== undefined && (!d.candidates.includes(targetAction) || !(d.behaviorProbabilities[targetAction] > 0))) return refuse('support-violation');
    scored.push({ event, target: evidence.goal, net: evidence.net, costs: evidence.costs });
  }
  if (targetAction !== undefined && scored.some(row => !row.event.receipt.context.actionSampling)) return refuse('unverified-sampling-law');
  const byPolicyVersion = Object.fromEntries([...new Set(evaluation.map(event => event.policyVersion))].sort().map(version => {
    const rows = scored.filter(row => row.event.policyVersion === version);
    const costs = Object.fromEntries(COST_KEYS.map(key => [key, rows.reduce((sum, row) => sum + row.costs[key], 0)]));
    return [version, { samples: rows.length, categories: Object.fromEntries([...new Set(rows.map(row => row.event.outcome))].sort().map(kind => [kind, rows.filter(row => row.event.outcome === kind).length])), costs }];
  }));
  if (scored.length < (options.minSamples ?? 2)) return refuse('insufficient-effective-sample-size');
  const weights = scored.map(({ event: { receipt: d } }) => targetAction === undefined ? 1 :
    d.chosenModel === targetAction ? 1 / d.behaviorProbabilities[d.chosenModel] : 0);
  if (weights.some(weight => !finite(weight))) return refuse('support-violation');
  const mass = weights.reduce((sum, weight) => sum + weight, 0);
  const ess = mass === 0 ? 0 : mass * mass / weights.reduce((sum, weight) => sum + weight * weight, 0);
  const propensities = scored.map(({ event }) => event.receipt.behaviorProbabilities[targetAction ?? event.receipt.chosenModel]);
  const minPropensity = Math.min(...propensities);
  const support = { covered: true, minPropensity, maxImportanceWeight: Math.max(...weights),
    maxPossibleImportanceWeight: targetAction === undefined ? 1 : 1 / minPropensity,
    maxNormalizedWeight: mass > 0 ? Math.max(...weights) / mass : null, effectiveSampleSize: ess };
  if (!finite(ess) || ess < (targetAction === undefined ? options.minEss ?? 2 : Math.max(30, options.minEss ?? 2)))
    return { ...refuse('insufficient-effective-sample-size'), ess, support };
  if (targetAction !== undefined && (support.maxPossibleImportanceWeight > 1e6 || support.maxNormalizedWeight > .2))
    return { ...refuse('excessive-importance-weight'), ess, support };
  const netBounds = { min: -Math.max(...scored.map(({event}) => event.receipt.context.resourceBudget.total
    + (event.receipt.context.dispatchPolicy === undefined ? 0 : 2))), max: 10, unit: 'work-credit' };
  if (!finite(netBounds.min) || scored.some(r => !finite(r.net) || r.net < netBounds.min - 1e-12 || r.net > netBounds.max))
    return refuse('invalid-net-return-bounds');
  // A one-step, self-normalized estimate on the logged histories. Changing
  // earlier decisions could change the histories themselves.
  const weightedMean = key => scored.reduce((sum, row, i) => sum + weights[i] * row[key], 0) / mass;
  const brier = scored.reduce((sum, row) => {
    const prediction = row.event.receipt.predictions[row.event.receipt.chosenModel];
    return sum + (prediction - row.target) ** 2;
  }, 0) / scored.length;
  const priorBrier = scored.reduce((sum, { event, target }) => {
    const prior = event.originalReceipt ?? event.receipt;
    return sum + (prior.predictions[event.receipt.chosenModel] - target) ** 2;
  }, 0) / scored.length;
  const verifiedGoalCount = scored.filter(row => row.target === 1).length;
  const costs = Object.fromEntries(COST_KEYS.map(key => [key, scored.reduce((sum, row) => sum + row.costs[key], 0)]));
  return { identifiable: true, samples: scored.length, ess,
    realizedNet: scored.reduce((sum,row) => sum + row.net, 0),
    support, netBounds,
    ...(scored.every(r => r.event.originalReceipt?.context.adaptiveWindow?.guard?.version === ageRule)
      ? { scheduledReads: summarizeScheduledReads(scored, chain.releaseMechanisms) }
      : scored.every(r => isReleaseRule(r.event.originalReceipt?.context.signalTrial))
        ? { modelRelease: releasePairs(scored, chain.releaseMechanisms) } : {}),
    returnBounds: { min: 0, max: 1, unit: 'verified-change-indicator' }, costUnit: 'work-credit',
    policyEffect: { identifiable: false, reason: 'missing-counterfactual-comparator' },
    ...(targetAction === undefined ? {} : { targetAction, estimand: 'one-step-on-logged-histories' }),
    weightedVerifiedChangeRate: weightedMean('target'), weightedMeanNet: weightedMean('net'),
    brier, priorBrier, verifiedGoalCount, categories, byPolicyVersion, costs, ...(split.trainingSamples === undefined ? {} : { timeSplit: { ...split, trainUntil: options.timeSplit.trainUntil, evalFrom: options.timeSplit.evalFrom } }) };
}

function runRegression() {
  const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
  const options = { minSamples: 1, minEss: 1 };
  const fixture = (...choices) => {
    const events = [], operations = { version: 1, records: [] };
    let head = '0'.repeat(64);
    for (const [index, scope] of choices.entries()) {
      const sequence = index + 1, taskId = `t${sequence}`, decisionId = `d${sequence}`;
      const task = { phase: 'eval', windowStart: index * 2000 + 1, windowEnd: index * 2000 + 1001, deadlineAt: index * 2000 + 2001 };
      const identity = { tenantId: 'tenant', instanceId: taskId, occurrence: 'verify-window-v1' };
      const operationId = 'op1.' + hash(JSON.stringify(['tenant', taskId, identity.occurrence]));
      const attemptId = 'attempt.' + sequence;
      const baseline = { a: 'YQ==', b: 'Yg==' }, files = { a: 'Yw==', b: baseline.b };
      const manifest = { version: 'file-change.v1', taskId, decisionId, operationId, scope, digest: hash(Buffer.from(files[scope], 'base64')) };
      const observation = { at: task.windowEnd, files, artifact: JSON.stringify(manifest) };
      const context = {
        ...task, metric: manifest.version, predictionTarget: 'changed-file-with-valid-manifest-by-deadline',
        baselineDigests: { a: hash('a'), b: hash('b') },
        resourceBudget: { unit: 'work-credit', total: 2.2, modelTokens: 0, actionAttempts: 1 },
      };
      const receipt = {
        id: decisionId, nodeId: taskId, taskType: 'verified-file-change', chosenModel: scope,
        candidates: ['a', 'b'], behaviorProbabilities: { a: 0.5, b: 0.5 },
        budget: { tokens: 0, cost: null, wallClockMs: 2000 }, policyVersion: 'p1',
        predictions: { a: 0.8, b: 0.2 }, context, at: task.windowStart,
      };
      const goal = scope === 'a';
      const costs = { reasoning: 0.2, waiting: 0.1, action: 1, verification: 0.4, failure: goal ? 0 : 0.5, total: goal ? 1.7 : 2.2 };
      const evidence = {
        baselineDigest: digest(baseline), observationDigest: digest(observation), artifactDigest: digest(observation.artifact),
        resultQueryDigests: [], deadlineAt: task.deadlineAt, raw: { task, baseline, observation },
        verdict: { goalAchieved: goal, changed: { a: true, b: false }, costs },
      };
      const body = {
        version: 'file-trajectory-event.v1', sequence, eventId: 'file-event.' + digest(['tenant', taskId, operationId]).slice(0, 32),
        tenantId: 'tenant', taskId, stage: 'settlement', decisionId, policyVersion: receipt.policyVersion, operationId,
        attemptIds: [attemptId], receipt, evidence, outcome: goal ? 'goal-verified' : 'tool-completed', previousHash: head,
      };
      head = digest(body);
      events.push({ ...body, hash: head });
      operations.records.push({
        id: operationId, identity, binding: digest(['file_change_manifest', { taskId, decisionId, scope }]),
        state: 'tool-completed', cancelRequested: false,
        attempts: [{ id: attemptId, state: 'tool-completed', evidence: 'handler-returned-success', startedAt: task.windowEnd, updatedAt: task.windowEnd }],
      });
    }
    return { version: 'file-trajectory-export.v1', cursorSource: 'record-ordinal', tenantId: 'tenant', events, operations, head };
  };
  const altered = callback => {
    const run = fixture('a');
    const { hash: _old, ...event } = run.events[0];
    callback(event);
    run.head = digest(event);
    run.events[0] = { ...event, hash: run.head };
    return run;
  };
  assert.equal(scoreFileTrajectory(altered(e => { e.receipt.behaviorProbabilities = null; })).reason, 'unknown-behavior-probabilities');
  const clean = fixture('a');
  const overlap = fixture('a', 'b');
  overlap.events[0].receipt.behaviorProbabilities = { a: 1, b: 0 };
  const { hash: _, ...first } = overlap.events[0];
  overlap.events[1].previousHash = overlap.events[0].hash = digest(first);
  const { hash: old, ...last } = overlap.events[1];
  overlap.head = overlap.events[1].hash = digest(last);
  assert.equal(scoreFileTrajectory(overlap, { ...options, targetAction: 'b' }).reason, 'support-violation');
  const lateGap = fixture('b', 'b', 'a');
  lateGap.events[2].receipt.behaviorProbabilities = { a: 1, b: 0 };
  const { hash: lastHash, ...late } = lateGap.events[2];
  lateGap.head = lateGap.events[2].hash = digest(late);
  assert.equal(scoreFileTrajectory(lateGap, { targetAction: 'b' }).reason, 'support-violation');
  assert.equal(scoreFileTrajectory({ ...clean, operations: undefined }, options).identifiable, false);
  assert.equal(scoreFileTrajectory(altered(e => { e.receipt.predictions.a = -0.1; }), options).identifiable, false);
  assert.equal(compareFileTrajectories(clean, clean, { minPairs: 1, randomizedPairing: true }).causalEffect.identifiable, false);
  assert.equal(scoreFileTrajectory(clean, options).verifiedGoalCount, 1);
  assert.equal(scoreFileTrajectory(clean, options).byPolicyVersion.p1.samples, 1);
  assert.equal(scoreFileTrajectory(clean, { ...options, timeSplit: { trainUntil: 0, evalFrom: 2 } }).reason, 'time-split-violation');
  const missingPrediction = altered(e => delete e.receipt.predictions.a);
  assert.equal(scoreFileTrajectory(missingPrediction, options).reason, 'unknown-action-prediction');
  const missingCost = altered(e => delete e.evidence.verdict.costs.total);
  assert.equal(scoreFileTrajectory(missingCost, options).reason, 'unknown-costs');
  const tampered = fixture('a');
  tampered.events[0].receipt.predictions.a = 0.1;
  assert.equal(scoreFileTrajectory(tampered, options).reason, 'event-hash-mismatch');
  const forgedVerdict = altered(e => Object.assign(e.evidence.verdict, { goalAchieved: false, changed: { a: false } }));
  assert.equal(scoreFileTrajectory(forgedVerdict, options).verifiedGoalCount, 1);
  const comparator = fixture('b');
  const failure = inspectTrajectoryOutcome(comparator.events[0], comparator.operations);
  assert.equal(failure.goal, 0);
  assert.equal(failure.net, -2.2);
  for (const modify of [
    e => { e.evidence.raw.observation.artifact = null; },
    e => { e.attemptIds = []; },
    e => { e.outcome = 'outcome-unknown'; },
    e => { e.evidence.verdict.costs.total = 0; },
    e => { e.evidence.raw.observation.artifact = '{}'; },
    e => { e.evidence.raw.observation.files.a = 'ZA=='; },
    e => { e.evidence.raw.baseline.a = 'ZA=='; },
    e => { e.evidence.raw.task.windowEnd += 1; },
    e => { e.tenantId = 'other'; },
  ]) {
    const run = altered(modify);
    assert.equal(inspectTrajectoryOutcome(run.events[0], run.operations).ok, false);
    assert.equal(scoreFileTrajectory(run, options).identifiable, false);
  }
  const paired = compareFileTrajectories(clean, comparator, { minPairs: 1 });
  assert.equal(paired.identifiable, true);
  assert.equal(paired.delta.verifiedChangeRate, 1);
  assert.equal(paired.causalEffect.identifiable, false);
  console.log('Independent file trajectory scorer regression passed');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  if (process.argv[2]) console.log(JSON.stringify(scoreFileTrajectory(JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))), null, 2));
  else runRegression();
}

