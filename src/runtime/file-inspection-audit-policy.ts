import {supportEnvelope,type InspectionPanel} from './file-inspection-envelope.js';
import {FILE_INFORMATION_COST} from './file-change-contract.js';

type Query={revision:string;site:0|1;day:number};
type Answer=Query&{hit:boolean};
type Policy='regret'|'width'|'oldest'|'latest';
type Bounds={lower:number;upper:number};
const interval=(x:ReturnType<typeof supportEnvelope>)=>({lower:x.min.delta,upper:x.max.delta});
const regret=({lower:l,upper:h}:Bounds)=>l>=0||h<=0?0:-l*h/(h-l);
const width=(x:Bounds)=>x.upper-x.lower;

/** Offline comparison only. Regret is the worst-case opportunity loss of
 * a randomized choice between support and the logger on a fixed tape.
 * One query may affect many downstream purchases, so solve both possible
 * answer branches with the entire adaptive policy, not a local payoff. */
export function auditSupport(groups:InspectionPanel[][],policy:Policy,cap:number,resolve:(query:Query)=>Answer){
  if(!groups.length||!Number.isSafeInteger(cap)||cap<0||typeof resolve!=='function'||
     !['regret','width','oldest','latest'].includes(policy))throw Error('invalid audit policy');
  const revisions=new Set<string>();
  const sources=groups.map(ps=>{
    const table=structuredClone(ps);
    const answers:Answer[]=[];
    const solve=(extra:Answer[])=>supportEnvelope(table,extra);
    const refresh=()=>{
      const current=solve(answers);
      const history=answers.slice();
      return {bounds:interval(current),options:current.queries.map(q=>{
        const one=(hit:boolean)=>interval(solve([...history,{...q,hit}]));
        let no:Bounds|undefined,yes:Bounds|undefined;
        return {q,get no(){return no??=one(false);},get yes(){return yes??=one(true);}};
      })};
    };
    const state=refresh();
    for(const {revision} of table[0].days){
      if(revisions.has(revision))throw Error('duplicate revision across sources');
      revisions.add(revision);
    }
    return {state,refresh,answers};
  });
  const total=()=>sources.reduce(({lower,upper},{state:{bounds:b}})=>({
    lower:lower+b.lower,upper:upper+b.upper,
  }),{lower:0,upper:0});
  const steps=[];
  for(let j=0;j<cap;j++){
    const current=total();
    if(current.lower>0||current.upper<=0)break;
    const menu=sources.flatMap(({state:{bounds,options}},index)=>options.map(option=>({index,bounds,option})));
    const chronological=policy==='oldest'||policy==='latest';
    if(chronological){
      const sign=policy==='oldest'?1:-1;
      menu.sort((a,b)=>sign*(a.option.q.day-b.option.q.day)||a.index-b.index);
    }
    // Fixed-order controls need only the selected partition.
    const scores=(chronological?menu.slice(0,1):menu).map(({index,bounds,option:{q,no,yes}})=>{
      const apply=(x:Bounds)=>({lower:current.lower-bounds.lower+x.lower,upper:current.upper-bounds.upper+x.upper});
      const left=apply(no),right=apply(yes);
      if(Math.min(left.lower,right.lower)!==current.lower||Math.max(left.upper,right.upper)!==current.upper)
        throw Error('incomplete partition');
      const worstRegret=Math.max(regret(left),regret(right));
      const worstWidth=Math.max(width(left),width(right));
      const priority=policy==='regret'?worstRegret:policy==='width'?worstWidth:policy==='oldest'?q.day:-q.day;
      return {index,q,left,right,priority,worstRegret,worstWidth};
    });
    if(!menu.length)break;
    scores.sort((a,b)=>a.priority-b.priority||a.index-b.index||a.q.day-b.q.day);
    const best=scores[0];
    const answer=resolve({...best.q});
    if(!answer||answer.revision!==best.q.revision||answer.day!==best.q.day||answer.site!==best.q.site||
       typeof answer.hit!=='boolean')throw Error('answer for wrong audit');
    const source=sources[best.index];
    source.answers.push({...best.q,hit:answer.hit});
    source.state=source.refresh();
    const after=total(),expected=answer.hit?best.right:best.left;
    if(after.lower!==expected.lower||after.upper!==expected.upper)throw Error('unbound audit result');
    steps.push({current,menu:menu.length,best,hit:answer.hit,after});
  }
  const bounds=total();
  return {policy,cap,steps,bounds,fee:steps.length*FILE_INFORMATION_COST,
    verdict:bounds.lower>0?'support':bounds.upper<=0?'logger':'unidentified'};
}
