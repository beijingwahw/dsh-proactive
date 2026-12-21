import { FILE_INFORMATION_COST as price } from './file-change-contract.js';
import { createHash } from 'node:crypto';
import { FILE_ACTION_GRID as grid, fileActionDistribution, validateFileActionDraw } from './file-action-sampling.js';
import { withConsensusRegimes } from './file-paired-schedule-prior.js';
import { quoteInspection, selectInspection, type AllocationFact } from './file-inspection-allocation.js';
import type { DirectionPrior } from './file-paired-direction.js';

export const trialModes = ['randomized','retain','mask','free','frozen','reset','static','shuffle','round','continuous'] as const;
export type TrialMode = typeof trialModes[number];
const roles = ['s0','s1'];
const high = grid * fileActionDistribution(roles,'s0').probabilities.s0;
const low = grid * fileActionDistribution(roles,'s1').probabilities.s0;
const digest = (v:unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const sum = (xs:number[]) => xs.reduce((a,b)=>a+b,0);
type Sample = {role:number;hit:boolean;disclosed:boolean|null};
type Plan = ReturnType<InspectionTrial['plan']>;

/** One real inspection slot. For the last 48 rounds both prices use the same
 * new direct outcomes. Their only difference is the earlier paid evidence.
 * The decision coin is independent of the dispatch draw on each stream. */
export class InspectionTrial {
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
    const fixed=phase==='train'||mode==='free'?null:phase==='collect'||mode==='round'?offset:
      mode==='mask'||mode==='frozen'||mode==='reset'||mode==='static'?mask:retain;
    const lottery=phase==='test'&&mode==='randomized'&&retain!==mask;
    const selected=lottery&&coin>=grid/2?mask:fixed;
    const arm=(j:number|null)=>j===null?0:j+1;
    const probabilities=candidates.map((_,k)=>lottery?
      Number(k===arm(retain)||k===arm(mask))/2:Number(k===arm(selected)));
    const plan={version:'inspection-trial.v1' as const,mode,index:i,phase,model:this.model,orders:orders.slice(),
      ordering,candidates,remaining:64-this.reads,price,
      direct,quotes,reference,retain,mask,lottery,coin,selected,probabilities};
    this.pending=structuredClone(plan);
    return plan;
  }

  settle(facts:AllocationFact[]) {
    const p=this.pending;
    if (!p||!Array.isArray(facts)||facts.length!==this.size) throw Error('missing inspection outcomes');
    const samples:Sample[]=Array.from(facts,(f,j)=>{
      const {draw,inspected,chosen,hit}=f;
      validateFileActionDraw(draw);
      const first=p.quotes[j].first;
      const role=first^Number(draw>=high);
      if (typeof hit!=='boolean'||(p.selected===j?typeof inspected!=='boolean':inspected!==null)||
          chosen!==(first^Number(draw>=(inspected===false?low:high)))||
          (chosen===first&&inspected!==null&&hit!==inspected)) throw Error('unverified trial outcome');
      return {role,hit:chosen===role?hit:false,disclosed:chosen===role?null:hit};
    });
    const writing=p.phase==='collect'||this.mode==='continuous';
    const revise=(values:number[][],extra:boolean)=>values.map((mass,j)=>{
      if (this.mode==='static'||this.mode==='frozen'&&p.index>=32) return mass;
      const s=samples[extra&&this.mode==='shuffle'&&p.phase==='collect'?(j+1)%this.size:j];
      const weights=mass.map((w,k)=>{
        const q=this.cells[k];
        if (extra&&writing&&s.disclosed!==null) return w*q[s.disclosed?1+s.role:0];
        return w*(s.hit?q[3]+q[2-s.role]:q[0]+q[1+s.role]);
      });
      const z=sum(weights);
      if (!(z>0)) throw Error('unsupported inspection outcome');
      return weights.map(w=>w/z);
    });
    // A failed reference is observed by the probe on every redirect.
    // No counterfactual success is ever credited as an actual goal.
    const ref=revise(this.direct,false);
    const next=revise(this.memory,true);
    if (this.mode==='reset') {
      for (const w of [...ref,...next]) w.fill(1/this.cells.length);
    }
    this.direct=ref;
    this.memory=next;
    this.pending=undefined;
    this.reads+=Number(p.selected!==null);
    return {cursor:++this.index,reads:this.reads,samples,weights:digest(next),directWeights:digest(ref)};
  }
}
