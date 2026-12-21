import { createHash } from 'node:crypto';
import { validateFileActionDraw } from './file-action-sampling.js';
import { type AllocationFact, quoteInspection } from './file-inspection-allocation.js';
import { inspectionSample, posterior } from './file-inspection-design.js';
import { planInspectionWindow } from './file-inspection-window.js';
import { InspectionTrial as History } from './file-inspection-adaptive.js';
import { type DirectionPrior } from './file-paired-direction.js';

export const modes = ['window','myopic','first','second','masked','frozen','static','reset','shuffle','never'] as const;
export type TrialMode = typeof modes[number];
const hash = (v:unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const budget = 32;

/** Reuse B168's training/collection prefix. No archive queries. Starting
 * at day 64 only factual samples from the admitted action enter memory. */
export class InspectionTrial {
  private readonly history:History;
  private readonly cells:number[][];
  private memory:number[][]=[];
  private directDigest='';
  private index=0;
  private reads=0;
  private spent=false;
  private pending?:ReturnType<InspectionTrial['plan']>;

  constructor(prior:DirectionPrior,private readonly mode:TrialMode,
    private readonly streams:string[],scope:string) {
    if (!modes.includes(mode)) throw Error('invalid window policy');
    this.streams=streams.slice();
    this.cells=structuredClone(prior.cells);
    this.history=new History(prior,'none',this.streams,scope);
  }
  private fresh() {
    return this.streams.map(()=>this.cells.map(()=>1/this.cells.length));
  }
  plan(orders:number[],coin:number) {
    validateFileActionDraw(coin);
    const i=this.index,mode=this.mode;
    if (this.pending || i>=96 || !Array.isArray(orders) || orders.length!==this.streams.length ||
        !Array.from(orders).every(x=>x===0 || (i<32 && x===1))) throw Error('invalid window admission');
    const prefix=this.directDigest;
    const remaining=budget-this.reads;
    if (i<64) {
      const h=this.history.plan(orders,coin);
      const plan={...h,version:'window-trial.v1' as const,mode,remaining,prefix,window:null,block:null};
      this.pending=structuredClone(plan);
      return plan;
    }
    const opening=i%2===0;
    const available=!this.spent && mode!=='never' && !(mode==='first'&&!opening || mode==='second'&&opening);
    const horizon=opening && ['window','masked','shuffle'].includes(mode) ? 2 : 1;
    const beliefs=this.memory.map(weights=>({cells:this.cells,weights}));
    const window=planInspectionWindow(beliefs,horizon,available,mode!=='masked',(i-32)%beliefs.length);
    const {selected,actions}=window.candidates[window.chosen];
    const quotes=this.memory.map((weights,j)=>quoteInspection(this.cells,weights,actions[j]%2));
    if (selected!==null && (this.spent || !available || remaining<1)) throw Error('exhausted inspection budget');
    const plan={version:'window-trial.v1' as const,index:i,mode,phase:'future' as const,
      model:hash(this.memory),orders:orders.slice(),coin,remaining,prefix,
      block:{start:i-i%2,expires:i-i%2+2,remaining:Number(!this.spent)},
      window,selected,quotes,ordering:quotes.map(q=>[1-q.first,q.first]),
      readProbabilities:[null,...quotes.map((_,j)=>j)].map(j=>Number(j===selected))};
    this.pending=structuredClone(plan);
    return plan;
  }
  settle(facts:AllocationFact[]) {
    const plan=this.pending;
    if (!plan || !Array.isArray(facts) || facts.length!==this.streams.length) throw Error('missing window outcomes');
    if (this.index<64) {
      const result=this.history.settle(facts);
      this.index=result.cursor;
      this.directDigest=result.directWeights;
      this.reads=result.reads;
      if (this.index===64) {
        this.memory=['static','reset'].includes(this.mode) ? this.fresh() : this.history.audit().weights;
      }
      this.pending=undefined;
      return {...result,weights:this.index===64 ? hash(this.memory) : result.weights,spent:false};
    }
    const samples=Array.from(facts,(f,j)=>inspectionSample(f,plan.quotes[j].first,plan.selected===j));
    const mode=this.mode;
    if (mode!=='frozen' && mode!=='static') {
      const next=this.memory.map((w,j)=>{
        const s=samples[mode==='shuffle' ? (j+samples.length-1)%samples.length : j];
        return posterior(this.cells,w,mode==='masked' ? {...s,disclosed:null} : s);
      });
      this.memory=mode==='reset' ? this.fresh() : next;
    }
    this.spent=this.index%2===0 && plan.selected!==null;
    this.reads+=Number(plan.selected!==null);
    this.pending=undefined;
    return {cursor:++this.index,reads:this.reads,samples,weights:hash(this.memory),
      directWeights:this.directDigest,spent:this.spent};
  }
}
