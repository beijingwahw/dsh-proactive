import type {DeclarationStatus, TriageWindow} from './release-triage.js';
import {SKIP_REVIEW} from './selective-release-review.js';

interface PaidVerdict {
  consumer: string;
  receipt: string;
  evaluation: boolean;
  status: DeclarationStatus;
}

/** Fixed after training. Estimates the rate of verified alerts, in alerts per read. */
export function selectFrozenFrequency(window: TriageWindow, paid: readonly PaidVerdict[], options: {price: number}) {
  const names = window.candidates.map(c => c.name).sort();
  if (!names.length || new Set(names).size !== names.length || names.includes(SKIP_REVIEW))
    throw new Error('expected distinct review candidates');
  if (!Number.isFinite(options.price) || options.price < 0) throw new RangeError('invalid read price');
  const training = paid.filter(row => !row.evaluation);
  const predictions: Record<string, number> = {[SKIP_REVIEW]:0};
  const localOrigins: Record<string, string[][]> = {};
  let best = names[0], least = names[0], leastCount = Infinity;
  for (const name of names) {
    const rows = training.filter(row => row.consumer === name);
    let alerts = 0;
    for (const row of rows) {
      if (!['allowed','excluded','absent','unsupported'].includes(row.status)) throw new Error('missing paid verdict');
      if (row.status === 'excluded') alerts++;
    }
    predictions[name] = (1+alerts)/(2+rows.length);
    localOrigins[name] = rows.map(r => [r.receipt,r.receipt]);
    if (predictions[name] > predictions[best]+1e-12) best = name;
    if (rows.length < leastCount) { least = name; leastCount = rows.length; }
  }
  const chosen = window.evaluation ? (predictions[best] > options.price+1e-12 ? best : SKIP_REVIEW) : least;
  return {chosen, reason:window.evaluation ? 'frozen-frequency' : 'training', predictions, localOrigins, globalOrigins:[]};
}
