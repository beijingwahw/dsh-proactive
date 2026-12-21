// B159 exploratory specialization. Every assignment is made before native dispatch.
import { InspectionLossLimit } from './file-inspection-loss-limit.js';
import { FILE_INFORMATION_COST as price } from './file-change-contract.js';
import { createHash } from 'node:crypto';
import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { withConsensusRegimes } from './file-paired-schedule-prior.js';
import { quoteInspection, selectInspection, type AllocationFact } from './file-inspection-allocation.js';
import type { DirectionPrior } from './file-paired-direction.js';
import { collectInspection, designInspection, inspectionSample, posterior } from './file-inspection-design.js';

export const trialModes = ['design-safe','design-direct'] as const;
export type TrialMode = typeof trialModes[number];
const digest = (v:unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
type Plan = ReturnType<InspectionTrial['plan']>;

/** Use evidence value only for the 16 learning slots. The decision after
 * those slots maximizes immediate rescue net. We keep a common reference
 * history, even when only the paid probe witnesses the reference failure. */
export class InspectionTrial {
  private readonly limit:InspectionLossLimit;
  private direct:number[][];
  private readonly model:string;
  private readonly cells:number[][];
  private memory:number[][];
  private index=0;
  private reads=0;
  private pending?:Plan;

  constructor(prior:DirectionPrior,private readonly mode:TrialMode,private readonly size:number) {
    if (!trialModes.includes(mode)) throw Error('invalid inspection trial mode');
    if (!Number.isSafeInteger(size)||size<1||size>64) throw Error('invalid trial size');
    withConsensusRegimes(prior);
    this.model=digest([prior.corpus,prior.cells]);
    this.cells=structuredClone(prior.cells);
    this.memory=Array.from({length:size},()=>this.cells.map(()=>1/this.cells.length));
    this.direct=structuredClone(this.memory);
    this.limit=new InspectionLossLimit(size,mode==='design-safe'?105:0);
  }

  plan(orders:number[],coin:number) {
    if (this.pending) throw Error('pending inspection trial');
    validateFileActionDraw(coin);
    const i=this.index, phase=i<32?'train':i<48?'collect':'test';
    if (i>=96||!Array.isArray(orders)||orders.length!==this.size||
        !Array.from(orders).every(x=>x===0||i<32&&x===1)) throw Error('invalid trial orders');
    // The direct baseline has no authority to schedule its own probes.
    const reference=this.direct.map((m,j)=>{
      const first=quoteInspection(this.cells,m,orders[j]);
      return i>=32&&first.joint[1]>first.joint[2]+1e-12?quoteInspection(this.cells,m,1):first;
    });
    const direct=reference.map(q=>q.joint);
    const candidates=['none',...reference.map((q,j)=>j+'/s'+q.first)];
    const ordering=reference.map(q=>i<32?[.5,.5]:[1-q.first,q.first]);
    const offset=i<32?0:(i-32)%this.size;
    const quotes=this.memory.map((m,j)=>quoteInspection(this.cells,m,reference[j].first));
    const retain=selectInspection(quotes,offset,0).winner;
    const mask=selectInspection(reference,offset,0).winner;
    const {mode}=this;
    const design=phase==='collect'?designInspection(this.cells,
      this.memory.map((allocation,j)=>({allocation,direct:this.direct[j]})),reference.map(q=>q.first)):null;
    const collection=design?collectInspection(design.map(x=>x.moving),offset,coin):null;
    const decision=phase==='test'?this.limit.plan({
      index:i, first:reference.map(q=>q.first), proposed:retain, baseline:mask,
    }):null;
    const selected=decision?decision.selected:collection?.selected??null;
    const probabilities=decision?.probabilities??collection?.probabilities??candidates.map((_,j)=>Number(j===0));
    const plan={version:'inspection-safe.v1' as const,mode,index:i,phase,model:this.model,orders:orders.slice(),
      ordering,candidates,remaining:64-this.reads,price,
      design,greedy:collection?.greedy??null,direct,quotes,reference,retain,mask,decision,coin,selected,probabilities};
    this.pending=structuredClone(plan);
    return plan;
  }

  settle(facts:AllocationFact[]) {
    const p=this.pending;
    if (!p||!Array.isArray(facts)||facts.length!==this.size) throw Error('missing inspection outcomes');
    const samples=Array.from(facts,(f,j)=>inspectionSample(f,p.reference[j].first,j===p.selected));
    const writing=p.phase==='collect';
    const direct=samples.map(s=>({...s,disclosed:null}));
    const ref=this.direct.map((w,j)=>posterior(this.cells,w,direct[j]));
    const next=this.memory.map((w,j)=>posterior(this.cells,w,writing?samples[j]:direct[j]));
    const account=p.decision?this.limit.settle(p.decision,facts):null;
    this.direct=ref;
    this.memory=next;
    this.pending=undefined;
    this.reads+=Number(p.selected!==null);
    return {cursor:++this.index,reads:this.reads,samples,account,weights:digest(next),directWeights:digest(ref)};
  }
}
