import { boundSignalGain } from './active-information-value.js';
import { EvidenceValidityModel, toActiveInformationValidity } from './evidence-validity.js';
import { actionModel, digest, type WindowInput } from './file-adaptive-window-budget.js';
import { FILE_INFORMATION_COST as fee } from './file-change-contract.js';
import { AGE_GUARD } from './file-guarded-query.js';

// A study is assigned by the scheduled delay, before seeing the answer.
// Actual read/verification times are retained as provenance. Binning by
// realized latency could select on failures or on the eventual file state.
export type ScheduledRead = [query: string, action: string, readAt: number, finalAt: number | null,
  source: number, truth: number | null, signal: number, windowEnd: number, delay: number];

const rank = (n: number) => Math.round(n * 1e9);
const horizons = [50, 250, 1000] as const;
export function scheduledBucket(delay: number) {
  if (!Number.isSafeInteger(delay) || delay < 1 || delay > 1000) throw Error('invalid scheduled signal age');
  return horizons.find(edge => delay <= edge)!;
}
export function ageGuard(input: WindowInput, delay: number, windows: number, samples: ScheduledRead[],
  cells: number[], preferred: string, responses: { action: string }[][], reserve: number,
  lastAge: readonly (number | null)[]) {
  scheduledBucket(delay);
  const { scopes, remainingTasks, remainingReads, before } = input;
  const study = new EvidenceValidityModel({
    version: 'evidence-validity.v1', ageBucketsMs: horizons, minimumObservations: 4, alpha: .025,
  });
  const context = digest([AGE_GUARD, scopes]), evidenceDigest = digest([context, samples]);
  const sources = scopes.map(scope => digest(['file-read', scope]));
  const seen = new Set<string>();
  for (const [id, action, at, final, i, truth, signal, end, lag] of samples) {
    if (!sources[i] || !action || id === action || seen.has(id) || !Number.isSafeInteger(at) || at > before
      || !Number.isSafeInteger(lag) || lag < 1 || lag > 1000 || at < end
      || final !== null && (final < at || final > before) || truth !== null && (final === null || final < end + lag))
      throw Error('unbound scheduled file read');
    seen.add(id);
    if (at >= end + lag) {
      // A timed-out inspection may still have a durable result. It did not
      // produce an early signal and cannot enter the response model.
      if (truth !== null) throw Error('late read used as an early signal');
      continue;
    }
    const base = { id, context, source: sources[i], acquiredAt: end, checkedAt: end + lag };
    study.observe({ ...base, receivedAt: end + lag, valid: null });
    if (truth !== null) study.observe({ ...base, receivedAt: final!, valid: signal === truth });
  }
  const { uplift } = actionModel(scopes);
  const options = scopes.map((probe, i) => {
    const estimate = study.estimate(context, delay, before, sources[i]);
    const validity = toActiveInformationValidity(estimate, evidenceDigest);
    // Freeze the actual posterior response rule, including its exploration
    // law. Comparing the two actions cancels all common fixed charges.
    const states = cells.map((mass, y) => {
      const a = y >> 1, b = y & 1, truth = i ? b : a;
      const change = (z: number) => uplift * (a - b) *
        (Number(responses[i][z].action === scopes[0]) - Number(preferred === scopes[0]));
      return { mass, correct: change(truth), incorrect: change(1 - truth) };
    });
    const net = boundSignalGain(validity, states, fee + reserve);
    return { probe, estimate, net };
  });
  const scores = options.map(o => o.net ? rank(o.net.low) : -Infinity);
  let probe = Number(scores[1] > scores[0]);
  const profitable = scores[probe] > 0;
  // A profitable source can otherwise suppress observation of its rival
  // forever. Revisit it on a sparse schedule, independent of the current bit.
  // More samples cannot clear a pending check. Only its own result can.
  const rival = 1 - probe;
  const spare = remainingReads > 1 && remainingTasks > 1;
  const revisit = spare && profitable && windows >= 12 && windows % 12 === 0
    && (lastAge[rival] ?? windows) >= 12 && !options[rival].estimate.pending;
  const sizes = options.map(o => o.estimate.pending ? Infinity : o.estimate.observations);
  const explore = spare && !profitable && (windows < 8 || windows % 3 === 0) && sizes.some(Number.isFinite);
  const audit = revisit || explore;
  if (audit) {
    probe = revisit ? rival : Number(sizes[1] < sizes[0]);
  }
  const buy = remainingReads > 0 && (profitable || audit);
  const reason = !remainingReads ? 'exhausted' : audit ? 'scheduled-audit' : profitable ? 'positive-floor'
    : options.every(o => o.net === null) ? 'insufficient-evidence' : 'nonpositive-floor';
  return { version: AGE_GUARD, evidenceDigest, options, probe, buy, reason,
    ...(audit ? { auditTrigger: revisit ? 'stale-alternative' : 'coverage' } : {}) };
}
