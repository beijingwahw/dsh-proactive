/** One instance of this study reviews one consumer and provider. Weeks are a
 * contiguous prefix of completed public observations; null denotes a missing verdict. */
export interface RevisionExposure {
  ref: string;
  offers: readonly { version: string; goal: string | null }[];
}
interface ReadContext {
  ref: string;
  index: number;
  horizon: number;
  train: number;
  readCost: number;
  waitPremium: number;
}
const modes = ['yield', 'public', 'age', 'frozen', 'reset', 'shuffled', 'volume'] as const;
type Mode = typeof modes[number];
export function isYieldArm(arm: string): arm is Mode {
  return modes.some(mode => mode === arm);
}
interface Path {
  first: number | null;
  weeks: number;
  goals: string[];
  missing: number;
}
export function delayCost(path: Pick<Path, 'first' | 'weeks'>, delay: number, horizon: number, cost: number, premium: number) {
  if (path.first !== null && path.first < delay) return cost + premium;
  return delay < horizon && delay < path.weeks ? cost : 0;
}
function trace(rows: readonly RevisionExposure[], start: number, horizon: number): Path {
  const path: Path = { first: null, weeks: 0, goals: [], missing: 0 };
  for (const row of rows.slice(start, start + horizon)) {
    if (row.ref !== rows[start].ref) break;
    if (row.offers.length && path.first === null) path.first = path.weeks;
    for (const offer of row.offers) {
      if (offer.goal === null) path.missing++;
      else path.goals.push(offer.goal);
    }
    path.weeks++;
  }
  return path;
}

export function planRevisionYield(rows: readonly RevisionExposure[], ctx: ReadContext, mode: Mode) {
  const { index, horizon, train, readCost, waitPremium } = ctx;
  if (!isYieldArm(mode) || rows.length !== index || index > 256 || typeof ctx.ref !== 'string' || !ctx.ref ||
      !Number.isInteger(horizon) || horizon < 1 || horizon > 8 || !Number.isSafeInteger(train) || train < 0 ||
      ![readCost, waitPremium].every(v => Number.isFinite(v) && v >= 0)) throw Error('invalid release study prefix');
  const ids = new Set<string>();
  const groups: string[] = [];
  const eligible: number[] = [];
  const cutoff = mode === 'frozen' ? Math.min(index, train) : index;
  let age = 0, atRisk = true;
  const contextAt = (j: number, ref: string) => {
    const previous = rows[j - 1];
    if (previous?.ref === ref) age++;
    else { age = 0; atRisk = true; }
    const ageGroup = age === 0 ? '0' : age <= 3 ? '1-3' : '4+';
    if (mode === 'age') return ageGroup;
    const count = previous ? previous.offers.filter(o => mode === 'public' || o.goal !== null).length : -1;
    return ageGroup + '/' + Math.min(2, count);
  };
  for (const [j, row] of rows.entries()) {
    if (typeof row.ref !== 'string' || !row.ref || !Array.isArray(row.offers)) throw Error('invalid release exposure');
    const versions = new Set<string>();
    for (const offer of row.offers) {
      if (typeof offer.version !== 'string' || !offer.version || versions.has(offer.version)) throw Error('duplicate or invalid public offer');
      versions.add(offer.version);
      if (offer.goal === null) continue;
      if (typeof offer.goal !== 'string' || !offer.goal || ids.has(offer.goal)) throw Error('duplicate or invalid verdict identity');
      ids.add(offer.goal);
    }
    groups.push(contextAt(j, row.ref));
    if (atRisk && j + horizon <= cutoff && !(mode === 'reset' && index >= train)) eligible.push(j);
    if (row.offers.length) atRisk = false;
  }
  const group = contextAt(index, ctx.ref);
  const origins = [...eligible];
  if (mode === 'shuffled') {
    const boundary = eligible.findIndex(j => j + horizon > train);
    if (boundary >= 0) {
      for (let k = boundary; k + 4 <= eligible.length; k += 4) {
        origins.splice(k, 4, ...eligible.slice(k, k + 4).reverse());
      }
    }
  }
  const firstSlot = Math.max(0, eligible.length - 32);
  const samples = eligible.slice(firstSlot).map((slot, k) => {
    const origin = origins[firstSlot + k];
    return { slot, origin, ...trace(rows, origin, horizon) };
  });
  const local = samples.filter(sample => groups[sample.slot] === group);
  const never: Path = { first: null, weeks: horizon, goals: [], missing: 0 };
  const immediate: Path = { first: 0, weeks: horizon, goals: ['prior'], missing: 0 };
  const mean = (value: (p: Path) => number) => {
    const pooled = (samples.reduce((sum, p) => sum + value(p), value(never) + value(immediate))) / (samples.length + 2);
    return local.reduce((sum, p) => sum + value(p), 3 * pooled) / (local.length + 3);
  };
  const oneWeek = mean(p => Number(p.first === 0)), demandWithin = mean(p => Number(p.first !== null));
  const expectedVerified = mean(p => p.goals.length), expectedMissing = mean(p => p.missing);
  const delayCosts = Array.from({ length: horizon }, (_, k) => mean(p => delayCost(p, k + 1, horizon, readCost, waitPremium)));
  const waitCost = Math.min(...delayCosts);
  const criterion = mode === 'volume' ? expectedVerified * waitPremium : waitCost;
  return { oneWeek, demandWithin, expectedVerified, expectedMissing, delayCosts, waitCost, readCost,
    wantRead: criterion > readCost + 1e-12, group, evidence: samples };
}
