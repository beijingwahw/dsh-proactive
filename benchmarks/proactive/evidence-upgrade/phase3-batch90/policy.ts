import {selectFrozenFrequency} from '../../../../src/runtime/frozen-review-frequency.ts';
import {selectReview as adaptiveReview, SKIP_REVIEW, type SelectiveReviewArm} from '../../../../src/runtime/selective-release-review.ts';
import type {DeclarationStatus, TriageObservation, TriageWindow} from '../../../../src/runtime/release-triage.ts';

export {SKIP_REVIEW};
type Arm = SelectiveReviewArm | 'frequency' | 'pooled-frequency';

export function selectReview(window: TriageWindow, history: readonly (TriageObservation & {status: DeclarationStatus})[],
  options: {arm: Arm; price: number; ordinal: number; remaining: number}) {
  if (options.arm !== 'frequency' && options.arm !== 'pooled-frequency')
    return adaptiveReview(window,history,{...options,arm:options.arm});
  const frequency = selectFrozenFrequency(window,history,options);
  if (options.arm === 'frequency') return frequency;
  const training = history.filter(row => !row.evaluation);
  const pooled = (1+training.filter(row => row.status === 'excluded').length)/(2+training.length);
  const names = window.candidates.map(row => row.name).sort();
  return {
    chosen:window.evaluation ? (pooled > options.price+1e-12 ? names[0] : SKIP_REVIEW) : frequency.chosen,
    reason:window.evaluation ? 'pooled-frequency' : 'training',
    predictions:{...Object.fromEntries(names.map(n => [n,pooled])),[SKIP_REVIEW]:0},
    localOrigins:Object.fromEntries(names.map(n => [n,[]])),
    globalOrigins:training.map(row => [row.receipt,row.receipt]),
  };
}
