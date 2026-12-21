/** Budgeted review of a newly published upstream version using only paid prior observations. */
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export type DeclarationStatus = 'allowed' | 'excluded' | 'absent' | 'unsupported';

export function declarationStatus(range: unknown, upstream: string): DeclarationStatus {
  if (!stable.test(upstream)) throw new Error('expected a stable upstream version');
  if (range === null || range === undefined) return 'absent';
  if (typeof range !== 'string') return 'unsupported';
  const prefix = range[0] === '^' || range[0] === '~' ? range[0] : '';
  const lower = range.slice(prefix.length);
  if (!stable.test(lower)) return 'unsupported';
  const base = lower.split('.').map(BigInt), version = upstream.split('.').map(BigInt);
  const component = version.findIndex((part,i) => part !== base[i]);
  if (component < 0) return 'allowed';
  if (!prefix || version[component] < base[component]) return 'excluded';
  const fixed = prefix === '~' ? 1 : base[0] > 0n ? 0 : base[1] > 0n ? 1 : 2;
  return component > fixed ? 'allowed' : 'excluded';
}

export interface TriageObservation {
  receipt: string;
  consumer: string;
  version: string;
  offered: string[];
  range: unknown;
  evaluation: boolean;
}
export interface TriageWindow {
  version: string;
  evaluation: boolean;
  candidates: {name: string; version: string}[];
}
export type TriageArm = 'active' | 'greedy' | 'frozen' | 'reset' | 'shuffled' | 'pooled' | 'rotation' | 'static' | 'erased';

export function planTriage(window: TriageWindow, history: readonly TriageObservation[], arm: TriageArm) {
  const {candidates} = window;
  if (!candidates.length || new Set(candidates.map(c => c.name)).size !== candidates.length)
    throw new Error('expected distinct review candidates');
  const bounded = arm === 'reset' || arm === 'erased' ? [] : arm === 'frozen' ? history.filter(row => !row.evaluation) : history;
  const firstEvaluation = bounded.findIndex(row => row.evaluation);
  const evidence = bounded.map((slot,i) => {
    const offset = i-firstEvaluation;
    const block = i-offset%4;
    const reverse = arm === 'shuffled' && firstEvaluation >= 0 && offset >= 0 && block+4 <= bounded.length;
    const outcome = bounded[reverse ? block+3-offset%4 : i];
    return {slot, outcome, hit:Number(declarationStatus(outcome.range,window.version) === 'excluded')};
  });
  const pool = evidence.slice(-24);
  const prior = (1 + pool.reduce((sum,row) => sum+row.hit,0))/(3+pool.length);
  const predictions: Record<string,number> = {};
  const scores: Record<string,number> = {};
  const localOrigins: Record<string,string[][]> = {};
  let chosen = '';
  for (const {name,version} of [...candidates].sort((a,b) => a.name < b.name ? -1 : 1)) {
    const local = arm === 'pooled' ? [] : evidence.filter(row => row.slot.consumer === name).slice(-6);
    let hits = 2*prior, mass = 2;
    for (const {slot,hit} of local) {
      const weight = slot.version.split('.')[0] === version.split('.')[0] ? 2 : 1;
      hits += weight*hit;
      mass += weight;
    }
    const predicted = hits/mass;
    const offered = history.filter(row => row.offered.includes(name)).length;
    const seen = history.filter(row => row.consumer === name).length;
    // Masking conceals the observation, but a past purchase remains publicly known.
    const exposures = arm === 'erased' ? Math.min(6,seen) : local.length;
    const bonus = 0.25*(offered+1)/((history.length+2)*(1+exposures));
    predictions[name] = predicted;
    localOrigins[name] = local.map(({slot,outcome}) => [slot.receipt,outcome.receipt]);
    if (!window.evaluation || arm === 'rotation') scores[name] = 0-seen;
    else if (arm === 'static') scores[name] = 0;
    else scores[name] = predicted + (arm === 'greedy' ? 0 : bonus);
    if (!chosen || scores[name] > scores[chosen]+1e-12) chosen=name;
  }
  return {chosen,predictions,scores,globalOrigins:pool.map(({slot,outcome}) => [slot.receipt,outcome.receipt]),localOrigins};
}
