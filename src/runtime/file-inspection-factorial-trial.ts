import { InspectionTrial as History, type AuditProof } from './file-inspection-adaptive.js';
import { DailyInspection, online } from './file-inspection-renewal.js';
import { MatchedInspection, treatments } from './file-inspection-factorial.js';
import type { AllocationFact } from './file-inspection-allocation.js';
import type { InspectionWitness } from './file-inspection-review.js';
import type { DirectionPrior } from './file-paired-direction.js';

export type { AuditProof };
const controls = ['duration','force','limited','free'] as const;
const active = [...treatments,...controls] as const;
export const modes = [...active,'none','myopic','frozen','static','reset','shuffle'] as const;
export type TrialMode = typeof modes[number];

/** Reuse the previous collection and control arms unchanged. The daily
 * controller takes over only after the day-63 posterior has been bound. */
export class InspectionTrial {
  private readonly history: History;
  private daily?: DailyInspection | MatchedInspection;
  private directWeights?: string;
  private cursor = 0;
  private reads = 0;
  private recorded = false;
  private answered = false;
  constructor(prior:DirectionPrior, private readonly mode:TrialMode,
    private readonly streams:string[], private readonly scope:string) {
    if (!modes.includes(mode)) throw Error('unknown renewal mode');
    this.history = new History(prior,active.some(m=>m===mode) ? 'none' :
      mode as ConstructorParameters<typeof History>[1],streams,scope);
    this.streams = streams.slice();
  }
  audit() { return this.history.audit(); }
  confirm(proof:AuditProof,coin:number,authenticate:Parameters<History['confirm']>[2]) {
    const method = online.find(m=>m===this.mode);
    const matched = treatments.find(m=>m===this.mode);
    const spec = this.history.audit();
    this.history.confirm(proof,coin,authenticate);
    this.reads += proof.steps.length;
    if (matched) this.daily = new MatchedInspection(matched,this.scope,this.streams,spec.cells,spec.weights);
    else if (method) this.daily = new DailyInspection(method,this.scope,this.streams,spec.cells,spec.weights);
  }
  active() { return this.daily !== undefined; }
  spent() { return this.reads; }
  offer() {
    if (!this.daily) return null;
    const request = this.daily.offer();
    this.recorded = true;
    return request;
  }
  accept(witness:InspectionWitness) {
    if (!this.recorded || !this.daily) throw Error('missing offer');
    this.daily.accept(witness);
    if (!this.answered) this.reads++;
    this.answered = true;
  }
  plan(orders:number[],coin:number) {
    if (!this.daily) return {...this.history.plan(orders,coin),mode:this.mode,authorization:null};
    if (!this.recorded || !Array.isArray(orders) || orders.length !== this.streams.length ||
        !Array.from(orders).every(v=>v===0)) throw Error('invalid future allocation');
    const {decision,quotes,authorization} = this.daily.admit(coin);
    const selected = decision.choice;
    return {version:this.daily instanceof MatchedInspection?'matched-trial.v1' as const:'daily-trial.v1' as const,index:this.cursor,mode:this.mode,orders:orders.slice(),coin,
      phase:'future' as const,remaining:50-this.reads,quotes,model:authorization.posterior,design:null,
      collection:null,alternatives:quotes.map((_,j)=>j),decision,selected,authorization,
      ordering:decision.first.map(f=>[1-f,f]),readProbabilities:[0,...decision.probabilities]};
  }
  settle(facts:AllocationFact[]) {
    if (!this.daily) {
      const state = this.history.settle(facts);
      this.cursor = state.cursor;
      this.directWeights = state.directWeights;
      this.reads = state.reads;
      return {...state,bound:null};
    }
    const {cursor,samples,weights,bound} = this.daily.settle(facts);
    this.recorded = this.answered = false;
    this.cursor = cursor;
    return {cursor,reads:++this.reads,samples,weights,bound,
      directWeights:this.directWeights!};
  }
}
