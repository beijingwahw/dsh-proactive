import { FILE_INFORMATION_COST as price } from './file-change-contract.js';
import { createHash } from 'node:crypto';
import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { withConsensusRegimes } from './file-paired-schedule-prior.js';
import { quoteInspection, selectInspection, type AllocationFact } from './file-inspection-allocation.js';
import type { DirectionPrior } from './file-paired-direction.js';
import { collectInspection, designInspection, inspectionSample, posterior } from './file-inspection-design.js';

import { InspectionLossLimit } from './file-inspection-loss-limit.js';

export const trialModes = ['expiry','expiry-random','expiry-mask','expiry-single','expiry-clock','expiry-ttl',
  'expiry-early','expiry-limit','expiry-always','expiry-shuffle'] as const;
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

type Quote=ReturnType<typeof quoteInspection>;

/** Evidence for one of the two fixed predictive rules. Selecting a probe
 * conveys no extra evidence conditional on the frozen decision and draws. */
export function observedLikelihood(q:number[], sample:Sample) {
  const {role,hit,disclosed}=sample;
  if (disclosed!==null) {
    const z=(2-role)*Number(hit)+(1+role)*Number(disclosed);
    return q[z];
  }
  return hit?q[3]+q[2-role]:q[0]+q[1+role];
}

// One-way transition from paired to direct. The change point belongs to
// the predictive rule, not the external site. A surviving rule can regain
// posterior mass when an observation favors it, including after a surprise.
export function nextSurvival(before:number,paired:number,direct:number){
  if (![before,paired,direct].every(x=>Number.isFinite(x)&&x>=0&&x<=1)||!paired||!direct)
    throw Error('invalid survival evidence');
  const numerator=before*paired;
  return (15/16)*numerator/(numerator+(1-before)*direct);
}

function forecast(cells:number[][],paired:number[][],direct:number[][],first:Quote[],alpha:number[]) {
  return paired.map((mass,j)=>quoteInspection(cells,
    mass.map((v,k)=>alpha[j]*v+(1-alpha[j])*direct[j][k]),first[j].first));
}

/** Test-phase evidence is either the common reference observation, or the
 * verified pair on a read guaranteed under both proposals before dispatch.
 * The posterior and all future proposals are thus invariant to test coins. */
export class InspectionTrial {
  private initial?:number[][];
  private history:Sample[][]=[];
  private direct:number[][];
  private survival:number[];
  private disagreements=0;
  private readonly limit:InspectionLossLimit;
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
    this.survival=Array(size).fill(1);
    this.limit=new InspectionLossLimit(size,105);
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
    const paired=this.memory.map((m,j)=>quoteInspection(this.cells,m,reference[j].first));
    const raw=selectInspection(paired,offset,0).winner;
    const mask=selectInspection(reference,offset,0).winner;
    const {mode}=this;
    const design=phase==='collect'?designInspection(this.cells,
      this.memory.map((allocation,j)=>({allocation,direct:this.direct[j]})),reference.map(q=>q.first)):null;
    const collection=design?collectInspection(design.map(x=>x.moving),offset,coin):null;
    const limit=phase==='test'&&mode==='expiry-limit'?this.limit.plan({
      index:i,first:reference.map(q=>q.first),proposed:raw,baseline:mask,
    }):null;
    const survival=this.survival.slice();
    const alpha=survival.map(prob=>{
      if (phase!=='test') return 1;
      switch(mode) {
        case 'expiry-clock':return (15/16)**(i-48);
        case 'expiry-ttl':return Number(i<64);
        case 'expiry-early':return Number(this.disagreements<8);
        case 'expiry-always':return 1;
        case 'expiry-limit':return Number(limit!.selected===raw);
        default:return prob;
      }
    });
    const quotes=forecast(this.cells,this.memory,this.direct,reference,alpha);
    const retain=selectInspection(quotes,offset,0).winner;
    const lottery=phase==='test'&&mode==='expiry-random'&&retain!==mask;
    const selected=phase==='train'?null:phase==='collect'?collection!.selected:
      mode==='expiry-mask'||(lottery&&coin>=grid/2)?mask:retain;
    if (limit&&limit.selected!==selected) throw Error('inconsistent limited allocation');
    const arm=(j:number|null)=>j===null?0:j+1;
    const probabilities=collection?.probabilities??candidates.map((_,k)=>lottery?
      Number(k===arm(retain)||k===arm(mask))/2:Number(k===arm(selected)));
    const plan={version:'inspection-expiry.v1' as const,mode,index:i,phase,model:this.model,orders:orders.slice(),
      ordering,candidates,remaining:64-this.reads,price,
      paired,raw,limit,survival,alpha,disagreements:this.disagreements,
      design,greedy:collection?.greedy??null,direct,quotes,reference,retain,mask,lottery,coin,selected,probabilities};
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
    let next=this.memory.map((w,j)=>posterior(this.cells,w,writing?samples[j]:direct[j]));
    if (this.mode==='expiry-shuffle'&&p.phase==='collect') {
      if (p.index===32) this.initial=this.memory;
      this.history.push(structuredClone(samples));
      if (p.index===47) next=shuffle(this.cells,this.initial!,this.history);
    }
    const shared=p.phase==='test'&&p.retain===p.mask&&this.mode!=='expiry-single'?p.mask:null;
    const updates=p.phase==='test'?samples.map((sample,j)=>{
      const visible=j===shared?sample:direct[j];
      const paired=observedLikelihood(p.paired[j].joint,visible);
      const baseline=observedLikelihood(p.reference[j].joint,visible);
      return {joint:visible.disclosed!==null,paired,baseline,
        after:nextSurvival(p.survival[j],paired,baseline)};
    }):null;
    const account=p.limit?this.limit.settle(p.limit,facts):null;
    if(updates) {
      this.survival=updates.map(x=>x.after);
      if(p.raw!==p.mask)this.disagreements++;
    }
    this.direct=ref;
    this.memory=next;
    this.pending=undefined;
    this.reads+=Number(p.selected!==null);
    return {cursor:++this.index,reads:this.reads,samples,updates,account,weights:digest(next),directWeights:digest(ref)};
  }
}
