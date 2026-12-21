import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import type { DirectionPrior } from './file-paired-direction.js';
import { InspectionTrial as Collection } from './file-inspection-regret-trial.js';
import { validateFileActionDraw } from './file-action-sampling.js';
import { type AllocationFact, quoteInspection } from './file-inspection-allocation.js';
import { inspectionSample, posterior } from './file-inspection-design.js';
import { methods, FutureInspection, type Question, type ValueSpec } from './file-inspection-value.js';
import { archiveKey } from './file-inspection-transfer.js';
import type { InspectionWitness } from './file-inspection-review.js';

export const modes=[...methods,'myopic','frozen','static','reset','shuffle'] as const;
export type TrialMode=typeof modes[number];
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export type AuditStep={before:ReturnType<FutureInspection['status']>;answer:InspectionWitness};
export type AuditProof={steps:AuditStep[];stop:ReturnType<FutureInspection['status']>;decision:ReturnType<FutureInspection['decide']>};

export class InspectionTrial {
  private readonly collection:Collection;
  private readonly cells:number[][];
  private weights:number[][];
  private direct:number[][];
  private readonly items:Question[]=[];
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
  audit():ValueSpec{
    if(this.index!==64||this.pending||this.proof)throw Error('outside review boundary');
    const method=methods.find(x=>x===this.mode)??'none';
    return structuredClone({method,items:this.items,cells:this.cells,weights:this.weights,budget:2,horizon:32});
  }
  confirm(proof:AuditProof,coin:number,authenticate:(q:Question)=>InspectionWitness){
    const spec=this.audit(),review=new FutureInspection(spec);
    if(!Array.isArray(proof.steps)||proof.steps.length>spec.budget)throw Error('invalid audit length');
    for(const {before,answer} of proof.steps){
      const s=review.status();
      if(!s.next||!equal(before,s)||!equal(answer,authenticate(s.next)))throw Error('unverified audit step');
      review.accept(answer);
    }
    if(!equal(proof.stop,review.status())||!equal(proof.decision,review.decide(coin)))throw Error('wrong audit verdict');
    this.weights=review.posterior();
    this.proof=structuredClone(proof);
    this.reads+=proof.steps.length;
  }

  private prepareControls(){
    if(this.mode==='frozen')this.weights=this.seed!;
    if(this.mode==='static'||this.mode==='reset')this.weights=this.initial();
    if(this.mode==='shuffle'){
      const rotated=this.initial();
      const data=structuredClone(this.collected);
      for(const hit of [false,true]){
        const xs=data.slice(32,48).flat().filter(s=>s.hit===hit&&s.disclosed!==null);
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
    const masses=i>=64?this.weights:this.direct;
    const quotes=collect?.quotes??this.weights.map((w,j)=>{
      const q=quoteInspection(this.cells,masses[j],0).joint;
      return quoteInspection(this.cells,w,Number(q[1]>q[2]+1e-12));
    });
    const peak=Math.max(...quotes.map(q=>q.net));
    const alternatives=i<48?null:quotes.map((_,j)=>j);
    const selected=i<48?collect!.selected:i<64?null:quotes.findIndex(q=>q.net>=peak-1e-10);
    if(i===64&&selected!==this.proof!.decision.choice)throw Error('inconsistent first allocation');
    const plan={version:'adaptive-trial.v1' as const,index:i,mode:this.mode,orders:orders.slice(),coin,
      phase:collect?.phase??(i<64?'review':'future'),remaining:50-this.reads,quotes,
      model:collect?.model??hash([this.direct,this.weights]),design:collect?.design??null,
      collection:collect?.collection??null,alternatives,decision:this.proof?structuredClone(this.proof.decision):null,selected,
      ordering:collect?.ordering??quotes.map(q=>[1-q.first,q.first]),
      readProbabilities:collect?.readProbabilities??[null,...quotes.map((_,j)=>j)].map(j=>Number(j===selected))};
    this.pending=structuredClone(plan);
    return plan;
  }
  private seed?:number[][];
  private readonly collected:ReturnType<typeof inspectionSample>[][]=[];
  settle(facts:AllocationFact[]){
    const p=this.pending,i=this.index;
    if(!p||!Array.isArray(facts)||facts.length!==this.streams.length)throw Error('invalid transfer outcome');
    const samples=Array.from(facts,(f,j)=>inspectionSample(f,p.quotes[j].first,p.selected===j));
    if(i<48){
      this.collection.settle(facts);
      this.direct=this.direct.map((w,j)=>posterior(this.cells,w,{...samples[j],disclosed:null}));
    }
    if(i<64)this.collected.push(structuredClone(samples));
    if(i===48)this.seed=this.weights;
    if(i<64||this.mode==='myopic'||this.mode==='reset'){
      this.weights=this.weights.map((w,j)=>posterior(this.cells,w,samples[j]));
      if(i>=64&&this.mode==='reset')this.weights=this.initial();
    }
    if(i>=48&&i<64){
      facts.forEach(({chosen:role,hit},stream)=>{
        this.items.push({...archiveKey(this.protocol,this.streams[stream],i,1-role),index:i,stream,role,hit});
      });
      if(i===63)this.prepareControls();
    }
    this.reads+=Number(p.selected!==null);
    this.pending=undefined;
    return {cursor:++this.index,reads:this.reads,samples,weights:hash(this.weights),directWeights:hash(this.direct)};
  }
}
