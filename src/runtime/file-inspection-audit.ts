import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT } from './file-change-contract.js';
import type { InspectionWitness } from './file-inspection-review.js';

const unit=VALID_CONFIG_CHANGE_CONTRACT.benefit+VALID_CONFIG_CHANGE_CONTRACT.failedGoal;
export const methods=['adaptive','one','complete','none','first','second'] as const;
export type AuditMethod=typeof methods[number];
export type RescueQuery=Pick<InspectionWitness,'operation'|'revision'> & {
  index:number; stream:number; sign:1|-1;
  // Conditional probability of rescuing a missed dispatch. Only used to
  // order queries of equal minimax value, never to impute missing labels.
  probability:number;
};

function terminal(lo:number,hi:number){
  if(hi<=0)return {loss:0,cells:0};
  if(lo>=0)return {loss:0,cells:grid};
  // Both endpoints are in hits. Compare floor and ceil exactly (at most
  // 32 distinct unit shifts), including the final randomization grid.
  const a=BigInt(-lo),b=BigInt(hi),g=BigInt(grid);
  const k=g*b/(a+b);
  const loss=(v:bigint)=>a*v>b*(g-v)?a*v:b*(g-v);
  const cells=loss(k)<=loss(k+1n)?k:k+1n;
  return {loss:Number(loss(cells))/grid*unit,cells:Number(cells)};
}

/** Fixed historical contrast only. A successful query resolves one
 * distinct, unit-size term. No independence of outcomes is required.
 * Deterministic queries, randomized terminal decision. The opponent may
 * choose any feasible bit at each step. Exact in this decision class. */
export function planAudit(lower:number,upper:number,remaining:number,price=FILE_INFORMATION_COST){
  if(![lower,upper,remaining].every(Number.isSafeInteger)||lower>upper||lower< -32||upper>32||
     upper-lower>32||remaining<0||remaining>32||!Number.isFinite(price)||price<0||price>128)
    throw Error('invalid review state');
  const memo=new Map<string,number>();
  function optimal(lo:number,hi:number,left:number):number {
    if(left===0||hi<=0||lo>=0)return terminal(lo,hi).loss;
    const key=[lo,hi,left].join(',');
    const cached=memo.get(key);
    if(cached!==undefined)return cached;
    const value=Math.min(terminal(lo,hi).loss,
      price+Math.max(optimal(lo+1,hi,left-1),optimal(lo,hi-1,left-1)));
    memo.set(key,value);
    return value;
  }
  const stop=terminal(lower,upper);
  const read=remaining&&upper>lower?
    price+Math.max(optimal(lower+1,upper,remaining-1),optimal(lower,upper-1,remaining-1)):null;
  return {stop,read,query:read!==null&&read<stop.loss-1e-10};
}

/** Only past, uninspected dispatches can create questions. The host binds
 * each physical revision once and supplies authenticated immutable facts. */
export class RescueAudit {
  private readonly items:RescueQuery[];
  private readonly answers=new Map<string,InspectionWitness>();
  constructor(items:RescueQuery[],private readonly method:AuditMethod,private readonly budget:number){
    if(!Array.isArray(items)||items.length>32||!methods.includes(method)||
       !Number.isSafeInteger(budget)||budget<0||budget>32)throw Error('invalid audit contract');
    const seen=new Set<string>();
    for(const q of items){
      if(!q||!Number.isSafeInteger(q.index)||q.index<48||q.index>=64||
        !Number.isSafeInteger(q.stream)||q.stream<0||q.stream>=8||![1,-1].includes(q.sign)||
        !Number.isSafeInteger(q.probability)||q.probability<0||q.probability>1_000_000||
        typeof q.revision!=='string'||typeof q.operation!=='string'||!/^[0-9a-f]{64}$/.test(q.revision)||!/^op1[.][0-9a-f]{64}$/.test(q.operation))
        throw Error('invalid review question');
      for(const key of [q.revision,q.operation,q.index+'/'+q.stream,q.index+':'+q.sign]){
        if(seen.has(key))throw Error('non-distinct review evidence');
        seen.add(key);
      }
    }
    this.items=structuredClone(items);
  }
  status(){
    const unknown=this.items.filter(q=>!this.answers.has(q.operation));
    const known=this.items.reduce((s,q)=>s+q.sign*Number(this.answers.get(q.operation)?.qualifies??false),0);
    const lower=known-unknown.filter(q=>q.sign<0).length;
    const upper=lower+unknown.length;
    const left=this.budget-this.answers.size;
    const plan=planAudit(lower,upper,this.method==='one'?Math.min(1,left):left);
    const exhaustive=this.method==='complete';
    const should=exhaustive||((this.method==='adaptive'||this.method==='one')&&plan.query);
    // Either side costs one unit of width. Prefer the predicted branch
    // with smaller residual risk; integer ranks and stable chronological ties.
    const towardPositive=upper>=-lower;
    const rank=(q:RescueQuery)=>q.sign===(towardPositive?1:-1)?q.probability:1_000_000-q.probability;
    unknown.sort((a,b)=>rank(b)-rank(a)||a.index-b.index||a.stream-b.stream);
    const next=left&&should&&unknown.length?structuredClone(unknown[0]):null;
    const cells=this.method==='first'?0:this.method==='second'?grid:plan.stop.cells;
    return {lower,upper,left,used:this.answers.size,plan,next,cells};
  }
  accept(answer:InspectionWitness){
    const prior=this.answers.get(answer.operation);
    if(prior){
      if(prior.revision!==answer.revision||prior.qualifies!==answer.qualifies)throw Error('conflicting evidence');
      return this.status();
    }
    const next=this.status().next;
    if(!next||answer.operation!==next.operation||answer.revision!==next.revision||
       typeof answer.qualifies!=='boolean')throw Error('unexpected evidence');
    this.answers.set(answer.operation,structuredClone(answer));
    return this.status();
  }
  decide(coin:number){
    validateFileActionDraw(coin);
    const s=this.status();
    if(s.next)throw Error('unfinished audit');
    return {choice:Number(coin<s.cells),probabilities:[1-s.cells/grid,s.cells/grid],coin};
  }
}
