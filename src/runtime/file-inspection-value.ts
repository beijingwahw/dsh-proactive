import { FILE_INFORMATION_COST as price, VALID_CONFIG_CHANGE_CONTRACT as goal } from './file-change-contract.js';
import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import type { InspectionWitness } from './file-inspection-review.js';

const hi=Math.floor(19*grid/20)/grid,lo=Math.floor(grid/20)/grid;
const unit=goal.benefit+goal.failedGoal;
const cost=goal.action+goal.reasoning+goal.waitPerMs*goal.maxWindowMs+goal.verification+goal.failedGoal;
const sum=(v:number[])=>v.reduce((s,x)=>s+x,0);
export type Question=Pick<InspectionWitness,'revision'|'operation'> & {
  stream:number; index:number; role:number; hit:boolean;
};
export const methods=['lookahead','greedy','entropy','none','two'] as const;
export type ValueSpec={method:typeof methods[number];cells:number[][];weights:number[][];items:Question[];budget:2;horizon:32};
function law(x:number[],n:number){
  return Array.isArray(x)&&x.length===n&&Array.from(x).every(v=>v>0&&Number.isFinite(v))&&Math.abs(sum(x)-1)<1e-10;
}
const kind=(q:Question)=>[q.stream,q.role,Number(q.hit)].join('/');
function joint(cells:number[][],w:number[]){
  return [0,1,2,3].map(z=>sum(w.map((m,i)=>m*cells[i][z])));
}
function payoff(q:number[]){
  const role=Number(q[1]>q[2]+1e-12);
  const direct=unit*(q[3]+hi*q[2-role]+(1-hi)*q[1+role])-cost;
  return {role,direct,extra:unit*(hi-lo)*q[1+role]-price};
}

/** Given the marginal outcome has already updated the posterior, the
 * only new likelihood is P(other bit | known bit, component). */
export function splitEvidence(cells:number[][],weights:number[],q:Pick<Question,'hit'|'role'>){
  const r=q.role;
  if((r!==0&&r!==1)||typeof q.hit!=='boolean'||!cells.length||!law(weights,cells.length))
    throw Error('invalid conditional observation');
  const yes=q.hit?3:1+r,no=q.hit?2-r:0;
  const mass=weights.map((w,i)=>{
    const c=cells[i];
    const p=c[yes]/(c[yes]+c[no]);
    if(!(p>0&&p<1))throw Error('unsupported conditional evidence');
    return w*p;
  });
  const p=sum(mass);
  if(!(p>0&&p<1))throw Error('conditional evidence has no support');
  return {p,pass:mass.map(x=>x/p),fail:weights.map((w,i)=>(w-mass[i])/(1-p))};
}

/** One mandatory inspection per group-day. In the exchangeable finite
 * model, every future day has the same expected value given a frozen
 * posterior. Only the information acquisition tree branches. */
export class FutureInspection {
  private readonly spec:ValueSpec;
  private readonly answers=new Map<string,InspectionWitness>();
  private weights:number[][];
  private cached?:ReturnType<FutureInspection['compute']>;
  constructor(input:ValueSpec){
    if(!input||!methods.includes(input.method)||input.budget!==2||input.horizon!==32||
       !Array.isArray(input.cells)||!input.cells.length||input.cells.length>512||
       !Array.from(input.cells).every(x=>law(x,4))||!Array.isArray(input.weights)||
       !input.weights.length||input.weights.length>8||!Array.from(input.weights).every(w=>law(w,input.cells.length))||
       !Array.isArray(input.items)||input.items.length>128)throw Error('invalid evidence model');
    const seen=new Set<string>();
    for(const q of input.items){
      if(!q||!Number.isSafeInteger(q.index)||q.index<48||q.index>=64||!Number.isSafeInteger(q.stream)||
         q.stream<0||q.stream>=input.weights.length||typeof q.hit!=='boolean'||![0,1].includes(q.role)||
         typeof q.revision!=='string'||!/^[a-f0-9]{64}$/.test(q.revision)||
         typeof q.operation!=='string'||!/^op1[.][a-f0-9]{64}$/.test(q.operation))throw Error('invalid revision question');
      for(const k of [q.revision,q.operation,q.stream+'/'+q.index]){
        if(seen.has(k))throw Error('duplicate evidence');
        seen.add(k);
      }
    }
    this.spec=structuredClone(input);
    this.weights=structuredClone(input.weights);
  }
  private compute(){
    const {cells,method,budget,horizon}=this.spec;
    const pool=this.spec.items.filter(q=>!this.answers.has(q.operation));
    const remaining=budget-this.answers.size;
    function solve(mass:number[][],items:Question[],depth:number){
      const local=mass.map(w=>payoff(joint(cells,w)));
      const best=Math.max(...local.map(x=>x.extra));
      const stop=horizon*(sum(local.map(x=>x.direct))+best);
      const choices:{question:Question;p:number;pass:number;fail:number;gain:number;variance:number}[]=[];
      const seen=new Set<string>();
      if(depth>0)for(const q of items){
        // Equal stream and observed role/bit give identical likelihoods.
        // Keep multiplicities in the child; only the selected receipt leaves.
        if(seen.has(kind(q)))continue;
        seen.add(kind(q));
        const split=splitEvidence(cells,mass[q.stream],q);
        const branch=(updated:number[]):number=>{
          const other=mass.slice();
          other[q.stream]=updated;
          if(depth===1){
            const candidate=payoff(joint(cells,updated));
            const rival=Math.max(...local.map((x,j)=>j===q.stream?candidate.extra:x.extra));
            return stop+horizon*(candidate.direct-local[q.stream].direct+rival-best);
          }
          return solve(other,items.filter(x=>x!==q),depth-1).optimal;
        };
        const pass=branch(split.pass),fail=branch(split.fail),p=split.p;
        const gain=p*(pass-stop)+(1-p)*(fail-stop)-price;
        choices.push({question:q,p,pass,fail,gain,variance:p*(1-p)});
      }
      const peak=Math.max(0,...choices.map(x=>x.gain));
      return {stop,optimal:stop+peak,choices};
    }
    const depth=method==='none'?0:method==='lookahead'?remaining:Math.min(1,remaining);
    const {stop,choices}=solve(this.weights,pool,depth);
    const score=(x:typeof choices[number])=>method==='entropy'?x.variance:x.gain;
    const high=Math.max(...choices.map(score));
    const winner=choices.find(x=>score(x)>=high-1e-10);
    const next=winner&&(method==='two'||method==='entropy'||winner.gain>1e-10)?winner.question:null;
    return {stop,choices,depth,remaining,next,used:this.answers.size};
  }
  status(){return structuredClone(this.cached??=this.compute());}
  accept(w:InspectionWitness){
    const old=this.answers.get(w.operation);
    if(old){
      if(w.revision!==old.revision||w.qualifies!==old.qualifies)throw Error('conflicting observation');
      return this.status();
    }
    const q=this.status().next;
    if(!q||q.revision!==w.revision||q.operation!==w.operation||typeof w.qualifies!=='boolean')
      throw Error('unbound observation');
    const split=splitEvidence(this.spec.cells,this.weights[q.stream],q);
    this.weights[q.stream]=w.qualifies?split.pass:split.fail;
    this.answers.set(w.operation,structuredClone(w));
    this.cached=undefined;
    return this.status();
  }
  decide(coin:number){
    validateFileActionDraw(coin);
    if(this.status().next)throw Error('unfinished acquisition');
    const quotes=this.weights.map(w=>payoff(joint(this.spec.cells,w)));
    const peak=Math.max(...quotes.map(x=>x.extra));
    const choice=quotes.findIndex(x=>x.extra>=peak-1e-10);
    return {choice,probabilities:quotes.map((_,i)=>Number(i===choice)),coin,first:quotes.map(x=>x.role)};
  }
  posterior(){
    if(this.status().next)throw Error('unfinished acquisition');
    return structuredClone(this.weights);
  }
}
