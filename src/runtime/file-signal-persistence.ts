// Each source has a fixed but unknown reset rate. Between evaluation tasks
// a reset redraws BOTH rows P(early=1 | final=y) from Beta(1,3), Beta(3,1).
// Sources are independent. We condition on the terminal bit and the query
// history: a missing pair advances the clock but contributes no likelihood.
const hazards = [0, 1 / 64, 1 / 8, 1 / 2] as const;
const prior = [.25, .75] as const;
export type SignalPair = { source: number; truth: number; signal: number };

type Run = {
  // Counts since the last reset, indexed by 2 * truth + signal.
  readonly counts: readonly number[];
  // Joint mass of this run length and each hazard, not conditional mass.
  readonly mass: readonly number[];
};
type Source = {
  readonly pairs: number;
  readonly lastAge: number | null;
  readonly runs: readonly Run[];
  readonly rates: readonly number[];
  // Per hazard, posterior-weighted deviations from the two prior means.
  readonly offsets: readonly (readonly number[])[];
};
export type SignalMemory = {
  readonly windows: number;
  readonly sources: readonly [Source, Source];
};

function coldSource(): Source {
  const rates = hazards.map(() => 1 / hazards.length);
  return { pairs: 0, lastAge: null, rates, runs: [{ counts: [0, 0, 0, 0], mass: rates }],
    offsets: hazards.map(() => [0, 0]) };
}

export function coldMemory(): SignalMemory {
  return { windows: 0, sources: [coldSource(), coldSource()] };
}

function mean(counts: readonly number[], truth: number) {
  const i = 2 * truth;
  return ((truth ? 3 : 1) + counts[i + 1]) / (4 + counts[i] + counts[i + 1]);
}

function advance(source: Source, pair?: SignalPair): Source {
  if (!pair) {
    // Empty segments all have the same prior. Fold their survival mass into
    // run zero so a long gap never creates a list of indistinguishable runs.
    if (!source.pairs) return source;
    const [empty, ...occupied] = source.runs;
    const reset = source.rates.map((w, j) => w * hazards[j] + empty.mass[j] * (1 - hazards[j]));
    const longer = occupied.map(({ counts, mass }) => ({
      counts, mass: mass.map((w, j) => w * (1 - hazards[j])),
    }));
    return { ...source, lastAge: source.lastAge === null ? null : source.lastAge + 1,
      runs: [{ counts: [0, 0, 0, 0], mass: reset }, ...longer],
      offsets: source.offsets.map((row, j) => row.map(x => x * (1 - hazards[j]))) };
  }
  const reset = hazards.map(() => 0);
  const runs: Run[] = [{ counts: [0, 0, 0, 0], mass: reset }];
  const rates = hazards.map(() => 0);
  const offsets = hazards.map(() => [0, 0]);
  let evidence = 0;
  for (const run of source.runs) {
    // Score under the pre-observation distribution, then update the row.
    const one = mean(run.counts, pair.truth);
    const likelihood = pair.signal ? one : 1 - one;
    const counts = run.counts.slice();
    counts[2 * pair.truth + pair.signal]++;
    const a = mean(counts, 0) - prior[0], b = mean(counts, 1) - prior[1];
    const mass: number[] = [];
    for (let j = 0; j < hazards.length; j++) {
      const weight = run.mass[j] * likelihood;
      evidence += weight;
      rates[j] += weight;
      reset[j] += weight * hazards[j];
      const retained = weight * (1 - hazards[j]);
      mass.push(retained);
      offsets[j][0] += retained * a;
      offsets[j][1] += retained * b;
    }
    // Surviving run r moves to r+1. All reset paths share run zero.
    runs.push({ counts, mass });
  }
  // One normalizer across all rates lets evidence change the hazard law.
  return {
    pairs: source.pairs + 1, lastAge: 1,
    runs: runs.map(({ counts, mass }) => ({ counts, mass: mass.map(w => w / evidence) })),
    rates: rates.map(w => w / evidence),
    offsets: offsets.map(row => row.map(x => x / evidence)),
  };
}

const bit = (x: number) => x === 0 || x === 1;
export function advanceMemory(m: SignalMemory, pair?: SignalPair): SignalMemory {
  if (pair !== undefined && (!pair || !bit(pair.source) || !bit(pair.truth) || !bit(pair.signal)))
    throw new RangeError('invalid verified signal pair');
  return { windows: m.windows + 1, sources: [
    advance(m.sources[0], pair?.source === 0 ? pair : undefined),
    advance(m.sources[1], pair?.source === 1 ? pair : undefined),
  ] };
}

// Pricing counterfactual only. Keep the evidence within each hazard, but
// suppress this one pair's Bayes factor between hazards. Return a complete
// joint law so all later hypothetical purchases learn normally again.
export function holdSourceRates(before: SignalMemory, after: SignalMemory, i: number): SignalMemory {
  const source = after.sources[i], rates = before.sources[i].rates;
  if (before.windows + 1 !== after.windows || source.pairs !== before.sources[i].pairs + 1)
    throw Error('expected a single source update');
  const factors = rates.map((p, j) => p / source.rates[j]);
  if (!factors.every(x => Number.isFinite(x) && x > 0)) throw Error('unsupported source hazard');
  const held: Source = { ...source, rates,
    runs: source.runs.map(run => ({ counts: run.counts, mass: run.mass.map((w, j) => w * factors[j]) })),
    offsets: source.offsets.map((row, j) => row.map(x => x * factors[j])),
  };
  return { windows: after.windows, sources: i === 0 ? [held, after.sources[1]] : [after.sources[0], held] };
}

// Without more observations only paths with no intervening reset retain
// their deviation from the prior. Forecast cost is independent of history.
function forecast(source: Source, lag: number) {
  let a = 0, b = 0;
  for (let j = 0; j < hazards.length; j++) {
    const keep = lag ? (1 - hazards[j]) ** lag : 1;
    a += keep * source.offsets[j][0];
    b += keep * source.offsets[j][1];
  }
  return [prior[0] + a, prior[1] + b];
}

export function signalProbabilities(m: SignalMemory, lag = 0): number[][] {
  if (!Number.isSafeInteger(lag) || lag < 0) throw new RangeError('invalid signal forecast lag');
  return [forecast(m.sources[0], lag), forecast(m.sources[1], lag)];
}

function describe(source: Source) {
  const { pairs, lastAge, rates } = source;
  const survival = (lag: number) =>
    hazards.reduce<number>((p, h, i) => p + rates[i] * (1 - h) ** lag, 0);
  // Condition the same pre-query history on each fixed hazard. The equal
  // mixture updates segments but never changes its weights over hazards.
  // Neither control can choose a read or influence the deployed posterior.
  function controls(lag: number) {
    const fixed = hazards.map((h, j) => {
      const weight = rates[j];
      if (!(weight > 0)) throw RangeError('missing fixed-rate support');
      return prior.map((p, y) => p + (source.offsets[j][y] / weight) * (1 - h) ** lag);
    });
    const uniform = prior.map((_, y) => fixed.reduce((s, row) => s + row[y], 0) / fixed.length);
    return { fixed, uniform };
  }
  // No own-source evidence has arrived since its last pair. The posterior
  // hazard weights therefore also give survival over that elapsed gap.
  return { pairs, lastAge, retained: lastAge === null ? null : survival(lastAge), rates: rates.slice(),
    controls: controls(0),
    forecasts: [1, 4, 16].map(lag => ({ lag, one: forecast(source, lag), survival: survival(lag), controls: controls(lag) })) };
}

export function persistenceReceipt(m: SignalMemory) {
  return { version: 'renewing-channel.v1' as const, windows: m.windows, one: signalProbabilities(m),
    sources: m.sources.map(describe) };
}
