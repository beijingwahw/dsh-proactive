/** Transferable one-shot read policy for immutable revision review streams. */
type Context = 'unknown' | 'quiet' | 'verified' | 'unresolved';
export type TransferArm = 'transfer' | 'local' | 'frozen' | 'reset' | 'shuffled';
export interface RevisionTrace {
  id: string;
  start: number;
  weeks: number;
  first: number | null;
  context: Context;
  goals: string[];
  missing: number;
}

export class RevisionHistory {
  readonly completed: RevisionTrace[] = [];
  private current?: RevisionTrace;
  private index = -1;
  private closedWeek = true;

  get context(): Context { return this.current?.context ?? 'unknown'; }
  get age(): number { return this.index - (this.current?.start ?? 0); }
  get atRisk(): boolean { return this.current?.first === null; }

  begin(id: string, index: number): void {
    if (!id || index !== this.index + 1 || !this.closedWeek) throw new Error('out-of-order revision week');
    this.index = index;
    this.closedWeek = false;
    const previous = this.current;
    if (previous?.id === id) return;
    let context: Context = 'unknown';
    if (previous && previous.start > 0) {
      this.completed.push(previous);
      context = previous.first === null ? 'quiet' : previous.missing ? 'unresolved' : 'verified';
    }
    this.current = {id, start:index, weeks:0, first:null, context, goals:[], missing:0};
  }

  finishWeek(offers: readonly {goal: string | null}[]): void {
    const row = this.current;
    if (!row || this.closedWeek) throw new Error('no pending revision week');
    if (row.first === null && offers.length) row.first = row.weeks;
    for (const offer of offers) {
      if (offer.goal === null) row.missing++;
      else row.goals.push(offer.goal);
    }
    row.weeks++;
    this.closedWeek = true;
  }
}

interface ReadDecision {
  age: number;
  horizon: number;
  context: Context;
  readCost: number;
  waitPremium: number;
}

interface Observation { slot: RevisionTrace; outcome: RevisionTrace }

export function planTransfer(source: readonly RevisionTrace[], local: readonly RevisionTrace[],
  decision: ReadDecision, arm: TransferArm) {
  const {age, horizon, context, readCost, waitPremium} = decision;
  if (!Number.isSafeInteger(age) || age < 0 || !Number.isSafeInteger(horizon) || horizon < 1 ||
      !Number.isFinite(readCost) || readCost <= 0 || !Number.isFinite(waitPremium) || waitPremium < 0)
    throw new RangeError('invalid revision decision');
  const sourceRows = arm === 'local' || arm === 'reset' ? [] : source.map(row => ({slot:row, outcome:row}));
  const target: Observation[] = [];
  if (arm !== 'frozen' && arm !== 'reset') {
    for (let i = Math.max(0,local.length - 12); i < local.length; i++) {
      const block = i - i % 4;
      const origin = arm === 'shuffled' && block + 4 <= local.length ? block + 3 - i % 4 : i;
      target.push({slot:local[i], outcome:local[origin]});
    }
  }

  function update(rows: Observation[], span: number, prior: number): number {
    let hits = 0, count = 0, matchedHits = 0, matched = 0;
    for (const {slot, outcome} of rows) {
      const first = outcome.first;
      if (outcome.weeks <= age || (first !== null && first < age)) continue;
      const hit = Number(first !== null && first < age + span);
      hits += hit;
      count++;
      if (slot.context === context) {
        matchedHits += hit;
        matched++;
      }
    }
    const pooled = (hits + 2 * prior) / (count + 2);
    return (matchedHits + 2 * pooled) / (matched + 2);
  }
  function predict(span: number): number {
    return update(target, span, update(sourceRows, span, 0.5));
  }
  const demandWithin = predict(horizon);
  const waitCost = (readCost + waitPremium) * demandWithin;
  return {context, oneWeek:predict(1), demandWithin, readCost, waitCost,
    wantRead:age === 0 && waitCost > readCost + 1e-12,
    evidence:[...sourceRows, ...target].map(({slot, outcome}) => [slot.id, outcome.id])};
}
