import {fileActionDistribution, sampleFileAction} from './file-action-sampling.js';
import {FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT as tariff} from './file-change-contract.js';

type Index<T> = Record<string,T>;
export type SynergyProfile = {version:'delayed-parity.v1'; history:string};
export const synergyRead = (version?:string) =>
  version==='evidence-synergy.v1'||version==='evidence-synergy-myopic.v1';
export const synergyMode = (mode?:string) => mode==='synergy'||mode==='synergyMyopic';
export const synergyDepth = (r:{mode:string;episodes:number;episode:number}) =>
  Math.min(r.mode==='synergyMyopic'?1:4,r.episodes-r.episode);

// A read reveals the missing half of one of two pairs. The final, executed
// role reveals the target (B is the complement of A under this model).
// Missing observations advance physical time without supplying a label.
function pair(a:string,b:string){
  const slots=[0,1].filter(k=>/[01]/.test(a[k]??'')&&/[01]/.test(b[k]??''));
  if(slots.length>1)throw Error('multiple complete pairs in one group');
  const k=slots[0];
  return k===undefined?null:{k,x:Number(a[k])^Number(b[k])};
}
export function fitSynergy([a,b]:readonly string[],groups:Index<string[]>):SynergyProfile{
  if(groups[a].length!==groups[b].length||groups[a].length>42)throw Error('unaligned synergy history');
  const history=groups[a].map((x,i)=>{
    const y=groups[b][i];
    if(!/^[01?]{3}$/.test(x)||!/^[01?]{3}$/.test(y))throw Error('invalid acquired labels');
    const seen=pair(x,y);
    if(!seen||x[2]==='?'&&y[2]==='?')return '-';
    if(x[2]!=='?'&&y[2]!=='?')throw Error('unexpected second target');
    const target=x[2]==='?'?1-Number(y[2]):Number(x[2]);
    return String(2*seen.k+(seen.x^target));
  }).join('');
  return {version:'delayed-parity.v1',history};
}

// Integer forward filter. Null has half the prior. The eight alternatives
// are timing x sign x flip probability (0 or 1/8). An unmeasured pair
// integrates out exactly, so every other timing gets likelihood 1/2.
function step(w:bigint[],code:number){
  const out=[64n*w[0]];
  for(let j=0;j<8;j+=2){
    const k=j>>2, hazard=BigInt((j>>1)&1);
    const likelihood=(sign:number)=>code<0||code>>1!==k?8n:(code&1)===sign?15n:1n;
    const p=w[j+1]*likelihood(0), q=w[j+2]*likelihood(1);
    out.push((8n-hazard)*p+hazard*q,(8n-hazard)*q+hazard*p);
  }
  return out;
}
function posterior(profile:SynergyProfile){
  if(profile.version!=='delayed-parity.v1'||!/^[-0-3]{0,42}$/.test(profile.history))
    throw Error('invalid synergy profile');
  return [...profile.history].reduce((w,c)=>step(w,c==='-'?-1:Number(c)),[8n,...Array<bigint>(8).fill(1n)]);
}
function probability(w:bigint[],k:number){
  const first=4*k+1,total=w.reduce((x,y)=>x+y);
  const delta=w[first]-w[first+1]+w[first+2]-w[first+3];
  const numerator=8n*total+7n*delta, denominator=16n*total;
  return Number((numerator*100_000_000_000_000n+denominator/2n)/denominator)/1e14;
}
export function synergyForecast([a,b]:readonly string[],profile:SynergyProfile,masks:Index<string>){
  const final=masks[a].length===2;
  const seen=final?pair(masks[a],masks[b]):null;
  const p=seen?probability(posterior(profile),seen.k):.5;
  return {validity:{[a]:seen?.x?p:1-p,[b]:seen?.x?1-p:p},both:final?0:.25};
}

const net=(p:number)=>tariff.benefit*p-tariff.reasoning-1000*tariff.waitPerMs-
  tariff.action-tariff.verification-tariff.failedGoal*(1-p);
type Request={scopes:readonly string[];profile:SynergyProfile;changes:Index<boolean[]>;masks:Index<string>;
  tick:number;reads:number;renewal:{mode:string;episode:number;episodes:number};draw?:number;disableReads?:boolean};

// Bellman recursion in units of incremental net over blind action. Future
// windows assume fresh revisions and timely settlement. Today's forecasts
// always use the task-window change estimate. No read buys a current action.
export function priceSynergy({scopes,profile,changes,masks,tick,reads,renewal,draw,disableReads}:Request){
  if(!Number.isInteger(renewal.episode)||profile.history.length>renewal.episode)throw Error('future synergy history');
  if(scopes.length!==2||masks[scopes[0]].length!==tick||masks[scopes[1]].length!==tick)throw Error('misaligned synergy masks');
  const [a,b]=scopes,w=posterior(profile),depth=synergyDepth(renewal);
  const {validity}=synergyForecast(scopes,profile,masks);
  const current:Index<number>={};
  const law:Index<Index<number>>={};
  for(const s of scopes){
    current[s]=net(validity[s]*(1+changes[s].filter(Boolean).length)/(2+changes[s].length));
    law[s]=fileActionDistribution(scopes,s).probabilities;
  }
  const spread=(law[a][a]-law[b][a])*(tariff.benefit+tariff.failedGoal);
  // A paid pair is useful only when both inputs and the later target are
  // likely to be new and verifiable. This prevents a read from being priced
  // as if labels existed when the files did not change.
  const rates=scopes.map(s=>(1+changes[s].filter(Boolean).length)/(2+changes[s].length));
  const availability=rates[0]*rates[1]*Math.min(...rates);
  const gain=(p:number)=>spread*Math.abs(p-.5)*availability;
  function continuation(state:bigint[],left:number):number{
    if(!left||disableReads)return 0;
    return Math.max(0,buy(state,0,left),buy(state,1,left));
  }
  function buy(state:bigint[],k:number,left:number){
    const p=probability(state,k);
    return gain(p)-FILE_INFORMATION_COST+p*continuation(step(state,2*k),left-1)
      +(1-p)*continuation(step(state,2*k+1),left-1);
  }
  const measured=pair(masks[a],masks[b]);
  if(measured&&reads)throw Error('inconsistent read grant');
  let skip=continuation(step(w,-1),depth-1);
  let credit=0;
  if(measured){
    // At the target window current[] already contains the predictive gain.
    const p=probability(w,measured.k);
    if(tick<2)credit=gain(p);
    skip=p*continuation(step(w,2*measured.k),depth-1)+(1-p)*continuation(step(w,2*measured.k+1),depth-1);
  }
  const canBuy=!disableReads&&reads===1&&tick<2;
  if(canBuy&&tick===0)skip=Math.max(skip,buy(w,1,depth));
  const purchase=canBuy?buy(w,tick,depth):0;
  const blind:Index<number>={}, branches:Index<Index<number>>={};
  const rest=net(.5)*(3*depth-tick-1)+credit;
  for(const s of scopes){
    blind[s]=current[s]+rest;
    branches[s]={none:blind[s]+skip};
    if(canBuy)branches[s]['inspect:'+(s===a?b:a)]=blind[s]+purchase;
  }
  const mix=(s:string,returns:Index<number>)=>law[s][a]*returns[a]+law[s][b]*returns[b];
  const greedy=current[b]>current[a]?b:a;
  const values:Index<number>={};
  for(const s of scopes)values[s]=mix(s,blind)+Math.max(skip,canBuy?purchase:-Infinity);
  const action=sampleFileAction(scopes,greedy,draw??0).chosen;
  const returns=branches[action], selected=canBuy&&purchase-skip>1e-10?'inspect:'+(action===a?b:a):'none';
  return {returns,selected,never:mix(greedy,blind),experiment:{values,preferred:greedy,greedy},
    contingent:{version:'action-conditioned-read.v1' as const,action,branches,expected:values[greedy],neverGivenAction:blind[action]}};
}
