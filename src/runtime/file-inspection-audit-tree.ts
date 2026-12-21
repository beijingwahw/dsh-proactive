import {FILE_INFORMATION_COST} from './file-change-contract.js';

const fee=Math.round(10*FILE_INFORMATION_COST);
const tolerance=1e-9;
export type AuditObjective='tree'|'width'|'regret'|'oldest'|'latest';
type Menu={index:number;value:number}[];
export interface AuditTree {
  lower:number;
  upper:number;
  value:number;
  next:number|null;
  menu:Menu;
  children:AuditTree[];
}

/** values[assignment] is the complete, signed policy difference in tenths.
 * Bits are ordered from least significant to most significant. Branch weights
 * are design forecasts only. A certificate always covers every completion.
 * At a weakly determined sign we retire, even if further questions could
 * increase the magnitude of a lower bound. */
export function chooseAuditTree(values:number[],probabilities:number[],depth:number,
                                objective:AuditObjective='tree'):AuditTree{
  const n=probabilities.length;
  if(!Array.isArray(probabilities)||n>16||!Array.isArray(values)||values.length!==1<<n||
     !Array.from(values).every(x=>Number.isSafeInteger(x)&&Math.abs(x)<1e7)||
     !Array.from(probabilities).every(p=>Number.isFinite(p)&&p>0&&p<1)||
     !Number.isInteger(depth)||depth<0||depth>4||
     !['tree','width','regret','oldest','latest'].includes(objective))
    throw Error('invalid audit decision table');
  const all=(1<<n)-1;
  const memo=new Map<number,AuditTree>();
  // A subcube is defined by two masks. Different question orders reaching
  // the same subcube have the same depth and conditional product prior.
  function solve(mask:number,yes:number,left:number):AuditTree{
    const key=mask*65536+yes;
    const cached=memo.get(key);
    if(cached)return cached;
    const free=all^mask;
    let lower=values[yes],upper=lower;
    for(let bits=free;bits;bits=(bits-1)&free){
      const x=values[bits|yes];
      if(x<lower)lower=x;
      if(x>upper)upper=x;
    }
    const node:AuditTree={lower,upper,value:Math.max(0,lower,-upper),next:null,menu:[],children:[]};
    memo.set(key,node);
    if(!left||lower>=0||upper<=0)return node;
    const loss=(x:AuditTree)=>x.lower<0&&x.upper>0?-x.lower*x.upper/(x.upper-x.lower):0;
    let best=objective==='tree'?0:-Infinity;
    for(let j=0;j<n;j++){
      const bit=1<<j;
      if(mask&bit)continue;
      const no=solve(mask|bit,yes,left-1);
      const hit=solve(mask|bit,yes|bit,left-1);
      const p=probabilities[j];
      let value=(1-p)*no.value+p*hit.value-fee;
      if(objective==='width')value=-Math.max(no.upper-no.lower,hit.upper-hit.lower);
      if(objective==='regret')value=-Math.max(loss(no),loss(hit));
      if(objective==='oldest')value=-j;
      if(objective==='latest')value=j;
      node.menu.push({index:j,value});
      if(value>best+tolerance){
        best=value;
        node.next=j;
        node.value=value;
        node.children=[no,hit];
      }
    }
    return node;
  }
  return solve(0,0,objective==='tree'?depth:Math.min(depth,1));
}
