import type { pairedSourceDecision } from './file-release-forecast.js';

// The two renewal experts can agree for the same wrong reason. A separate
// conditional transition model bets against their entire mixture segment.
// No sensor bit, release assignment or simulated child enters this state.
const dot = (a: number[], b: number[]) => a.reduce((total, x, i) => total + x * b[i], 0);
const mix = (a: number[], b: number[], w: number) => a.map((x, i) => x + w * (b[i] - x));
const limit = 20;

function quote(slow: number[], fast: number[], challenger: number[]) {
  // Maximize Q.log(P) over P = fast + w*(slow-fast). The derivative
  // decreases, including when only one endpoint is competitive.
  const slope = (w: number) => challenger.reduce((s, q, i) => {
    const d = slow[i] - fast[i];
    return s + q * d / (fast[i] + w * d);
  }, 0);
  let lo = 0, hi = 1;
  if (slope(0) <= 0) hi = 0;
  else if (slope(1) >= 0) lo = 1;
  else for (let k = 0; k < 54; k++) {
    const mid = (lo + hi) / 2;
    if (slope(mid) > 0) lo = mid;
    else hi = mid;
  }
  const projection = mix(fast, slow, (lo + hi) / 2);
  const raw = challenger.map((p, i) => p / projection[i]);
  // Explicitly cap BOTH expectations even if the solver loses precision.
  const cap = Math.max(1, dot(slow, raw), dot(fast, raw)) * (1 + 1e-12);
  const factors = raw.map(x => x / cap);
  if (!factors.every(x => x > 0 && Number.isFinite(x))) throw Error('invalid terminal bet');
  return { projection, factors };
}

export class TerminalHull {
  private readonly counts = Array.from({ length: 4 }, () => [.5, .5, .5, .5]);
  private last?: number;
  private seen = 0;
  private wealth = 1;

  private predict(slow: number[], fast: number[]) {
    if (this.last === undefined || this.seen < 10) throw Error('incomplete terminal training');
    const row = this.counts[this.last];
    const total = row.reduce((a, b) => a + b);
    const challenger = row.map(n => n / total);
    return { challenger, ...quote(slow, fast, challenger) };
  }

  settle(y: number, slow: number[], fast: number[]) {
    if (this.seen >= 10) this.wealth *= this.predict(slow, fast).factors[y];
    if (this.last !== undefined) this.counts[this.last][y]++;
    this.last = y;
    this.seen++;
  }

  forecast(slow: number[], fast: number[]) {
    const { projection, challenger, factors } = this.predict(slow, fast);
    const strength = Math.min(1, Math.max(0, Math.log(this.wealth) / Math.log(limit)));
    return { version: 'terminal-hull.v1' as const, updates: this.seen - 10, challenger, projection, factors,
      wealth: this.wealth, strength, stress: mix(projection, challenger, strength) };
  }
}

type Menu = ReturnType<typeof pairedSourceDecision>;
type Forecast = ReturnType<TerminalHull['forecast']>;

export function chooseUnderStress(hull: Forecast, menu: Menu) {
  const { options, probe } = menu;
  const stressNet = options.map(row => row && dot(row.delta, hull.stress));
  const values = options.map((row, i) => row?.eligible ? [row.slowNet, row.fastNet, stressNet[i]!] : null);
  // The third choice retains the read. Net gains already subtract the
  // complete skip path, including the value of its successor slot.
  values.push([0, 0, 0]);
  const best = [0, 1, 2].map(j => Math.max(...values.map(v => v?.[j] ?? 0)));
  const regrets = values.map(v => v && Math.max(...v.map((x, j) => best[j] - x)));
  const rank = (i: number) => Math.round(regrets[i]! * 1e9);
  let winner: number = probe;
  // Ties keep v3, then the other purchase, then skip. A complete price
  // veto keeps its own reason and receipt even when skip is the only arm.
  if (values[probe]) for (const i of [1 - probe, 2]) {
    if (values[i] && rank(i) < rank(winner)) winner = i;
  }
  const assignmentLaw = winner === 2 || !values[winner]
    ? { skip: 1, delayed: 0, immediate: 0 } : { skip: .25, delayed: .25, immediate: .5 };
  return { probe: winner === 2 ? probe : winner, skip: winner === 2, stressNet, regrets, assignmentLaw };
}
