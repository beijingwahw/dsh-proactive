import { createHash } from 'node:crypto';
import { validateFileActionDraw } from './file-action-sampling.js';
import { type AllocationFact } from './file-inspection-allocation.js';
import { inspectionSample } from './file-inspection-design.js';
import { InspectionTrial as History } from './file-inspection-adaptive.js';
import { planTransition, TransitionMemory } from './file-inspection-transition.js';
import { type DirectionPrior } from './file-paired-direction.js';

export type TransitionPrior = DirectionPrior & { chains:number[][][] };
export const modes=['temporal','iid','myopic','masked','frozen','reset','static','shuffle','never'] as const;
export type TrialMode=typeof modes[number];
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');

/** Same action history through day 63. The temporal and iid predictors
 * condition on the same training evidence, including any paid disclosures. */
export class InspectionTrial {
  private readonly history:History;
  private readonly models:TransitionMemory[];
  private index=0;
  private reads=0;
  private spent=false;
  private prefix='';
  private pending?:ReturnType<InspectionTrial['plan']>;

  constructor(prior:TransitionPrior,private readonly mode:TrialMode,streams:string[],scope:string) {
    if(!modes.includes(mode))throw Error('unknown transition policy');
    this.history=new History(prior,'none',streams.slice(),scope);
    this.models=streams.map(()=>new TransitionMemory(prior.cells,prior.chains,mode==='iid'));
  }

  private digest() { return hash(this.models.map(x=>x.snapshot())); }

  plan(orders:number[],coin:number) {
    validateFileActionDraw(coin);
    const i=this.index, mode=this.mode, n=this.models.length;
    if(this.pending || i>=96 || !Array.isArray(orders) || orders.length!==n ||
        !Array.from(orders).every(x=>x===0 || (i<32 && x===1))) throw Error('invalid transition admission');
    const common={version:'transition-trial.v1' as const,mode,remaining:32-this.reads,prefix:this.prefix};
    if(i<64) {
      const plan={...this.history.plan(orders,coin),...common,window:null,block:null};
      this.pending=structuredClone(plan);
      return plan;
    }
    const opening=i%2===0, available=!this.spent && mode!=='never';
    const horizon=opening && ['temporal','iid','masked','shuffle'].includes(mode)?2:1;
    const window=planTransition(this.models.map(x=>x.project()),horizon,available,mode!=='masked',(i-32)%n);
    const {selected,actions}=window.candidates[window.chosen];
    if(selected!==null && (!available || common.remaining<1))throw Error('read budget exhausted');
    const quotes=window.forecasts.map((joint,j)=>({first:actions[j]%2,joint}));
    const plan={...common,index:i,phase:'future' as const,orders:orders.slice(),coin,model:this.digest(),
      block:{start:i-i%2,expires:i-i%2+2,remaining:Number(!this.spent)},window,selected,quotes,
      ordering:quotes.map(q=>[1-q.first,q.first]),
      readProbabilities:[null,...quotes.map((_,j)=>j)].map(j=>Number(j===selected))};
    this.pending=structuredClone(plan);
    return plan;
  }

  settle(facts:AllocationFact[]) {
    const p=this.pending,i=this.index,n=this.models.length;
    if(!p || !Array.isArray(facts) || facts.length!==n)throw Error('missing transition outcomes');
    const samples=Array.from(facts,(f,j)=>inspectionSample(f,p.quotes[j].first,p.selected===j));
    if(i<64)this.prefix=this.history.settle(facts).directWeights;
    const mode=this.mode;
    if(i<64 || (mode!=='frozen' && mode!=='static')) {
      this.models.forEach((model,j)=>{
        const s=samples[i>=64 && mode==='shuffle'?(j+n-1)%n:j];
        model.advance(i>=64 && mode==='masked'?{...s,disclosed:null}:s);
        if(i===63 && mode==='static' || i>=63 && mode==='reset')model.reset();
      });
    }
    this.spent=i>=64 && i%2===0 && p.selected!==null;
    this.reads+=Number(p.selected!==null);
    this.pending=undefined;
    return {cursor:++this.index,reads:this.reads,spent:this.spent,samples,
      weights:this.digest(),directWeights:this.prefix};
  }
}
