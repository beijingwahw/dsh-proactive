import {inspectionSample} from './file-inspection-design.js';
import {outcomeSupport,rescueOffer,signalMask} from './file-inspection-support.js';
import {sampleFileAction} from './file-action-sampling.js';
import type {AllocationFact} from './file-inspection-allocation.js';
import {FILE_INFORMATION_COST as price, VALID_CONFIG_CHANGE_CONTRACT as goal} from './file-change-contract.js';

export type InspectionPanel={
  order:0|1;
  history:number[];
  days:{revision:string;binding:string;action:number;fact:AllocationFact}[];
};
const valid=(s:string)=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const symbols=[1,2,4,8,3,12,5,10];
const gain=(a:boolean,b:boolean,paid:boolean,logged:boolean)=>
  Math.round(10*((goal.benefit+goal.failedGoal)*(Number(a)-Number(b))-price*(Number(paid)-Number(logged))));
const bit=(z:number,site:number)=>Boolean(z&(2>>site));
type Limit={delta:number;witness:number[]};
type Range={min:Limit;max:Limit};

/** Sharp fixed-draw logical contrast of the B175 mean policy against
 * verified logs. No value oracle or target trajectory. All panels must
 * share exogenous revisions and identical reference dispatch learners,
 * including history within a panel. The caller authenticates identities.
 * Jointly vary hidden bits, never the reference bits or sampling tapes. */
type Audit={revision:string;site:0|1;hit:boolean};
export function supportEnvelope(panels:InspectionPanel[],audits:Audit[]=[]){
  if(!Array.isArray(panels)||panels.length!==4)throw Error('expected four aligned panels');
  const receipts=new Set<string>(),revisions=new Set<string>();
  const counts=panels.map((p,k)=>{
    if(p.order!==k%2||p.history.length!==64||p.days.length!==32)throw Error('invalid alignment');
    outcomeSupport(p.history);
    return symbols.map(s=>p.history.filter(x=>s===x).length);
  });
  const worlds=Array.from({length:32},(_,d)=>{
    const revision=panels[0].days[d].revision;
    if(!valid(revision)||revisions.has(revision))throw Error('invalid revision');
    revisions.add(revision);
    let options=[0,1,2,3];
    for(const {days,order} of panels){
      const e=days[d];
      if(e.revision!==revision||!valid(e.binding)||receipts.has(e.binding)||
         !Number.isInteger(e.action)||e.action<0||e.action>(d%2?3:1))throw Error('unbound panel');
      receipts.add(e.binding);
      const first=e.action%2;
      inspectionSample(e.fact,first,e.action>=2);
      options=options.filter(z=>bit(z,e.fact.chosen^order)===e.fact.hit&&
        (e.action<2||bit(z,first^order)===e.fact.inspected));
    }
    if(!options.length||options.length>2)throw Error('incompatible observations');
    return options;
  });
  const queries=worlds.flatMap((opts,d)=>{
    if(d%2===0||opts.length===1)return [];
    const site:0|1=(opts[0]^opts[1])===2?0:1;
    return [{revision:panels[0].days[d].revision,site,day:d+64}];
  });
  const seen=new Set<string>();
  for(const a of audits){
    const q=queries.find(x=>x.revision===a.revision);
    if(!q||q.site!==a.site||typeof a.hit!=='boolean'||seen.has(a.revision))throw Error('invalid audit');
    seen.add(a.revision);
    const d=q.day-64;
    worlds[d]=worlds[d].filter(z=>bit(z,q.site)===a.hit);
  }
  const prices=new Map<string,number[]>();
  function buy(row:number[],first:number){
    const key=row.join();
    if(!prices.has(key)){
      const history=symbols.flatMap((v,j)=>Array<number>(row[j]).fill(v));
      prices.set(key,outcomeSupport(history).law);
    }
    return rescueOffer(prices.get(key)!,first).net>1e-10;
  }
  const cache=new Map<string,Range>();
  function solve(d:number,rows:number[][]):Range{
    const empty={delta:0,witness:[]};
    if(d===32)return {min:empty,max:empty};
    const key=rows.flat().join();
    // Row sums encode time. The future reference ranks and tape are fixed.
    const old=cache.get(key);
    if(old)return old;
    let best:Range|undefined;
    for(const z of worlds[d]){
      let reward=0;
      const next=rows.map((c,k)=>{
        const {days,order}=panels[k],e=days[d],first=e.action%2;
        const paid=d%2===1&&buy(c,first);
        const inspected=paid?bit(z,first^order):null;
        const roles=[String(first),String(1-first)];
        const draw=e.fact.draw;
        const chosen=Number(sampleFileAction(roles,roles[Number(inspected===false)],draw).chosen);
        const hit=bit(z,chosen^order);
        const s=inspectionSample({chosen,hit,draw,inspected},first,paid);
        reward+=gain(hit,e.fact.hit,paid,e.action>=2);
        const out=c.slice();
        out[symbols.indexOf(signalMask(s))]++;
        return out;
      });
      const suffix=solve(d+1,next);
      const add=(x:Limit)=>({delta:reward+x.delta,witness:[z,...x.witness]});
      if(!best)best={min:add(suffix.min),max:add(suffix.max)};
      else{
        if(reward+suffix.min.delta<best.min.delta)best.min=add(suffix.min);
        if(reward+suffix.max.delta>best.max.delta)best.max=add(suffix.max);
      }
    }
    cache.set(key,best!);
    return best!;
  }
  const bounds=solve(0,counts);
  return {...bounds,states:cache.size,forecasts:prices.size,ambiguous:queries.length-audits.length,
    queries:queries.filter(q=>!seen.has(q.revision))};
}
