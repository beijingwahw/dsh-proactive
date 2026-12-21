import { FILE_INFORMATION_COST as price } from './file-change-contract.js';
import { createHash } from 'node:crypto';
import { FILE_ACTION_GRID as grid, fileActionDistribution, validateFileActionDraw } from './file-action-sampling.js';
import { withConsensusRegimes } from './file-paired-schedule-prior.js';
import { quoteInspection, selectInspection, type AllocationFact } from './file-inspection-allocation.js';
import type { DirectionPrior } from './file-paired-direction.js';

export const trialModes = ['mix','mix-shuffle','mix-fixed','mix-random'] as const;
export type TrialMode = typeof trialModes[number];
const roles = ['s0','s1'];
const high = grid * fileActionDistribution(roles,'s0').probabilities.s0;
const low = grid * fileActionDistribution(roles,'s1').probabilities.s0;
const digest = (v:unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const sum = (xs:number[]) => xs.reduce((a,b)=>a+b,0);
type Sample = {role:number;hit:boolean;disclosed:boolean|null};
type Plan = ReturnType<InspectionTrial['plan']>;

type Quote = ReturnType<typeof quoteInspection>;

/** Predictable log-score aggregation. Score the joint event only for a
 * disclosed collection pair. Test redirects always reveal the failed
 * reference, irrespective of which proposal won the behavior lottery. */
function likelihood(q:Quote,s:Sample,pair:boolean) {
  if (pair && s.disclosed!==null) return q.joint[s.disclosed?1+s.role:0];
  return s.hit?q.joint[3]+q.joint[2-s.role]:q.joint[0]+q.joint[1+s.role];
}

/** Two evidence histories per stream. Log-loss protection concerns the
 * observations scored below. It cannot certify a gain on hidden pairs. */
export class InspectionTrial {
  private weights:[number,number][];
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
    this.weights=Array.from({length:size},()=>[.5,.5]);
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
    const weights=structuredClone(this.weights);
    const mixture=this.memory.map((mass,j)=>{
      const [a,b]=weights[j];
      const pooled=mass.map((x,k)=>a*x+b*this.direct[j][k]);
      return quoteInspection(this.cells,pooled,reference[j].first);
    });
    const retain=selectInspection(quotes,offset,0).winner;
    const mask=selectInspection(reference,offset,0).winner;
    const proposal=selectInspection(mixture,offset,0).winner;
    const {mode}=this;
    const lottery=phase==='test'&&mode==='mix-random'&&proposal!==mask;
    const selected=phase==='train'?null:phase==='collect'?offset:lottery&&coin>=grid/2?mask:proposal;
    const arm=(j:number|null)=>j===null?0:j+1;
    const probabilities=candidates.map((_,k)=>lottery?
      Number(k===arm(proposal)||k===arm(mask))/2:Number(k===arm(selected)));
    const plan={version:'inspection-mixture.v1' as const,mode,index:i,phase,model:this.model,orders:orders.slice(),
      ordering,candidates,remaining:64-this.reads,price,
      direct,quotes,reference,retain,mask,weights,mixture,proposal,lottery,coin,selected,probabilities};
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
    const writing=p.phase==='collect';
    const weights=this.weights.map(([a,b],j):[number,number]=>{
      if (this.mode==='mix-fixed'||p.phase==='train') return [a,b];
      const x=a*likelihood(p.quotes[j],samples[j],writing);
      const y=b*likelihood(p.reference[j],samples[j],writing);
      if (!(x>0&&y>0)) throw Error('invalid mixture evidence');
      return [x/(x+y),y/(x+y)];
    });
    const revise=(values:number[][],extra:boolean)=>values.map((mass,j)=>{
      const s=samples[extra&&this.mode==='mix-shuffle'&&p.phase==='collect'?(j+1)%this.size:j];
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
    this.weights=weights;
    this.direct=ref;
    this.memory=next;
    this.pending=undefined;
    this.reads+=Number(p.selected!==null);
    return {cursor:++this.index,reads:this.reads,samples,mixtureWeights:structuredClone(weights),
      weights:digest(next),directWeights:digest(ref)};
  }
}
