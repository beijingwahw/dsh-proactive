import {createHash} from 'node:crypto';
import type {ScopeWindowEvidence} from './scope-window.js';

export type FilePairModel = 'joint-pair.v1' | 'lagged-pair.v1';
export interface PreviousFileWindow {
  taskId:string;
  decisionId:string;
  observedAt:number;
  active:boolean;
}
export interface LaggedPairForecast {
  version:'lagged-pair.v1';
  scopes:readonly string[];
  counts:number[];
  windowIds:string[];
  source:PreviousFileWindow|null;
  contextCounts:number[];
  contextWeight:number;
  logEvidence:{pooled:number;conditional:number};
  probabilities:number[];
  shuffled:boolean;
}

export function previousWindowGroup(source:PreviousFileWindow|null){
  return source===null?'unavailable':source.active?'active':'quiet';
}
export function validatePreviousWindow(source:PreviousFileWindow|null|undefined,at:number):asserts source is PreviousFileWindow|null{
  if(source===null)return;
  if(!source||Object.keys(source).sort().join(',')!=='active,decisionId,observedAt,taskId'||
    typeof source.active!=='boolean'||!Number.isSafeInteger(source.observedAt)||source.observedAt<0||source.observedAt>at||
    [source.taskId,source.decisionId].some(id=>typeof id!=='string'||!id.length||id.length>256))throw Error('invalid previous verified window');
}

/** Depth-zero and one-context predictors have separate Dirichlet-half tables.
 * Evidence is a product of prequential probabilities over the same complete rows. */
export function forecastLaggedPair(base:string,scopes:readonly string[],rows:ScopeWindowEvidence[],
  at:number,source:PreviousFileWindow|null|undefined,shuffled:boolean):LaggedPairForecast {
  validatePreviousWindow(source,at);
  const order=rows.map((_,i)=>i);
  if(shuffled){
    const keys=order.map(i=>createHash('sha256').update(JSON.stringify(['lag-shuffle.v1',at,i])).digest('hex'));
    order.sort((a,b)=>keys[a]<keys[b]?-1:keys[a]>keys[b]?1:a-b);
  }
  const counts=[0,0,0,0];
  const byGroup:Record<string,number[]>={quiet:[0,0,0,0],active:[0,0,0,0],unavailable:[0,0,0,0]};
  const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0);
  let pooled=0,conditional=0;
  for(let i=0;i<rows.length;i++){
    const table=byGroup[rows[i].context.slice(base.length+1)];
    const outcome=rows[order[i]].changes,cell=2*Number(outcome[scopes[0]])+Number(outcome[scopes[1]]);
    pooled+=Math.log((counts[cell]+.5)/(i+2));
    conditional+=Math.log((table[cell]+.5)/(sum(table)+2));
    counts[cell]++;table[cell]++;
  }
  // The 32-window capacity keeps these log odds within floating-point range.
  const contextWeight=1/(1+Math.exp(pooled-conditional));
  const contextCounts=byGroup[previousWindowGroup(source)],n=sum(contextCounts);
  const probabilities=counts.map((c,i)=>(1-contextWeight)*(c+.5)/(rows.length+2)
    +contextWeight*(contextCounts[i]+.5)/(n+2));
  return {version:'lagged-pair.v1',scopes:[...scopes],counts,windowIds:rows.map(r=>r.id),source:source?{...source}:null,
    contextCounts,contextWeight,logEvidence:{pooled,conditional},probabilities,shuffled};
}
