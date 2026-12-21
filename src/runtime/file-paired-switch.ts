/** Comparison on the same authorized observations, before any action.
 * Each expert supplies probabilities in stable role order (00,01,10,11).
 * The mixture is scored on the realized stream, not counterfactual labels.
 */
export type PairMass = [number, number, number, number];
const modes = ['blend', 'blind', 'track', 'anchor', 'noProbe', 'reset', 'shuffle', 'static', 'passive'] as const;
export type SwitchMode = typeof modes[number];
export type SwitchConfig = {
  rule: 'paired-switch.v1';
  mode: Exclude<SwitchMode, 'shuffle'>;
  swaps?: never;
} | {
  rule: 'paired-switch.v1';
  mode: 'shuffle';
  swaps: number[];
};

export function validSwitch(cfg: SwitchConfig, windows: number) {
  if (cfg.rule !== 'paired-switch.v1' || !modes.includes(cfg.mode)) return false;
  if (cfg.mode !== 'shuffle') return cfg.swaps === undefined;
  return Array.isArray(cfg.swaps) && cfg.swaps.length === windows &&
    Array.from(cfg.swaps).every(value => value === 0 || value === 1);
}

function first(p: PairMass, tie = 0) {
  return Math.abs(p[1] - p[2]) <= 1e-12 ? tie : Number(p[1] > p[2]);
}

export function compareForecasts(mode: SwitchMode, anchor: PairMass, shadow: PairMass, logOdds: number, probe: boolean) {
  const reference = first(anchor);
  const proposal = first(shadow);
  const weight = mode === 'anchor' ? 0 : mode === 'track' || mode === 'reset' || mode === 'static' ? 1 :
    1 / (1 + Math.exp(-logOdds));
  const joint = anchor.map((p, k) => (1 - weight) * p + weight * shadow[k]) as PairMass;
  const preferred = probe ? reference : mode === 'track' || mode === 'reset' ? proposal : first(joint, reference);
  return { anchor, shadow, weight, logOdds, reference, proposal, preferred, joint };
}

export type Comparison = ReturnType<typeof compareForecasts>;

function observedProbability(p: PairMass, labels: (boolean | null)[]) {
  if (labels[0] === null && labels[1] === null) return 1;
  let mass = 0;
  for (let k = 0; k < p.length; k++) {
    if (labels[0] !== null && labels[0] !== Boolean(k & 2)) continue;
    if (labels[1] !== null && labels[1] !== Boolean(k & 1)) continue;
    mass += p[k];
  }
  if (!(mass > 0)) throw Error('outcome outside the forecast support');
  return mass;
}

export function updateOdds(before: Comparison, labels: (boolean | null)[]) {
  return before.logOdds + Math.log(observedProbability(before.shadow, labels) /
    observedProbability(before.anchor, labels));
}
