import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { operationId } from './operation-ledger.js';
import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT as goal } from './file-change-contract.js';
import { quoteInspection, type AllocationFact } from './file-inspection-allocation.js';
import { inspectionSample, posterior } from './file-inspection-design.js';
import { InspectionExposure } from './file-inspection-exposure.js';
import { lossLimit } from './file-inspection-renewal.js';
import { splitEvidence, type Question } from './file-inspection-value.js';
import type { InspectionWitness } from './file-inspection-review.js';

const hash = (x:unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const fee = 10 * FILE_INFORMATION_COST;
const unit = 10 * (goal.benefit + goal.failedGoal);
const lo = Math.floor(grid / 20), hi = Math.floor(19 * grid / 20);
const best = (bids:number[]) => bids.findIndex(x=>x>=Math.max(...bids)-1e-10);
export const treatments = ['reconcile','learn','both','masked','unpaid','passive'] as const;
export type Treatment = typeof treatments[number];
type Use = {release:boolean; update:boolean};
type Branch = {floor:number; choice:number; bids:number[]};
export type MatchedOffer = {
  p:number; pass:Branch; fail:Branch; stop:number; bids:number[];
};

function identity(scope:string,stream:string,q:Pick<Question,'role'|'index'>) {
  const revision = hash(['renewal-revision.v1',scope,stream,q.index,1-q.role]);
  return {revision,operation:operationId({tenantId:'paired',instanceId:scope,occurrence:'archive-config-v1/'+revision})};
}

/** One fixed acquisition, then independent use of the verified answer for
 * past accounting and forward prediction. The direct dispatch is observable
 * under either inspection assignment. Never condition learning on extra
 * treatment-dependent labels from subsequent inspections. */
export class MatchedInspection {
  private day=64;
  private floor=0;
  private readonly use:Use;
  private weights:number[][];
  private readonly first:number[];
  private readonly baseline:number;
  private readonly unresolved:Question[]=[];
  private receipt?:InspectionWitness;
  private request?:ReturnType<MatchedInspection['compute']>;
  private pending?:{choice:number; guard:InspectionExposure};
  constructor(private readonly mode:Treatment,private readonly scope:string,private readonly streams:string[],
    private readonly cells:number[][],weights:number[][],
    private readonly purchase?: (offer:MatchedOffer)=>boolean) {
    if (!treatments.includes(mode)||typeof scope!=='string'||!/^[a-f0-9]{64}$/.test(scope)||
        !Array.isArray(streams)||!streams.length||streams.length>8||new Set(streams).size!==streams.length||
        !Array.from(streams).every(s=>typeof s==='string'&&/^[a-f0-9]{16}$/.test(s))||
        !Array.isArray(weights)||weights.length!==streams.length) throw Error('invalid matched trial');
    this.cells=structuredClone(cells);
    this.weights=structuredClone(weights);
    this.streams=streams.slice();
    this.first=Array.from(weights,w=>{
      const q=quoteInspection(cells,w,0).joint;
      return Number(q[1]>q[2]+1e-12);
    });
    this.baseline=best(this.bids());
    this.use={release:mode==='reconcile'||mode==='both',update:mode==='learn'||mode==='both'};
  }
  private bids() {
    return this.weights.map((w,j)=>quoteInspection(this.cells,w,this.first[j]).net);
  }
  private choose(bids:number[],floor:number) {
    const trial=this.mode!=='passive' && this.day<68 && !this.receipt && !this.unresolved.length && bids.length>1;
    const proposed=best(trial ? bids.map((v,j)=>j===this.baseline?-Infinity:v) : bids);
    const selected=floor+lossLimit>=unit?proposed:this.baseline;
    return {trial,proposed,selected};
  }
  private compute() {
    const bids=this.bids();
    const stop=this.choose(bids,this.floor).selected;
    const q=this.unresolved[0];
    const eligible=!!q && !this.receipt && this.floor-fee>=-lossLimit;
    const choices=[];
    if (eligible) {
      const j=q.stream;
      const split=splitEvidence(this.cells,this.weights[j],q);
      const branch=(bit:boolean)=>{
        const future=bids.slice();
        if(this.use.update)future[j]=quoteInspection(this.cells,bit?split.pass:split.fail,q.role).net;
        const floor=this.floor-fee+(!bit&&this.use.release?unit:0);
        return {floor,choice:this.choose(future,floor).selected,bids:future};
      };
      choices.push({question:q,p:split.p,pass:branch(true),fail:branch(false)});
    }
    // A gate can only decline an eligible purchase. It cannot select a
    // dispatch, override the exposure guard or introduce an arbitrary witness.
    const buy=eligible && this.mode!=='unpaid' && this.mode!=='passive' &&
      (!this.purchase || this.purchase(structuredClone({...choices[0],stop,bids}))===true);
    return {version:'matched-receipt.v1' as const,mode:this.mode,index:this.day,start:this.floor,limit:lossLimit,
      used:Number(!!this.receipt),remaining:Number(!this.receipt),posterior:hash(this.weights),
      baseline:this.baseline,first:this.first.slice(),bids,stop,choices,use:{...this.use},
      next:buy?q:null,probabilities:eligible?[Number(!buy),Number(buy)]:[1]};
  }
  offer() {
    if(this.day>=96)throw Error('completed matched trial');
    return structuredClone(this.request??=this.compute());
  }
  accept(w:InspectionWitness) {
    const q=this.request?.next;
    if(!q||!w||w.operation!==q.operation||w.revision!==q.revision||typeof w.qualifies!=='boolean')
      throw Error('unbound matched receipt');
    if(this.receipt) {
      if(!equal(w,this.receipt))throw Error('conflicting matched receipt');
      return;
    }
    if(!equal(this.unresolved[0],q)||q.index>=this.day)throw Error('invalid disclosure order');
    const branch=splitEvidence(this.cells,this.weights[q.stream],q);
    this.receipt=structuredClone(w);
    if(this.use.update)this.weights[q.stream]=w.qualifies?branch.pass:branch.fail;
    this.floor+=(!w.qualifies&&this.use.release?unit:0)-fee;
    this.unresolved.shift();
  }
  admit(coin:number) {
    validateFileActionDraw(coin);
    if(!this.request||this.pending||(this.request.next&&!this.receipt))throw Error('incomplete matched offer');
    const quotes=this.weights.map((w,j)=>quoteInspection(this.cells,w,this.first[j]));
    const {trial,proposed,selected}=this.choose(quotes.map(q=>q.net),this.floor);
    const arm=(choice:number)=>({choice,first:this.first.slice()});
    const guard=new InspectionExposure(arm(this.baseline),arm(proposed),0,lossLimit+this.floor);
    const bound=guard.plan(64);
    if(bound.selected.choice!==selected)throw Error('inconsistent matched exposure');
    this.pending={choice:selected,guard};
    const decision={...arm(selected),probabilities:quotes.map((_,j)=>Number(j===selected)),coin};
    const authorization={baseline:this.baseline,proposed,start:this.floor,reserve:bound.reserve,allowed:bound.allowed,
      used:Number(!!this.receipt),expires:this.day+1,posterior:hash(this.weights),trial,use:{...this.use}};
    return {quotes,decision,authorization};
  }
  settle(facts:AllocationFact[]) {
    if(!this.pending||!Array.isArray(facts)||facts.length!==this.first.length)throw Error('missing matched facts');
    const {choice,guard}=this.pending;
    const samples=Array.from(facts,(f,j)=>inspectionSample(f,this.first[j],choice===j));
    const next=this.weights.map((w,j)=>posterior(this.cells,w,{...samples[j],disclosed:null}));
    const f=facts[this.baseline];
    const ambiguous=choice!==this.baseline && f.draw>=lo && f.draw<hi && !f.hit;
    const {delta}=guard.settle(guard.plan(64),facts);
    if(ambiguous){
      const q={stream:this.baseline,index:this.day,role:f.chosen,hit:false};
      this.unresolved.push({...identity(this.scope,this.streams[q.stream],q),...q});
    }
    this.floor+=delta;
    this.weights=next;
    this.pending=this.request=undefined;
    return {cursor:++this.day,samples,weights:hash(next),used:Number(!!this.receipt),
      bound:{floor:this.floor,delta,unresolved:this.unresolved.map(q=>q.operation)}};
  }
}
