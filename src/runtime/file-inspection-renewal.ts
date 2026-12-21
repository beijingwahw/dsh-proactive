import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { operationId } from './operation-ledger.js';
import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT as goal } from './file-change-contract.js';
import { quoteInspection, type AllocationFact } from './file-inspection-allocation.js';
import { inspectionSample, posterior } from './file-inspection-design.js';
import { InspectionExposure } from './file-inspection-exposure.js';
import { splitEvidence, type Question } from './file-inspection-value.js';
import type { InspectionWitness } from './file-inspection-review.js';

const hash = (x:unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const fee = 10 * FILE_INFORMATION_COST;
const unit = 10 * (goal.benefit + goal.failedGoal);
const lo = Math.floor(grid / 20), hi = Math.floor(19 * grid / 20);
const tol = 1e-10;
export const lossLimit = unit + 2 * fee;
export const online = ['duration','renew','limited','free','force'] as const;
type Mode = typeof online[number];
type Answer = InspectionWitness;

type Admission = ReturnType<DailyInspection['admit']>;
const best = (values:number[]) => values.findIndex(x => x >= Math.max(...values) - tol);

function question(scope:string, id:string, index:number, stream:number, role:number):Question {
  const revision = hash(['renewal-revision.v1',scope,id,index,1-role]);
  const operation = operationId({tenantId:'paired',instanceId:scope,occurrence:'archive-config-v1/'+revision});
  return {revision,operation,index,stream,role,hit:false};
}

/** One-day authorization. Only inspection allocation varies. The frozen
 * comparator, first roles, revisions and draws must be common to both paths.
 * The journal authenticates the facts and serializes offer before disclosure. */
export class DailyInspection {
  private index = 64;
  private floor = 0;
  private used = 0;
  private readonly unresolved:Question[] = [];
  private readonly cells:number[][];
  private weights:number[][];
  private readonly first:number[];
  private readonly baseline:number;
  private readonly streams:string[];
  private request?:ReturnType<DailyInspection['compute']>;
  private answer?:Answer;
  private pending?:{admission:Admission; guard:InspectionExposure};
  constructor(private readonly mode:Mode, private readonly scope:string, streams:string[],
    cells:number[][], weights:number[][]) {
    if (!online.includes(mode) || !/^[a-f0-9]{64}$/.test(scope) || !Array.isArray(streams) ||
        !streams.length || streams.length > 8 || new Set(streams).size !== streams.length ||
        !Array.from(streams).every(s => typeof s === 'string' && /^[a-f0-9]{16}$/.test(s)) ||
        !Array.isArray(weights) || weights.length !== streams.length) throw Error('invalid daily model');
    this.streams = streams.slice();
    this.cells = structuredClone(cells);
    this.weights = structuredClone(weights);
    this.first = Array.from(weights,w => {
      const q = quoteInspection(cells,w,0).joint;
      return Number(q[1] > q[2] + 1e-12);
    });
    this.baseline = best(this.bids());
  }

  private bids() {
    return this.weights.map((w,j) => quoteInspection(this.cells,w,this.first[j]).net);
  }
  private select(bids:number[],floor:number) {
    return this.mode === 'free' || floor + lossLimit >= unit ? best(bids) : this.baseline;
  }
  offer() {
    if (this.index >= 96) throw Error('finished inspection');
    if (this.request) return structuredClone(this.request);
    this.request = this.compute();
    return structuredClone(this.request);
  }
  // Price one newly released unit until the first possible loss or
  // deadline. Condition on a fixed latent pair before averaging duration.
  // This is a rollout with frozen action, not a claim about tomorrow's policy.
  private continuation(w:number[], challenger:number) {
    const gate = (hi-lo)/grid;
    const alt = this.first[challenger]+1;
    const base = this.first[this.baseline]+1;
    let extra = 0;
    for (const [i,q] of this.cells.entries()) {
      const miss = gate * (q[0]+q[base]);
      for (const [j,r] of this.cells.entries()) {
        const rescue = gate*r[alt];
        const survival = 1-miss*(1-rescue);
        let future = 0;
        for (let day=this.index+1; day<96; day++) future = survival*(1+future);
        extra += w[i]*this.weights[challenger][j]*future*(rescue-gate*q[base]);
      }
    }
    return extra*unit/10;
  }
  private compute() {
    const bids = this.bids();
    const stop = this.select(bids,this.floor);
    const choices = [];
    if ((this.mode === 'duration' || this.mode === 'renew' || this.mode === 'force') && this.used < 2 && this.floor - fee >= -lossLimit) {
      for (const q of this.unresolved) {
        const j = q.stream;
        const split = splitEvidence(this.cells,this.weights[j],q);
        const branch = (bit:boolean) => {
          const updated = bids.slice();
          updated[j] = quoteInspection(this.cells,bit ? split.pass : split.fail,q.role).net;
          const floor = this.floor - fee + (bit ? 0 : unit);
          const choice = this.select(updated,floor);
          const future = this.mode==='duration' && !bit && this.floor+lossLimit<unit &&
            choice!==this.baseline ? this.continuation(split.fail,choice) : 0;
          return {floor,choice,future,increment:updated[choice] - updated[stop]+future};
        };
        const pass = branch(true), fail = branch(false);
        const gain = split.p * pass.increment + (1-split.p) * fail.increment - FILE_INFORMATION_COST;
        choices.push({question:q,p:split.p,pass,fail,gain});
      }
    }
    const k = best(choices.map(x => x.gain));
    const pick = k >= 0 && (this.mode === 'force' || choices[k].gain > tol) ? k : -1;
    const request = {version:'inspection-renewal.v1' as const,mode:this.mode,index:this.index,
      start:this.floor,limit:this.mode === 'free' ? null : lossLimit,used:this.used,remaining:2-this.used,
      posterior:hash(this.weights),baseline:this.baseline,first:this.first.slice(),bids,stop,choices,
      next:pick < 0 ? null : choices[pick].question,
      probabilities:[-1,...choices.keys()].map(j => Number(j === pick))};
    return request;
  }
  accept(w:Answer) {
    const q = this.request?.next;
    if (!q || !w || w.operation !== q.operation || w.revision !== q.revision || typeof w.qualifies !== 'boolean')
      throw Error('unexpected renewal witness');
    if (this.answer) {
      if (!equal(w,this.answer)) throw Error('conflicting renewal witness');
      return;
    }
    const i = this.unresolved.findIndex(x => x.operation === q.operation);
    if (i < 0) throw Error('already released');
    const branch = splitEvidence(this.cells,this.weights[q.stream],q);
    this.answer = structuredClone(w);
    this.weights[q.stream] = w.qualifies ? branch.pass : branch.fail;
    this.floor += (w.qualifies ? 0 : unit) - fee;
    this.used++;
    this.unresolved.splice(i,1);
  }
  admit(coin:number) {
    validateFileActionDraw(coin);
    if (!this.request || (this.request.next && !this.answer) || this.pending) throw Error('unsettled renewal');
    const quotes = this.weights.map((w,j) => quoteInspection(this.cells,w,this.first[j]));
    const bids = quotes.map(x => x.net);
    const proposed = best(bids);
    const selected = this.select(bids,this.floor);
    const arm = (choice:number) => ({first:this.first.slice(),choice});
    // Use the existing one-period bound on this pair. Carry the actual
    // cumulative lower bound across changes of proposal outside that pair.
    const allowance = this.mode === 'free' ? unit : lossLimit + this.floor;
    const guard = new InspectionExposure(arm(this.baseline),arm(proposed),0,allowance);
    const bound = guard.plan(64);
    if (bound.selected.choice !== selected) throw Error('inconsistent authorization');
    const decision = {...arm(selected),probabilities:bids.map((_,j)=>Number(j===selected)),coin};
    const authorization = {baseline:this.baseline,proposed,start:this.floor,reserve:bound.reserve,
      allowed:bound.allowed,used:this.used,expires:this.index+1,posterior:hash(this.weights)};
    const admission = {quotes,decision,authorization};
    this.pending = {admission:structuredClone(admission),guard};
    return admission;
  }
  settle(facts:AllocationFact[]) {
    if (!this.pending || !Array.isArray(facts) || facts.length !== this.first.length)
      throw Error('missing renewal evidence');
    const {guard,admission} = this.pending;
    const selected = admission.decision.choice;
    const samples = Array.from(facts,(f,j)=>inspectionSample(f,this.first[j],selected===j));
    const next = this.weights.map((w,j)=>posterior(this.cells,w,samples[j]));
    const ref = this.baseline;
    const f = facts[ref];
    const ambiguous = selected !== ref && f.draw >= lo && f.draw < hi && !f.hit;
    const q = ambiguous ? question(this.scope,this.streams[ref],this.index,ref,f.chosen) : null;
    const {delta} = guard.settle(guard.plan(64),facts);
    if (q) this.unresolved.push(q);
    this.floor += delta;
    this.weights = next;
    this.pending = this.request = this.answer = undefined;
    return {cursor:++this.index,samples,weights:hash(next),used:this.used,
      bound:{floor:this.floor,delta,unresolved:this.unresolved.map(x=>x.operation)}};
  }
}
