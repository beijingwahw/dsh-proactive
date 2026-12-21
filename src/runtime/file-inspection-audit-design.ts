import {createHash} from 'node:crypto';
import {supportEnvelope,type InspectionPanel} from './file-inspection-envelope.js';
import {chooseAuditTree} from './file-inspection-audit-tree.js';
import {outcomeSupport,rescueOffer,signalMask} from './file-inspection-support.js';
import {inspectionSample} from './file-inspection-design.js';
import {FILE_ACTION_GRID as grid,fileActionDistribution} from './file-action-sampling.js';
import {FILE_INFORMATION_COST,VALID_CONFIG_CHANGE_CONTRACT as goal} from './file-change-contract.js';

const H=grid*fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const L=grid*fileActionDistribution(['s0','s1'],'s1').probabilities.s0;
const benefit=Math.round((goal.benefit+goal.failedGoal)*10);
const fee=Math.round(FILE_INFORMATION_COST*10);
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const bit=(z:number,k:number)=>Number(Boolean(z&(2>>k)));
const flip=(z:number)=>2*(z%2)+(z>>1);
const symbols=[1,2,4,8,3,12,5,10];
const policies=['tree','one','flat','width','regret','oldest','latest','zero'] as const;
type Policy=typeof policies[number];
type Question={revision:string;site:0|1;day:number};
type Response=Question&{hit:boolean;decision:string;binding:string};

/** One source, four aligned panels. Compile payoffs for every completion
 * from reference-only behavior. No test labels, target traces or pricing
 * predictions are accepted. Caller verifies native traces and revision IDs. */
export function compileInspectionAudit(panels:InspectionPanel[]){
  const root=supportEnvelope(panels);
  const compatible=(d:number)=>[0,1,2,3].filter(z=>panels.every(({history,order,days})=>{
    if(d<64)return Boolean(history[d]&(1<<(order?flip(z):z)));
    const e=days[d-64];
    if(e.action>1||e.fact.inspected!==null)throw Error('audit requires direct logs');
    return Boolean(bit(z,e.fact.chosen^order))===e.fact.hit;
  }));
  const frequencies=[1,1,1,1];
  for(let i=0;i<64;i++){
    const choices=compatible(i);
    if(!choices.length)throw Error('incompatible training panels');
    if(choices.length===1)frequencies[choices[0]]++;
  }
  const possible=Array.from({length:32},(_,d)=>compatible(d+64));
  const queries=root.queries;
  const probabilities=queries.map(q=>{
    const [a,b]=possible[q.day-64];
    if(bit(a,q.site)||!bit(b,q.site))throw Error('misaligned question');
    return frequencies[b]/(frequencies[a]+frequencies[b]);
  });
  // Share suffix vectors reached through different disclosures with
  // identical sufficient counts. Entries alternate by the earliest bit.
  const values=Array<number>(1<<queries.length).fill(0);
  for(const {history,order,days} of panels){
    const start=symbols.map(x=>history.filter(v=>v===x).length);
    const cache=new Map<string,Int16Array>();
    const terminal=new Int16Array(1);
    function visit(d:number,counts:number[]):Int16Array{
      if(d===32)return terminal;
      const key=counts.join();
      const old=cache.get(key);
      if(old)return old;
      const {action:first,fact}=days[d];
      const paid=Boolean(d%2)&&rescueOffer(outcomeSupport(symbols.flatMap((x,i)=>
        Array<number>(counts[i]).fill(x))).law,first).net>1e-10;
      const opts=d%2?possible[d]:possible[d].slice(0,1);
      let result:Int16Array|undefined;
      for(const [b,z] of opts.entries()){
        const draw=fact.draw;
        const inspected=paid?Boolean(bit(z,first^order)):null;
        const chosen=first^Number(draw>=(inspected===false?L:H));
        const hit=Boolean(bit(z,chosen^order));
        const sample=inspectionSample({draw,inspected,chosen,hit},first,paid);
        const next=counts.slice();
        next[symbols.indexOf(signalMask(sample))]++;
        const seq=visit(d+1,next);
        const delta=benefit*(Number(hit)-Number(fact.hit))-fee*Number(paid);
        result??=new Int16Array(opts.length*seq.length);
        for(let j=0;j<seq.length;j++)result[opts.length*j+b]=seq[j]+delta;
      }
      if(!result)throw Error('empty completion');
      cache.set(key,result);
      return result;
    }
    const vec=visit(0,start);
    if(vec.length!==values.length)throw Error('inconsistent audit dimensions');
    for(let j=0;j<vec.length;j++)values[j]+=vec[j];
  }
  const extrema=values.reduce(([lo,hi],x)=>[Math.min(x,lo),Math.max(x,hi)],[Infinity,-Infinity]);
  if(extrema[0]!==root.min.delta||extrema[1]!==root.max.delta)throw Error('audit extrema disagree');
  return {root,queries,frequencies,probabilities,values};
}

export function designInspectionAudit(panels:InspectionPanel[],policy:Policy,
                                      read:(q:Question,decision:string)=>Response){
  if(!policies.includes(policy)||typeof read!=='function')throw Error('invalid audit');
  const inputs=structuredClone(panels);
  const version='inspection-audit-tree.v1';
  const data=compileInspectionAudit(inputs);
  const {root,frequencies}=data;
  let {queries,values}=data;
  let probabilities=policy==='flat'?queries.map(()=>.5):data.probabilities;
  const scope=hash(inputs);
  let head=hash([version,scope,policy,frequencies]);
  const log=[];
  const seen=new Set<string>();
  for(let remaining=4;remaining>=0;remaining--){
    const depth=policy==='zero'?0:['tree','flat'].includes(policy)?remaining:Math.min(1,remaining);
    const objective=policy==='one'||policy==='flat'||policy==='zero'?'tree':policy;
    const {lower,upper,next,value,menu,children}=chooseAuditTree(values,probabilities,depth,objective);
    const plan={version,scope,policy,head,remaining,depth,queries,probabilities,
      lower,upper,next,value,menu,conditional:children.map(x=>({lower:x.lower,upper:x.upper,next:x.next,value:x.value})),
      behavior:[...queries.map((_,k)=>Number(k===next)),Number(next===null)]};
    const decision=hash(plan);
    if(next===null){
      const spent=fee*(4-remaining);
      const choice=lower>spent?'support':'never';
      return {root,frequencies,scope,log,stop:{decision,plan},spent,choice,
        certificate:lower>0?'support':upper<0?'never':lower===0&&upper===0?'tie':'unidentified'};
    }
    const q=queries[next];
    const a=read({...q},decision);
    if(!a||a.decision!==decision||a.site!==q.site||a.day!==q.day||a.revision!==q.revision||
       typeof a.hit!=='boolean'||typeof a.binding!=='string'||!/^[0-9a-f]{64}$/.test(a.binding)||
       seen.has(a.binding))throw Error('unbound audit response');
    seen.add(a.binding);
    const result={...q,hit:a.hit,decision,binding:a.binding};
    log.push({decision,plan,result});
    head=hash([head,decision,result]);
    values=values.filter((_,j)=>Boolean(j&(1<<next))===result.hit);
    queries=queries.filter((_,k)=>k!==next);
    probabilities=probabilities.filter((_,k)=>k!==next);
  }
  throw Error('exceeded audit budget');
}
