import { InspectionStopping, type ReviewProblem } from './file-inspection-stopping.js';
import type { InspectionWitness } from './file-inspection-review.js';

type Candidate = {operation:string;revision:string;weight:number;inverted:boolean};
type GuardStatus = ReturnType<InspectionStopping['status']> & {
  guard: null | { earliest:number; slack:number; charged:number; proposed:string; overridden:boolean };
};

/** Earliest prefix of the fixed influence order at which ANY completion could
 * stop. Unknown prefix choices are subset sums in whole hits. Unread suffix
 * variables must be considered free even when our learner saw them already. */
function earliestPrefix(order: Candidate[], initial:number, gap:number, seen: Map<string, InspectionWitness>) {
  let lo = initial;
  let rest = order.reduce((n,x) => n + x.weight, 0);
  let reachable = 1n, max = 0;
  for (let t = 0; t <= order.length; t++) {
    if (lo + max * 105 > 0 || lo + gap + rest < 0 || !rest) return t;
    // Both extremes of the unread suffix straddle zero after all accessible
    // witnesses are disclosed. The full evidence verdict is then ambiguous.
    if (gap >= rest) {
      const left = Math.max(0, Math.ceil((-lo - gap) / 105));
      const right = Math.min(max, Math.floor((-lo - rest) / 105));
      if (left <= right && ((reachable >> BigInt(left)) & ((1n << BigInt(right - left + 1)) - 1n))) return t;
    }
    const x = order[t], witness = seen.get(x.operation);
    rest -= x.weight;
    if (witness) {
      if (witness.qualifies !== x.inverted) lo += x.weight;
    } else {
      const weight = x.weight / 105;
      reachable |= reachable << BigInt(weight);
      max += weight;
    }
  }
  throw Error('invalid review order');
}

/** Bound actual reads against a fixed descending-impact baseline, even for
 * arbitrary forecasts or dependent outcomes. Host supplies verified witnesses.
 * All reads have equal prices. No bound is claimed on computation or latency. */
export class GuardedInspection {
  private readonly order: Candidate[];
  private readonly input: ReviewProblem;
  private readonly history = new Map<string, InspectionWitness>();
  private readonly initial:number;
  private readonly gap:number;
  private readonly slack:number;
  private cached?: GuardStatus;

  constructor(input: ReviewProblem, private readonly limit:number, slack:number,
    private readonly proposal:'threshold'|'width'='threshold') {
    const start = new InspectionStopping(input, 'width', limit).status();
    if (!Number.isInteger(slack) || slack < 0 || slack > 192 || !['threshold','width'].includes(proposal))
      throw Error('invalid inspection allowance');
    this.initial = Math.round(start.lower * 10);
    const coeff = new Map<string,number>();
    for (const t of input.terms) coeff.set(t.revision,(coeff.get(t.revision) ?? 0) + t.sign);
    const direct = new Map(input.direct.map(x=>[x.revision,x]));
    const candidates = new Map<string,Candidate>();
    for (const {revision,operation} of input.available) {
      const c = coeff.get(revision);
      if (c && !direct.has(revision) && !candidates.has(revision))
        candidates.set(revision,{revision,operation,weight:105 * Math.abs(c),inverted:c<0});
    }
    this.order = [...candidates.values()].sort((a,b) =>
      b.weight-a.weight || (a.revision<b.revision?-1:a.revision>b.revision?1:0));
    this.gap = Math.round(start.upper*10) - this.initial - this.order.reduce((n,x)=>n+x.weight,0);
    // With a binding hard cap we preserve every baseline success within it.
    this.slack = limit < this.order.length ? 0 : slack;
    this.input = structuredClone({
      ...input,
      direct:[...direct.values()].filter(x=>coeff.has(x.revision)),
      available:this.order.map(({operation,revision})=>({operation,revision})),
    });
  }

  private decide(): GuardStatus {
    const prior = this.input;
    const updated = {
      ...prior, direct:[...prior.direct,...this.history.values()],
      available:prior.available.filter(x=>!this.history.has(x.operation)),
    };
    const s = new InspectionStopping(updated,this.proposal,this.limit-this.history.size).status();
    const used = this.history.size;
    if (!s.next) return {...s,used,guard:null};
    const earliest = earliestPrefix(this.order,this.initial,this.gap,this.history);
    const outside = this.order.slice(earliest);
    const debt = outside.filter(x=>this.history.has(x.operation)).length;
    if (debt > this.slack) throw Error('broken baseline allowance');
    const overridden = debt === this.slack && outside.some(x=>x.operation===s.next!.operation);
    const selected = overridden ? this.order.find(x=>!this.history.has(x.operation))! : s.next;
    const charged = debt + Number(outside.some(x=>x.operation===selected.operation));
    if (charged > this.slack) throw Error('no safe inspection remains');
    return {...s,used,next:{operation:selected.operation,revision:selected.revision},
      guard:{earliest,slack:this.slack,charged,proposed:s.next.operation,overridden}};
  }

  status() { return structuredClone(this.cached ??= this.decide()); }

  accept(w:InspectionWitness) {
    const {operation,revision,qualifies} = w;
    if (typeof qualifies !== 'boolean') throw Error('unknown review result');
    const known = this.history.get(operation);
    if (known) {
      if (known.qualifies!==qualifies || known.revision!==revision) throw Error('conflicting review result');
      return this.status();
    }
    const q = this.status().next;
    if (!q || q.operation!==operation || q.revision!==revision) throw Error('unbound guarded receipt');
    this.history.set(operation,{operation,revision,qualifies});
    this.cached=undefined;
    return this.status();
  }
}
