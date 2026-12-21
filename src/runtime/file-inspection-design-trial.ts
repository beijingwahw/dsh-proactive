import { FILE_INFORMATION_COST as price } from './file-change-contract.js';
import { createHash } from 'node:crypto';
import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { withConsensusRegimes } from './file-paired-schedule-prior.js';
import { quoteInspection, selectInspection, type AllocationFact } from './file-inspection-allocation.js';
import type { DirectionPrior } from './file-paired-direction.js';
import { collectInspection, designInspection, inspectionSample, posterior } from './file-inspection-design.js';

export const trialModes = ['design','design-random','design-mask','design-shuffle','design-fixed','design-now','design-round','design-continuous'] as const;
export type TrialMode = typeof trialModes[number];
const digest = (v:unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
type Sample = {role:number;hit:boolean;disclosed:boolean|null};
type Plan = ReturnType<InspectionTrial['plan']>;

// At test time, only the extra collection labels are permuted. Leave the
// entire direct history, paid locations and all decisions before test intact.
function shuffle(rows:number[][], initial:number[][], history:Sample[][]) {
  const events=structuredClone(history);
  for(const hit of [true,false]) {
    const disclosed=events.flat().filter(s=>s.hit===hit&&s.disclosed!==null);
    const labels=disclosed.map(s=>s.disclosed);
    disclosed.forEach((s,j)=>{s.disclosed=labels[(j+1)%labels.length];});
  }
  return events.reduce((states,day)=>states.map((w,j)=>posterior(rows,w,day[j])),initial);
}

/** Use evidence value only for the 16 learning slots. The decision after
 * those slots maximizes immediate rescue net. We keep a common reference
 * history, even when only the paid probe witnesses the reference failure. */
export class InspectionTrial {
  private initial?:number[][];
  private history:Sample[][]=[];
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
    const criterion=mode==='design-now'?'now':mode==='design-fixed'?'fixed':'moving';
    const collection=design&&mode!=='design-round'?collectInspection(design.map(x=>x[criterion]),offset,coin):null;
    const lottery=phase==='test'&&mode==='design-random'&&retain!==mask;
    const selected=phase==='train'?null:phase==='collect'?collection?.selected??offset:
      mode==='design-mask'||(lottery&&coin>=grid/2)?mask:retain;
    const arm=(j:number|null)=>j===null?0:j+1;
    const probabilities=collection?.probabilities??candidates.map((_,k)=>lottery?
      Number(k===arm(retain)||k===arm(mask))/2:Number(k===arm(selected)));
    const plan={version:'inspection-design.v1' as const,mode,index:i,phase,model:this.model,orders:orders.slice(),
      ordering,candidates,remaining:64-this.reads,price,
      design,greedy:collection?.greedy??null,direct,quotes,reference,retain,mask,lottery,coin,selected,probabilities};
    this.pending=structuredClone(plan);
    return plan;
  }

  settle(facts:AllocationFact[]) {
    const p=this.pending;
    if (!p||!Array.isArray(facts)||facts.length!==this.size) throw Error('missing inspection outcomes');
    const samples=Array.from(facts,(f,j)=>inspectionSample(f,p.reference[j].first,j===p.selected));
    const writing=p.phase==='collect'||this.mode==='design-continuous';
    const direct=samples.map(s=>({...s,disclosed:null}));
    const ref=this.direct.map((w,j)=>posterior(this.cells,w,direct[j]));
    let next=this.memory.map((w,j)=>posterior(this.cells,w,writing?samples[j]:direct[j]));
    if (this.mode==='design-shuffle'&&p.phase==='collect') {
      if (p.index===32) this.initial=this.memory;
      this.history.push(structuredClone(samples));
      if (p.index===47) next=shuffle(this.cells,this.initial!,this.history);
    }
    this.direct=ref;
    this.memory=next;
    this.pending=undefined;
    this.reads+=Number(p.selected!==null);
    return {cursor:++this.index,reads:this.reads,samples,weights:digest(next),directWeights:digest(ref)};
  }
}
