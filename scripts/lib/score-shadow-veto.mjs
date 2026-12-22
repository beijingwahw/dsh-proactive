// The auditor never imports the live TypeScript advisor. Only the host
// receives the projection returned after complete prefix verification.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { createFirstVetoReplay } from './learn-first-veto.mjs';

export const shadowRule = 'first-veto-shadow.v1';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isDigest = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);

// A local archive establishes timing and the input binding only. The
// registry is needed to validate learned values, the cursor and the split.
export function checkShadowLock(shadow, pair, pricedOpen) {
  if (!shadow || shadow.version !== shadowRule || !isDigest(shadow.registryDigest)
    || !isDigest(shadow.prefixHead) || !Number.isSafeInteger(shadow.totalRuns)
    || shadow.totalRuns < 1 || shadow.totalRuns > 10_000 || !Number.isSafeInteger(shadow.index)
    || shadow.index < 0 || shadow.index >= shadow.totalRuns || shadow.state?.cursor !== shadow.index
    || shadow.priorId !== (pair?.priorId ?? null) || !equal(shadow.input, pair?.policyInput ?? null)
    || (pair && shadow.index >= Math.floor(shadow.totalRuns / 2)
      ? !shadow.plans || typeof shadow.plans !== 'object' : shadow.plans !== null))
    throw Error('invalid shadow declaration');
  const { start, end } = shadow.restore;
  for (const field of ['wall', 'user', 'system']) {
    const last = field === 'wall' ? pricedOpen.wall : pricedOpen.hostCpu[field];
    const valid = x => (field === 'wall' ? Number.isFinite(x) : Number.isSafeInteger(x)) && x >= 0;
    if (!valid(start[field]) || !valid(end[field]) || start[field] > end[field] || end[field] > last)
      throw Error('invalid shadow restoration timing');
  }
  const stamp = ({ wall, user, system }) => ({ wall, user, system });
  if (!equal(shadow.restore, { start: stamp(start), end: stamp(end) })) throw Error('invalid restoration stamp');
}

export function createShadowAudit(registryDigest, totalRuns) {
  let prefixHead = registryDigest;
  let cpuMs = 0, wallMs = 0;
  const replay = createFirstVetoReplay(totalRuns, true, () => {}, (run, plans, state, evidenceCount) => {
    const index = state.cursor, { shadow, pair } = run;
    const expected = { version: shadowRule, registryDigest, totalRuns, index, prefixHead,
      state: { ...state, evidenceCount }, restore: shadow.restore,
      priorId: pair?.priorId ?? null, input: pair?.policyInput ?? null, plans };
    if (!equal(shadow, expected)) throw Error('unmatched shadow state or prefix');
    const { start, end } = shadow.restore;
    cpuMs += (end.user - start.user + end.system - start.system) / 1000;
    wallMs += end.wall - start.wall;
  });
  let index = 0;
  function accept(run, routeBinding) {
    replay.accept(run);
    const { pair, panelDigest, runId, selectorHead, head } = run;
    const row = pair === null ? null : { input: pair.policyInput, arm: pair.arm,
      reward: pair.firstNet + pair.successorNet + pair.tailNet, priorId: pair.priorId, decisionId: pair.decisionId };
    const anchor = [prefixHead, index, panelDigest, runId, selectorHead, head, row];
    if (routeBinding !== undefined) anchor.push(routeBinding);
    prefixHead = digest(anchor);
    index++;
    return row;
  }
  const status = () => ({ registryDigest, totalRuns, index, prefixHead,
    restoration: { cpuMs, wallMs, outsideTaskBudget: true } });
  return { accept, status, snapshot: replay.snapshot, checkpoint: replay.checkpoint };
}

// Calendar novelty is relative to this registry. A first appearance is
// still an already examined historical file series. Do not attach effect
// estimates to post-hoc slices or credit the advisor for the actor's return.
export function describeShadowDecisions(learning, verified, contract) {
  const { trainingRuns, schedule, decisions } = learning;
  const train = new Set(schedule.slice(0, trainingRuns).map(row => row.panel));
  const seen = new Set(train);
  const byIndex = new Map(decisions.map(row => [row.index, row]));
  const group = () => ({ runs: 0, noVeto: 0, proposals: 0, covered: 0, recommendedPurchase: 0,
    referencePurchases: 0, referenceArm: { immediate: 0, delayed: 0, skip: 0 },
    differentFromReset: 0, differentFromFrozen: 0, differentFromShuffled: 0,
    squaredError: { full: 0, frozen: 0, reset: 0, shuffled: 0 } });
  const exposure = { seenInTraining: group(), firstInRegistry: group(), repeatedInEvaluationOnly: group() };
  for (let i = trainingRuns; i < schedule.length; i++) {
    const { panel } = schedule[i], record = byIndex.get(i);
    const category = train.has(panel) ? 'seenInTraining' : seen.has(panel) ? 'repeatedInEvaluationOnly' : 'firstInRegistry';
    schedule[i].exposure = category;
    seen.add(panel);
    const counts = exposure[category];
    counts.runs++;
    if (!record) {
      counts.noVeto++;
      continue;
    }
    const { plans, arm, reward } = record;
    counts.proposals++;
    counts.covered += Number(plans.full.covered);
    counts.recommendedPurchase += Number(plans.full.pay);
    counts.referencePurchases += Number(arm !== 'skip');
    counts.referenceArm[arm]++;
    counts.differentFromReset += Number(plans.full.pay !== plans.reset.pay);
    counts.differentFromFrozen += Number(plans.full.pay !== plans.frozen.pay);
    counts.differentFromShuffled += Number(plans.full.pay !== plans.shuffled.pay);
    for (const key of Object.keys(counts.squaredError))
      counts.squaredError[key] += (plans[key].scores[arm] - reward) ** 2;
  }
  for (const counts of Object.values(exposure)) {
    counts.loggedArmReturnRmse = Object.fromEntries(Object.entries(counts.squaredError)
      .map(([key, sum]) => [key, counts.proposals ? Math.sqrt(sum / counts.proposals) : null]));
    delete counts.squaredError;
  }
  return { prefixHead: verified.prefixHead, cursor: verified.index, stateReplayed: true,
    restoration: verified.restoration, proposals: learning.evaluation, exposure, exposureDescriptiveOnly: true,
    decisionProcess: {
      selector: 'first nonpositive v2 offer before any other branch opens',
      inputs: ['source', 'preferred', 'remaining', 'slots', 'forecasts'],
      adaptation: 'paired verified residuals from earlier runs with the same remaining horizon within phase',
      action: 'recommend skip or purchase with conditional immediate:delayed ratio 2:1',
      executedBy: learning.randomizedBehavior, behaviorLaw: { immediate: .5, delayed: .25, skip: .25 },
      advisorControlsExecution: false, outcome: 'verified byte-change manifests and actual reads through calendar end',
      returnPerDate: '10.5 * verifiedGoal - 2.25 - 0.4 * earlyRead', unit: learning.unit,
      aggregation: 'mean suffix return per evaluation first veto, conditional on v1 continuation',
      calendarSource: 'previously examined release weeks', taskBudget: contract.taskBudget,
      modelTokens: contract.modelTokens, earlyReadLimit: contract.informationBudget,
      actionAttemptsPerTask: contract.actionAttempts, permissionScope: contract.permissionScope,
      proposalMeter: 'inside priced plan', behaviorMeter: 'v1 suffix only',
      support: 'logged v1 assignments with known propensity, ESS and concentration per demanded arm',
      uncertainty: 'conditional intervals require independent original draws and complete histories',
    },
    totalBudgetEqualityEstablished: false, independentTimingVerified: false,
    unseenTransferEstablished: false, deploymentAuthorized: false };
}
