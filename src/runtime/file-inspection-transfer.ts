import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import type { DirectionPrior } from './file-paired-direction.js';
import { InspectionTrial as Collection } from './file-inspection-regret-trial.js';
import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { type AllocationFact, quoteInspection } from './file-inspection-allocation.js';
import { inspectionSample, posterior } from './file-inspection-design.js';
import { methods, RescueAudit, type RescueQuery, type AuditMethod } from './file-inspection-audit.js';
import { operationId } from './operation-ledger.js';
import type { InspectionWitness } from './file-inspection-review.js';

export const modes=[...methods,'myopic','static','reset','shuffle'] as const;
export type TrialMode=typeof modes[number];
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const low=Math.floor(grid/20),high=Math.floor(19*grid/20);
export const auditBudget=16;
export type AuditStep={before:ReturnType<RescueAudit['status']>;answer:InspectionWitness};
export type AuditProof={steps:AuditStep[];stop:ReturnType<RescueAudit['status']>;decision:ReturnType<RescueAudit['decide']>};

export function archiveKey(protocol:string,stream:string,index:number,role:number){
  if(!/^[a-f0-9]{64}$/.test(protocol)||!/^[a-f0-9]{16}$/.test(stream)||
     !Number.isSafeInteger(index)||index<48||index>=64||(role!==0&&role!==1))throw Error('invalid archive address');
  const revision=hash(['audit-revision.v1',protocol,stream,index,role]);
  return {revision,operation:operationId({tenantId:'paired',instanceId:protocol,occurrence:'archive-config-v1/'+revision})};
}

export class InspectionTrial {
  private readonly collection:Collection;
  private readonly cells:number[][];
  private weights:number[][];
  private direct:number[][];
  private readonly items:RescueQuery[]=[];
  private proof?:AuditProof;
  private index=0;
  private reads=0;
  private pending?:ReturnType<InspectionTrial['plan']>;

  constructor(prior:DirectionPrior,private readonly mode:TrialMode,
    private readonly streams:string[],private readonly protocol:string){
    const n=streams.length;
    if(!modes.includes(mode)||!n||n>8||new Set(streams).size!==n)throw Error('invalid transfer configuration');
    for(const s of streams)archiveKey(protocol,s,48,0);
    this.streams=streams.slice();
    this.collection=new Collection(prior,mode==='shuffle'?'shuffle':'paired',n);
    this.cells=structuredClone(prior.cells);
    this.weights=this.initial();
    this.direct=this.initial();
  }
  private initial(){return this.streams.map(()=>this.cells.map(()=>1/this.cells.length));}
  audit(){
    if(this.index!==64||this.pending||this.proof)throw Error('outside review boundary');
    const method:AuditMethod=methods.includes(this.mode as AuditMethod)?this.mode as AuditMethod:
      this.mode==='static'||this.mode==='reset'?'first':'second';
    return {method,items:structuredClone(this.items),budget:auditBudget};
  }
  confirm(proof:AuditProof,coin:number,authenticate:(q:RescueQuery)=>InspectionWitness){
    const spec=this.audit(),review=new RescueAudit(spec.items,spec.method,spec.budget);
    if(!Array.isArray(proof.steps)||proof.steps.length>spec.budget)throw Error('invalid audit length');
    for(const {before,answer} of proof.steps){
      const s=review.status();
      if(!s.next||!equal(before,s)||!equal(answer,authenticate(s.next)))throw Error('unverified audit step');
      review.accept(answer);
    }
    if(!equal(proof.stop,review.status())||!equal(proof.decision,review.decide(coin)))throw Error('wrong audit verdict');
    this.proof=structuredClone(proof);
    this.reads+=proof.steps.length;
    if(this.mode==='static'||this.mode==='reset')this.weights=this.initial();
    if(this.mode==='shuffle'){
      const rotated=this.initial();
      const data=structuredClone(this.collected);
      for(const hit of [false,true]){
        const xs=data.slice(32).flat().filter(s=>s.hit===hit&&s.disclosed!==null);
        const labels=xs.map(s=>s.disclosed);
        xs.forEach((s,i)=>s.disclosed=labels[(i+1)%xs.length]);
      }
      for(const samples of data)rotated.forEach((w,j)=>rotated[j]=posterior(this.cells,w,samples[j]));
      this.weights=rotated;
    }
  }

  plan(orders:number[],coin:number){
    validateFileActionDraw(coin);
    const i=this.index,n=this.streams.length;
    if(this.pending||i>=96||!Array.isArray(orders)||orders.length!==n||
       !Array.from(orders).every(v=>v===0||(i<32&&v===1)))throw Error('invalid transfer admission');
    if(i>=64&&!this.proof)throw Error('missing audit decision');
    const collect=i<48?this.collection.plan(orders,coin):null;
    const reset=(this.mode==='static'||this.mode==='reset')&&i>=64;
    const masses=reset||this.mode==='myopic'&&i>=64?this.weights:this.direct;
    const quotes=collect?.quotes??this.weights.map((w,j)=>{
      const q=quoteInspection(this.cells,masses[j],0).joint;
      return quoteInspection(this.cells,w,Number(q[1]>q[2]+1e-12));
    });
    const rotation=i<48?0:(i-48)%n;
    const peak=Math.max(...quotes.map(q=>q.net));
    const learned=Array.from({length:n},(_,j)=>(rotation+j)%n).find(j=>quotes[j].net>=peak-1e-10)!;
    const alternatives=i<48?null:[rotation,learned];
    const selected=i<48?collect!.selected:i<64?null:alternatives![this.proof!.decision.choice];
    const plan={version:'transfer-trial.v1' as const,index:i,mode:this.mode,orders:orders.slice(),coin,
      phase:collect?.phase??(i<64?'review':'future'),remaining:64-this.reads,quotes,
      model:collect?.model??hash([this.direct,this.weights]),design:collect?.design??null,
      collection:collect?.collection??null,alternatives,decision:this.proof?structuredClone(this.proof.decision):null,selected,
      ordering:collect?.ordering??quotes.map(q=>[1-q.first,q.first]),
      readProbabilities:collect?.readProbabilities??[null,...quotes.map((_,j)=>j)].map(j=>Number(j===selected))};
    this.pending=structuredClone(plan);
    return plan;
  }
  private readonly collected:ReturnType<typeof inspectionSample>[][]=[];
  settle(facts:AllocationFact[]){
    const p=this.pending,i=this.index;
    if(!p||!Array.isArray(facts)||facts.length!==this.streams.length)throw Error('invalid transfer outcome');
    const samples=Array.from(facts,(f,j)=>inspectionSample(f,p.quotes[j].first,p.selected===j));
    if(i<48){
      this.collection.settle(facts);
      this.collected.push(structuredClone(samples));
      this.direct=this.direct.map((w,j)=>posterior(this.cells,w,{...samples[j],disclosed:null}));
    }
    if(i<48||i>=64&&(this.mode==='myopic'||this.mode==='reset')){
      this.weights=this.weights.map((w,j)=>posterior(this.cells,w,samples[j]));
      if(i>=64&&this.mode==='reset')this.weights=this.initial();
    }
    if(i>=48&&i<64&&p.alternatives![0]!==p.alternatives![1]){
      for(const sign of [-1,1] as const){
        const stream=p.alternatives![Number(sign===1)];
        const f=facts[stream],q=p.quotes[stream];
        if(f.draw<low||f.draw>=high||f.hit)continue;
        this.items.push({...archiveKey(this.protocol,this.streams[stream],i,1-q.first),
          index:i,stream,sign,probability:Math.round(q.conditional*1e6)});
      }
    }
    this.reads+=Number(p.selected!==null);
    this.pending=undefined;
    return {cursor:++this.index,reads:this.reads,samples,weights:hash(this.weights),directWeights:hash(this.direct)};
  }
}
