import {SKIP_REVIEW} from './selective-release-review.js';

export interface DeliveryObservation {
  receipt: string;
  consumer: string;
  retrieved: boolean;
  adjudicable: boolean;
}

function estimate(rows: readonly DeliveryObservation[], field: 'retrieved' | 'adjudicable',
  priorSuccesses: number, priorFailures: number) {
  const successes = rows.filter(row => row[field]).length;
  return {successes, sources: rows.map(row => row.receipt),
    probability: (priorSuccesses + successes) / (priorSuccesses + priorFailures + rows.length)};
}

/** A retrieved but unreadable manifest is evidence about adjudication; an unavailable file is not. */
export function applyDeliveryForecast(plan: {chosen:string; reason:string; predictions:Record<string,number|null>},
  names: readonly string[], observations: readonly DeliveryObservation[], learn: boolean, evaluation: boolean, price: number) {
  const rows = learn ? observations : [];
  const retrieval = estimate(rows.slice(-32), 'retrieved', 9, 1);
  const candidates = Object.fromEntries(names.map(name => {
    const eligible = rows.filter(row => row.consumer === name && row.retrieved).slice(-16);
    const conditionalHit = plan.predictions[name];
    if (conditionalHit == null) throw Error('missing conditional release forecast');
    const adjudication = estimate(eligible, 'adjudicable', 3, 1);
    plan.predictions[name] = retrieval.probability * adjudication.probability * conditionalHit;
    return [name, {...adjudication, conditionalHit}] as const;
  }));
  if (evaluation) {
    const best = [...names].sort().reduce((a,b) => plan.predictions[b]! > plan.predictions[a]! + 1e-12 ? b : a);
    plan.chosen = plan.predictions[best]! > price + 1e-12 ? best : SKIP_REVIEW;
    plan.reason = plan.chosen === SKIP_REVIEW ? 'price' : 'positive-margin';
  }
  return {version: 'paid-delivery.v1', retrieval, candidates};
}
