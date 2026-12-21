// Deliberately independent of the runtime's validity estimator, action-model
// helper and greedy optimizer. Input is the prefix of host measurements.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';

export const ageRule = 'age-guarded-query.v1';
export const releaseRule = 'paired-signal-release.v1';
export const pricedReleaseRule = 'paired-signal-release.v2';
export const isReleaseRule = version => version === releaseRule || version === pricedReleaseRule;
const digest = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const bucket = ms => [50, 250, 1000].find(edge => ms <= edge);
export const sameScheduledBucket = (a, b) => bucket(a) === bucket(b);
const alpha = .025 / 3;

// Before the first positive floor, all measurements must be audits. They
// leave one slot and one date in reserve. Even unanimous agreement cannot
// exclude a fair independent bit until 2^-n < alpha/(n+1). With that bit
// feasible, no response beats the blind maximizer before the read charge.
export function coldStartReachability(limit, evaluation) {
  if (![limit, evaluation].every(n => Number.isSafeInteger(n) && n >= 0))
    throw Error('invalid cold-start horizon');
  let minimum = 4;
  while (2 ** -minimum >= alpha / (minimum + 1)) minimum++;
  const maxPriorAudits = Math.max(0, Math.min(limit, evaluation) - 1);
  return { minimumUnanimousInOneBucket: minimum, maxPriorAudits,
    positiveFloorRuledOut: maxPriorAudits < minimum,
    scope: 'cold-start per archive, necessary condition only' };
}

// The physical read law marginalizes both release dates. Reconstruct the
// joint intervention from its original draw, never from observed bytes.
export function validReleaseAssignment(event, index, recommended) {
  const { originalReceipt: prior, queryReceipt: query } = event;
  const c = prior.context, plan = query.context.windowPlan;
  if (!isReleaseRule(c.signalTrial)) return false;
  const host = c.informationEntropy, draw = query.context.randomization;
  if (host !== undefined && (!host || host.method !== 'host-uniform-48.v1'
    || typeof host.sourceId !== 'string' || !/^[a-zA-Z0-9._/-]{1,128}$/.test(host.sourceId)
    || Object.keys(host).length !== 2 || host.sourceId === c.actionEntropy?.sourceId)) return false;
  const eligible = recommended !== 'none' && index % 2 === 0 && c.remainingTasks > 1;
  if (plan.recommended !== recommended || plan.trialIndex !== index || plan.directed !== undefined
    || !query.candidates.includes(recommended)) return false;
  const law = Object.fromEntries(query.candidates.map(k => [k, eligible
    ? k === 'none' ? .25 : k === recommended ? .75 : 0
    : Number(k === recommended)]));
  if (!equal(query.behaviorProbabilities, law)) return false;
  if (!eligible) return draw === undefined && plan.release === undefined && query.chosenModel === recommended;
  const n = draw?.numerator;
  if (!Number.isSafeInteger(n) || n < 0 || n >= 2 ** 48
    || !equal(draw, { ...(host ?? { method: 'crypto-uniform-48' }), numerator: n })) return false;
  const arm = ['skip','delayed','immediate','immediate'][Math.floor(n / 2 ** 46)];
  return equal(plan.release, { version: c.signalTrial, arm,
    law: { skip: .25, delayed: .25, immediate: .5 }, propensity: arm === 'immediate' ? .5 : .25,
    successorIndex: index + 1 }) && query.chosenModel === (arm === 'skip' ? 'none' : recommended);
}

function estimateFor(context, source, samples, ageMs, asOf) {
  const bucketMs = bucket(ageMs);
  let valid = 0, expired = 0, pending = 0;
  for (const [, , , at, , truth, bit, end, lag] of samples) {
    if (bucket(lag) !== bucketMs || end + lag >= asOf) continue;
    if (truth === null || at >= asOf) pending++;
    else if (truth === bit) valid++;
    else expired++;
  }
  const n = valid + expired;
  const counts = { context, source, ageMs, asOf, bucketMs, bucketAlpha: alpha, valid, expired, pending, observations: n };
  if (pending || n < 4) return { ...counts, identified: false, lower: null, upper: null, survival: null,
    reason: pending ? 'unresolved-validity-check' : 'insufficient-validity-evidence' };
  // Integral of the likelihood is 1 / ((n+1) * choose(n,valid)).
  let threshold = alpha / (n + 1);
  for (let j = 1; j <= Math.min(valid, expired); j++) threshold *= j / (n + 1 - j);
  function boundary(outside) {
    let inside = valid / n;
    for (let k = 0; k < 64; k++) {
      const p = (inside + outside) / 2;
      if (p ** valid * (1 - p) ** expired >= threshold) inside = p;
      else outside = p;
    }
    return outside;
  }
  return { ...counts, identified: true, lower: valid ? boundary(0) : 0, upper: expired ? boundary(1) : 1,
    survival: (valid + 1) / (n + 2) };
}

// A vertex is either a box corner, or has one free coordinate on a
// boundary of the allowed total agreement mass. Enumerate both types.
function vertexBounds(cells, interval, pay, cost) {
  let low = Infinity, high = -Infinity;
  function visit(x) {
    const mass = x.reduce((a, b) => a + b, 0);
    if (mass < interval.lower - 1e-14 || mass > interval.upper + 1e-14) return;
    let v = -cost;
    for (let y = 0; y < 4; y++) v += x[y] * pay(y, true) + (cells[y] - x[y]) * pay(y, false);
    low = Math.min(low, v);
    high = Math.max(high, v);
  }
  for (let mask = 0; mask < 16; mask++) {
    const x = cells.map((p, j) => mask & 1 << j ? p : 0);
    visit(x);
    for (let j = 0; j < 4; j++) {
      if (mask & 1 << j) continue;
      for (const limit of [interval.lower, interval.upper]) {
        const rest = limit - x.reduce((a, b) => a + b, 0);
        if (rest < -1e-14 || rest > cells[j] + 1e-14) continue;
        visit(x.map((v, i) => i === j ? Math.max(0, Math.min(cells[j], rest)) : v));
      }
    }
  }
  if (!Number.isFinite(low) || !Number.isFinite(high)) throw Error('infeasible signal support');
  return { low, high };
}

export function reconstructAgeGuard(state, delay, before, quote) {
  const { scopes, scheduled, slots, remaining, prefix: { cells }, memory: { windows } } = state;
  if (delay > 1000 || !Number.isSafeInteger(before)) throw Error('invalid measurement horizon');
  const context = digest([ageRule, scopes]), evidenceDigest = digest([context, scheduled]);
  const grid = 2n ** 48n;
  const probA = action => Number(grid * (action === scopes[0] ? 19n : 1n) / 20n) / Number(grid);
  const blind = probA(scopes[Number(cells[1] > cells[2])]);
  const options = scopes.map((probe, i) => {
    const estimate = estimateFor(context, digest(['file-read', probe]), scheduled.filter(r => r[4] === i), delay, before);
    const pay = (y, correct) => {
      const truth = (y >> (1 - i)) & 1;
      const action = quote.options[i].responses[correct ? truth : 1 - truth].action;
      const change = probA(action) - blind;
      return y === 2 ? 10.5 * change : y === 1 ? -10.5 * change : 0;
    };
    return { probe, estimate, net: estimate.identified ? vertexBounds(cells, estimate, pay, .4 + quote.reserve) : null };
  });
  const values = options.map(o => o.net ? Math.round(o.net.low * 1e9) : -Infinity);
  let probe = values[1] > values[0] ? 1 : 0;
  let reason = !slots ? 'exhausted' : values[probe] > 0 ? 'positive-floor'
    : options.some(o => o.net) ? 'nonpositive-floor' : 'insufficient-evidence';
  let auditTrigger;
  if (slots >= 2 && remaining >= 2) {
    const available = [0, 1].filter(i => options[i].estimate.pending === 0);
    if (values[probe] > 0) {
      const other = 1 - probe, latest = state.memory.sources[other]?.at ?? 0;
      if (windows % 12 === 0 && windows - latest >= 12 && available.includes(other)) {
        auditTrigger = 'stale-alternative';
        probe = other;
      }
    } else if (available.length && (windows <= 7 || windows % 3 === 0)) {
      auditTrigger = 'coverage';
      probe = available.sort((a, b) => options[a].estimate.observations - options[b].estimate.observations)[0];
    }
  }
  if (auditTrigger) reason = 'scheduled-audit';
  return { version: ageRule, evidenceDigest, options, probe, reason, ...(auditTrigger ? { auditTrigger } : {}),
    buy: reason === 'positive-floor' || reason === 'scheduled-audit' };
}

export function matchesAgeGuard(actual, expected, key = '') {
  if (typeof expected === 'number' && ['low', 'high', 'lower', 'upper', 'survival'].includes(key))
    return Number.isFinite(actual) && Math.abs(actual - expected) <= 1e-10;
  if (expected === null || typeof expected !== 'object') return actual === expected;
  return actual && typeof actual === 'object' && Array.isArray(actual) === Array.isArray(expected)
    && Object.keys(actual).length === Object.keys(expected).length
    && Object.keys(expected).every(k => Object.hasOwn(actual, k) && matchesAgeGuard(actual[k], expected[k], k));
}
