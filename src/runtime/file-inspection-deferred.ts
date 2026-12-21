import { isDeepStrictEqual as equal } from 'node:util';
import { MatchedInspection } from './file-inspection-factorial.js';
import { validateFileActionDraw } from './file-action-sampling.js';
import type { AllocationFact } from './file-inspection-allocation.js';
import type { InspectionWitness } from './file-inspection-review.js';
import type { Question } from './file-inspection-value.js';

type Use = 'learn'|'both'|'reconcile';
type Past = {coin:number; choice:number; facts:AllocationFact[]};
type Model = MatchedInspection;

/**
 * Wait while both conditional policies and skipping choose the same action.
 * Only for one immutable question, constant fee and no terminal value for
 * information. Virtual branches have no archive handle, journal or authority.
 * The factual branch is always reconstructed from authenticated input.
 */
export class DeferredInspection {
  private readonly build: (mode:Use|'unpaid')=>Model;
  private readonly unpaid: Model;
  private readonly past: Past[]=[];
  private branches?: {pass:Model; fail:Model; question:Question};
  private paid?: Model;
  private confirmed?: InspectionWitness;
  private pending?: {coin:number; choice:number};
  private request?: ReturnType<DeferredInspection['compute']>;

  constructor(private readonly use:Use,scope:string,streams:string[],cells:number[][],weights:number[][]) {
    if (!['learn','both','reconcile'].includes(use)) throw Error('invalid deferred policy');
    const frozen=structuredClone({streams,cells,weights});
    this.build=mode=>new MatchedInspection(mode,scope,frozen.streams,frozen.cells,frozen.weights);
    this.unpaid=this.build('unpaid');
  }

  // Compute the same conditional state as an early disclosure. Each past
  // dispatch is checked before incorporating any of its observations.
  private conditioned(answer:InspectionWitness) {
    const model=this.build(this.use);
    for(const {coin,choice,facts} of this.past) {
      if(model.offer().next)model.accept(answer);
      if(model.admit(coin).decision.choice!==choice)throw Error('changed deferred prefix');
      model.settle(facts);
    }
    if(model.offer().next)model.accept(answer);
    return model;
  }

  private compute() {
    const stop=(this.paid??this.unpaid).offer();
    let next:Question|null=null;
    let alternatives=null;
    if(!this.paid && stop.choices.length) {
      const {question,p}=stop.choices[0];
      if(!this.branches) {
        const {operation,revision}=question;
        const branch=(qualifies:boolean)=>this.conditioned({operation,revision,qualifies});
        this.branches={question,pass:branch(true),fail:branch(false)};
      }
      const branches=this.branches;
      if(!equal(question,branches.question))throw Error('changed deferred question');
      // On the acquisition date offer() is the pre-answer snapshot.
      // Later it contains the settled conditional state.
      const current=branches.pass.offer().choices[0];
      const later=(model:Model)=>{
        const {start:floor,stop:choice,bids}=model.offer();
        return {floor,choice,bids};
      };
      const pass=current?.pass??later(branches.pass);
      const fail=current?.fail??later(branches.fail);
      alternatives={question,p,pass,fail};
      if(pass.choice!==stop.stop||fail.choice!==stop.stop)next=question;
    }
    return {version:'deferred-inspection.v1' as const,use:this.use,index:stop.index,baseline:stop.baseline,
      bids:stop.bids,posterior:stop.posterior,first:stop.first,start:stop.start,limit:stop.limit,
      used:Number(!!this.paid),stop:stop.stop,alternatives,next,
      probabilities:alternatives?[Number(!next),Number(!!next)]:[1]};
  }
  offer() {
    if(this.pending)throw Error('already admitted');
    return structuredClone(this.request??=this.compute());
  }
  accept(answer:InspectionWitness) {
    const q=this.request?.next;
    if(this.pending||!q||!answer||answer.operation!==q.operation||answer.revision!==q.revision||
        typeof answer.qualifies!=='boolean')throw Error('unscheduled disclosure');
    if(this.confirmed){
      if(!equal(answer,this.confirmed))throw Error('conflicting disclosure');
      return;
    }
    if(!equal(Object.keys(answer).sort(),['operation','qualifies','revision']))throw Error('invalid evidence');
    this.paid=this.conditioned(answer);
    this.confirmed=structuredClone(answer);
    this.branches=undefined;
  }
  admit(coin:number) {
    validateFileActionDraw(coin);
    if(!this.request||this.pending||this.request.next&&!this.paid)throw Error('incomplete deferred offer');
    const plan=(this.paid??this.unpaid).admit(coin);
    if(this.branches) {
      for(const branch of [this.branches.pass,this.branches.fail]){
        if(branch.admit(coin).decision.choice!==plan.decision.choice)throw Error('unresolved divergence');
      }
    }
    this.pending={coin,choice:plan.decision.choice};
    return structuredClone(plan);
  }
  settle(facts:AllocationFact[]) {
    if(!this.pending||!this.request)throw Error('missing allocation');
    const out=(this.paid??this.unpaid).settle(facts);
    if(this.branches) {
      this.branches.pass.settle(facts);
      this.branches.fail.settle(facts);
    }
    if(!this.paid)this.past.push({...this.pending,facts:structuredClone(facts)});
    this.pending=this.request=undefined;
    return out;
  }
}
