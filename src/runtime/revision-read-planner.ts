export type RevisionWeekOutcome = 'demand' | 'replaced' | 'survived';
export interface SettledRevisionWeek { age: number; outcome: RevisionWeekOutcome }

interface Counts { demand: number; replaced: number; survived: number; total: number }
const empty = (): Counts => ({ demand: 0, replaced: 0, survived: 0, total: 0 });
const bucket = (age: number) => age < 2 ? age : age < 4 ? 2 : 3;

/** Minimum acquisition cost for the current immutable revision. Replacement
 * ends its exposure. After a surviving week the caller may decide again. */
export function planRevisionRead(rows: readonly SettledRevisionWeek[], age: number, horizon: number,
  readCost: number, waitPremium: number) {
  if (!Number.isSafeInteger(age) || age < 0 || !Number.isSafeInteger(horizon) || horizon < 1 || horizon > 256
    || !Number.isSafeInteger(age + horizon) || !Number.isFinite(readCost) || readCost <= 0
    || !Number.isFinite(waitPremium) || waitPremium < 0 || !Number.isFinite(readCost + waitPremium))
    throw new Error('invalid revision read horizon or costs');
  const pooled = empty();
  const strata = Array.from({length: 4}, empty);
  for (const row of rows) {
    if (!Number.isSafeInteger(row.age) || row.age < 0
      || !['demand', 'replaced', 'survived'].includes(row.outcome)) throw new Error('invalid settled revision week');
    const local = strata[bucket(row.age)];
    local[row.outcome]++; local.total++;
    pooled[row.outcome]++; pooled.total++;
  }
  const probabilities = strata.map(local => {
    const probability = (outcome: RevisionWeekOutcome) =>
      (local[outcome] + 3 * ((pooled[outcome] + 1) / (pooled.total + 3))) / (local.total + 3);
    return {demand: probability('demand'), survived: probability('survived'), replaced: probability('replaced')};
  });
  let demandWithin = 0, waitCost = 0;
  for (let offset = horizon - 1; offset >= 0; offset--) {
    const {demand, survived} = probabilities[bucket(age + offset)];
    demandWithin = demand + survived * demandWithin;
    waitCost = demand * (readCost + waitPremium) + survived * Math.min(readCost, waitCost);
  }
  return {oneWeek: probabilities[bucket(age)].demand, demandWithin, waitCost, readCost, wantRead: waitCost > readCost};
}
