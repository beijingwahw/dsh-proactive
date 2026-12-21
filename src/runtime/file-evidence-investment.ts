import {fileActionDistribution} from './file-action-sampling.js';
import {FILE_INFORMATION_COST,VALID_CONFIG_CHANGE_CONTRACT as tariff} from './file-change-contract.js';

export const INVESTMENT='pair-investment.v1';
export const SHARED='pair-budget.v1';
export function isInvestment(version?:string){
  return version===INVESTMENT||version===SHARED;
}
type Role<T>=Record<string,T>;
type Label=boolean|null;
const table=<T>(scopes:readonly string[],get:(s:string)=>T):Role<T>=>Object.fromEntries(scopes.map(s=>[s,get(s)]));
const round=(value:number)=>Math.round(value*1e9)/1e9||0;
// Resolve half-nanocredit ties consistently across recursion and the
// independent beta-binomial sum (slack 1e-13 credit on quotes only).
const quote=(value:number)=>Math.round(value*1e9+1e-4)/1e9||0;
const reuseGroups=12;
const spread=tariff.benefit+tariff.failedGoal;

// Reference deployment: one paid first-bit measurement per three-window
// group, balanced first bits, equally good (.5) fallback role. The no-read
// comparator can exploit the unconditional mean. This is a quote only.
export function terminalEvidenceValue(c:number[]){
  if(c[0]+c[1]<2||c[2]+c[3]<2)return 0;
  const p0=(1+c[1])/(2+c[0]+c[1]),p1=(1+c[3])/(2+c[2]+c[3]);
  const informed=(Math.max(.5,p0)+Math.max(.5,p1))/2;
  const improvement=informed-Math.max(.5,(p0+p1)/2);
  return reuseGroups*Math.max(0,spread*.9*improvement-FILE_INFORMATION_COST);
}

// Integrate over the unobserved first bit and each row's Beta(1,1)
// posterior predictive. Remaining blocks are potential complete pairs for
// this role. The two per-role forecasts cannot simultaneously be realized.
function marginal(counts:number[],blocks:number,anchor:Label|undefined){
  if(anchor===null)return 0;
  const memo=new Map<string,number>();
  function conditional(c:number[],n:number,row:number){
    const j=2*row,p=(1+c[j+1])/(2+c[j]+c[j+1]);
    const more=(i:number)=>{
      const next=c.slice();
      next[i]++;
      return value(next,n);
    };
    return (1-p)*more(j)+p*more(j+1);
  }
  function value(c:number[],n:number):number{
    if(n===0)return terminalEvidenceValue(c);
    const key=n+'/'+c.join('/');
    const cached=memo.get(key);
    if(cached!==undefined)return cached;
    const v=.5*(conditional(c,n-1,0)+conditional(c,n-1,1));
    memo.set(key,v);
    return v;
  }
  const skipped=value(counts,blocks);
  if(anchor===undefined)return .95*(value(counts,blocks+1)-skipped);
  return conditional(counts,blocks,Number(anchor))-skipped;
}

function history(scopes:readonly string[],labels:Role<Label[]>,scores:Role<number>){
  const tick=labels[scopes[0]]?.length;
  if(scopes.length!==2||scopes[0]===scopes[1]||!Number.isSafeInteger(tick)||tick>=32||
    scopes.some(s=>!Number.isFinite(scores[s])||labels[s]?.length!==tick||
      Array.from(labels[s]).some(x=>x!==null&&typeof x!=='boolean')))throw Error('invalid investment history');
  const futureBlocks=7-Math.floor(tick/4);
  const counts=table(scopes,s=>{
    const c=[0,0,0,0];
    for(let i=0;i+3<tick;i+=4){
      const first=labels[s][i],third=labels[s][i+2];
      if(first!==null&&third!==null)c[2*Number(first)+Number(third)]++;
    }
    return c;
  });
  return {tick,counts,futureBlocks,reuseGroups};
}

/** Only observed past labels and the current forecast enter the quote. */
export function investmentQuote(scopes:readonly string[],labels:Role<Label[]>,scores:Role<number>){
  const prefix=history(scopes,labels,scores);
  const {tick,counts,futureBlocks}=prefix;
  const quotes=table(scopes,s=>{
    if(tick%4===0)return quote(marginal(counts[s],futureBlocks,undefined));
    if(tick%4===2)return quote(marginal(counts[s],futureBlocks,labels[s][tick-2]));
    return 0;
  });
  return {version:INVESTMENT,...prefix,...preference(scopes,scores,quotes)};
}

function preference(scopes:readonly string[],scores:Role<number>,quotes:Role<number>){
  const greedy=scopes[Number(scores[scopes[1]]>scores[scopes[0]])];
  const laws=table(scopes,s=>fileActionDistribution(scopes,s).probabilities);
  const expected=(s:string,values:Role<number>)=>scopes.reduce((v,k)=>v+laws[s][k]*values[k],0);
  const cost=(s:string)=>expected(greedy,scores)-expected(s,scores);
  const costs=table(scopes,s=>round(cost(s)));
  const net=table(scopes,s=>round(scopes.reduce((v,k)=>v+(laws[s][k]-laws[greedy][k])*quotes[k],0)-cost(s)));
  const other=scopes.find(s=>s!==greedy)!;
  const preferred=net[other]>0?other:greedy;
  return {quotes,costs,net,greedy,preferred};
}

// One block can provide at most one pair. Terminal utility allows at most
// one paid observation per group. Eight count cells plus remaining blocks
// fit exactly in a base-9 integer (at most eight pairs in the entire run).
// Memoize the numerical model only. No identity or label tapes are cached.
const probabilities=[0,1].map(i=>fileActionDistribution(['a','b'],i?'b':'a').probabilities.a);
const memo=new Map<number,number>();
const powers=Array.from({length:8},(_,i)=>9**i);
const count=(code:number,i:number)=>Math.floor(code/powers[i])%9;
function payoff(code:number,role:number){
  return terminalEvidenceValue([0,1,2,3].map(i=>count(code,4*role+i)));
}
function afterPair(code:number,n:number,role:number,x:number):number{
  const j=4*role+2*x;
  const p=(1+count(code,j+1))/(2+count(code,j)+count(code,j+1));
  return (1-p)*continuation(code+powers[j],n)+p*continuation(code+powers[j+1],n);
}
function firstValue(code:number,n:number,role:number,skip:number){
  let value=0;
  for(const x of [0,1]){
    const delta=afterPair(code,n,role,x)-skip;
    // The third action can prefer the other role if finishing this pair
    // has adverse expected value, but cannot eliminate random exploration.
    const a=role?1-probabilities[0]:probabilities[0];
    const b=role?1-probabilities[1]:probabilities[1];
    value+=.5*Math.max(a*delta,b*delta);
  }
  return value;
}
function continuation(code:number,n:number):number{
  const key=code*9+n;
  const cached=memo.get(key);
  if(cached!==undefined)return cached;
  let v:number;
  if(n===0)v=Math.max(payoff(code,0),payoff(code,1));
  else{
    const skip=continuation(code,n-1);
    const a=firstValue(code,n-1,0,skip),b=firstValue(code,n-1,1,skip);
    v=skip+Math.max(...probabilities.map(p=>p*a+(1-p)*b));
  }
  memo.set(key,v);
  return v;
}

/** Shared action budget. Future opportunities are priced under a reference
 * policy maximizing deployment value. Only the current opportunity cost
 * is charged here. All realized costs are charged at settlement. */
export function sharedQuote(scopes:readonly string[],labels:Role<Label[]>,scores:Role<number>){
  const prefix=history(scopes,labels,scores);
  const {tick,counts,futureBlocks}=prefix;
  const cells=scopes.flatMap(s=>counts[s]);
  if(cells.reduce((n,x)=>n+x,0)>Math.floor(tick/4)||
     Array.from({length:tick},(_,i)=>i).some(i=>scopes.every(s=>labels[s][i]!==null)))
    throw Error('shared pair requires action-only evidence');
  const code=cells.reduce((n,x,i)=>n+powers[i]*x,0);
  const skip=continuation(code,futureBlocks);
  const quotes=table(scopes,s=>{
    const role=scopes.indexOf(s),anchor=labels[s][tick-2];
    if(tick%4===0)return quote(firstValue(code,futureBlocks,role,skip));
    if(tick%4===2&&anchor!==null)return quote(afterPair(code,futureBlocks,role,Number(anchor))-skip);
    return 0;
  });
  return {version:SHARED,...prefix,baseline:quote(skip),...preference(scopes,scores,quotes)};
}
