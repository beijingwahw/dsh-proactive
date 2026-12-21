import { isDeepStrictEqual as equal } from 'node:util';
import { MatchedInspection, type MatchedOffer } from './file-inspection-factorial.js';
import { FILE_INFORMATION_COST } from './file-change-contract.js';
import type { AllocationFact } from './file-inspection-allocation.js';
import type { InspectionWitness } from './file-inspection-review.js';
import { certifyOption } from './file-inspection-option.js';

type Use = 'learn'|'both'|'reconcile';

// Quotes already include today's mandatory inspection, in work credits.
// Risk floors use tenths. They limit the feasible choices only.
function price({p,pass,fail,stop,bids}: MatchedOffer) {
  const point = (action:number, values:number[]) =>
    ({action, lower:values[action], upper:values[action]});
  return certifyOption({
    probability:p, current:point(stop,bids), pass:point(pass.choice,pass.bids),
    fail:point(fail.choice,fail.bids), queryCost:FILE_INFORMATION_COST,
    waitCost:0, reserveCost:0,
  });
}

/** Score the conditional choices at today's factual posterior. A declined
 * purchase changes neither history nor the set of unresolved revisions. */
export class OptionInspection {
  private readonly model: MatchedInspection;
  private request?: ReturnType<OptionInspection['compute']>;
  private pending=false;

  constructor(private readonly use:Use,scope:string,streams:string[],cells:number[][],weights:number[][]) {
    if (!['learn','both','reconcile'].includes(use)) throw Error('invalid deferred policy');
    this.model=new MatchedInspection(use,scope,streams,cells,weights,
      offer=>price(offer).decision==='query-now');
  }
  private compute() {
    const {index,baseline,bids,posterior,first,start,limit,used,stop,choices,next,probabilities}=this.model.offer();
    const item=choices[0];
    const alternatives=item ? {...item,certificate:price({...item,stop,bids}),
      unit:'work-credit' as const,queryCost:FILE_INFORMATION_COST,waitCost:0,reserveCost:0} : null;
    return {version:'deferred-inspection.v2' as const,use:this.use,index,baseline,bids,posterior,
      first,start,limit,used,stop,alternatives,next,probabilities};
  }
  offer() {
    if(this.pending) throw Error('already admitted');
    return structuredClone(this.request??=this.compute());
  }
  accept(answer:InspectionWitness) {
    if(this.pending || !this.request?.next || !answer ||
       !equal(Object.keys(answer).sort(),['operation','qualifies','revision'])) throw Error('unscheduled disclosure');
    this.model.accept(answer);
  }
  admit(coin:number) {
    if(!this.request || this.pending) throw Error('incomplete deferred offer');
    const plan=this.model.admit(coin);
    this.pending=true;
    if (!plan.authorization.used) plan.authorization.use={release:false,update:false};
    return plan;
  }
  settle(facts:AllocationFact[]) {
    if(!this.pending) throw Error('missing allocation');
    const result=this.model.settle(facts);
    this.pending=false;
    this.request=undefined;
    return result;
  }
}
