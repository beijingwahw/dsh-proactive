import {planTriage, type TriageObservation, type TriageWindow} from './release-triage.js';

export const SKIP_REVIEW = '@skip';
export type SelectiveReviewArm = 'probe' | 'myopic' | 'forced' | 'frozen' | 'reset' | 'shuffled' | 'erased' | 'always' | 'never';
interface ReviewOptions {
  arm: SelectiveReviewArm;
  price: number;
  /** One-based count of nonempty evaluation windows; independent of previous skips. */
  ordinal: number;
  /** Calendar windows remaining including this one. */
  remaining: number;
}
export function selectReview(window: TriageWindow, paid: readonly TriageObservation[], options: ReviewOptions) {
  const {arm, price, ordinal, remaining} = options;
  if (!Number.isFinite(price) || price < 0 || !Number.isSafeInteger(remaining) || remaining < 1 ||
      !Number.isSafeInteger(ordinal) || ordinal < (window.evaluation ? 1 : 0))
    throw new RangeError('invalid review price or calendar');
  const names = window.candidates.map(c => c.name).sort();
  if (!names.length || new Set(names).size !== names.length || names.includes(SKIP_REVIEW))
    throw new Error('expected distinct review actions');
  const staticPolicy = arm === 'always' || arm === 'never';
  const estimator = arm === 'frozen' || arm === 'reset' || arm === 'erased' || arm === 'shuffled' ? arm : 'greedy';
  const fit = staticPolicy ? undefined : planTriage(window, paid, estimator);
  const predictions: Record<string, number | null> = {...fit?.predictions, [SKIP_REVIEW]:0};
  if (staticPolicy) for (const name of names) predictions[name] = null;

  const observed = !window.evaluation ? paid : arm === 'reset' ? [] : arm === 'frozen' ? paid.filter(r => !r.evaluation) : paid;
  let least = names[0], largest = names[0], leastCount = Infinity;
  for (const name of names) {
    const count = observed.filter(r => r.consumer === name).length;
    if (count < leastCount) { least = name; leastCount = count; }
    if (fit && fit.predictions[name] > fit.predictions[largest]+1e-12) largest = name;
  }
  let chosen = SKIP_REVIEW, reason = 'price';
  if (!window.evaluation) { chosen = least; reason = 'training'; }
  else if (staticPolicy) { chosen = arm === 'always' ? names[0] : SKIP_REVIEW; reason = 'static'; }
  else if (arm === 'forced' || fit!.predictions[largest] > price+1e-12) {
    chosen = largest;
    reason = arm === 'forced' ? 'forced' : 'positive-margin';
  } else if (arm !== 'myopic' && ordinal % 8 === 0 && remaining > 4) {
    chosen = least;
    reason = 'probe';
  }
  return {chosen,reason,predictions,globalOrigins:fit?.globalOrigins ?? [],localOrigins:fit?.localOrigins ?? {}};
}
