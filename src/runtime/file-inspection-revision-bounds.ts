import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { VALID_CONFIG_CHANGE_CONTRACT as goal, FILE_INFORMATION_COST } from './file-change-contract.js';
import { inspectionSample } from './file-inspection-design.js';

type Revision = {
  tenant: string;
  protocol: string;
  source: string;
  date: string;
  snapshots: [string,string];
  normalization: string;
  metric: typeof goal.version;
};
type RecordInput = {
  receipt: string;
  revision: Revision;
  order: 0 | 1;
  draw: number;
  observed: 0 | 1;
  hit: boolean;
  inspected: boolean | null;
  selected: number;
  direct: number;
  target: [number,number,number,number];
};
const states = [[false,false],[false,true],[true,false],[true,true]];
const digest = (x: string) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const action = (a:number) => Number.isInteger(a) && a>=0 && a<4;
function identity(r:Revision) {
  if (!r || typeof r.tenant!=='string' || !r.tenant.trim() || !digest(r.protocol) || !digest(r.source) ||
      !digest(r.normalization) || r.metric!==goal.version || !Array.isArray(r.snapshots) ||
      r.snapshots.length!==2 || !Array.from(r.snapshots).every(s=>typeof s==='string' && /^[0-9a-f]{40}$/.test(s)) ||
      typeof r.date!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.date) ||
      !Number.isFinite(Date.parse(r.date)) || new Date(r.date).toISOString().slice(0,10)!==r.date)
    throw Error('invalid revision identity');
  return JSON.stringify([r.tenant,r.protocol,r.source,r.date,...r.snapshots,r.normalization,r.metric]);
}

function value(a:number, draw:number, bits:boolean[]) {
  const first=a%2;
  const cut=a>=2 && !bits[first] ? Math.floor(grid/20) : Math.floor(19*grid/20);
  const hit=bits[first^Number(draw>=cut)];
  return (goal.benefit+goal.failedGoal)*Number(hit)-Number(a>=2)*FILE_INFORMATION_COST;
}

/** Offline, on authenticated disclosures only. A receipt denotes one stream
 * and decision. Inputs must be independent of each test menu draw except for
 * the observed facts and selected action. The archive fixes both file bits,
 * the dispatch draw is exogenous and the objective adds across streams.
 * Bounds are conditional on this contract. Never pool mutable tool results. */
export function revisionBounds(rows: readonly RecordInput[]) {
  if (!Array.isArray(rows) || !rows.length) throw Error('empty revision sample');
  const ids=new Set<string>();
  const groups=new Map<string,{known:Map<number,boolean>; scores:number[]; revision:Revision}>();
  for (const x of rows as readonly RecordInput[]) {
    if (!x || !digest(x.receipt) || ids.has(x.receipt)) throw Error('invalid or duplicate receipt');
    ids.add(x.receipt);
    const key=identity(x.revision);
    if (![0,1].includes(x.order) || !action(x.selected) || !action(x.direct) ||
        !Array.isArray(x.target) || x.target.length!==4 ||
        !Array.from(x.target).every(v=>Number.isSafeInteger(v) && v>=0 && v<=grid) ||
        x.target.reduce((s,v)=>s+v,0)!==grid || (x.selected!==x.direct && !x.target[x.selected]))
      throw Error('invalid revision contrast');
    validateFileActionDraw(x.draw);
    inspectionSample({draw:x.draw,chosen:x.observed,inspected:x.inspected,hit:x.hit},x.selected%2,x.selected>=2);
    const g=groups.get(key) ?? {known:new Map<number,boolean>(),scores:states.map(()=>0),revision:x.revision};
    groups.set(key,g);
    const bind=(local:number,v:boolean)=>{
      const site=local^x.order;
      if (g.known.has(site) && g.known.get(site)!==v) throw Error('conflicting revision measurements');
      g.known.set(site,v);
    };
    bind(x.observed,x.hit);
    if(x.inspected!==null)bind(x.selected%2,x.inspected);
    states.forEach((z,i)=>{
      const bits=x.order ? [z[1],z[0]] : z;
      const base=value(x.direct,x.draw,bits);
      g.scores[i]+=x.target.reduce((s,c,a)=>s+c/grid*(value(a,x.draw,bits)-base),0);
    });
  }
  const unresolved=[];
  let low=0,high=0,paired=0;
  for (const {known,scores,revision} of groups.values()) {
    if (known.size===2) paired++;
    const compatible=scores.filter((_,i)=>Array.from(known).every(([j,x])=>states[i][j]===x));
    const min=Math.min(...compatible),max=Math.max(...compatible);
    low+=min;
    high+=max;
    if(max>min)unresolved.push({revision:structuredClone(revision),site:known.has(0)?1:0,
      reduction:max-min,low:min,high:max});
  }
  unresolved.sort((a,b)=>b.reduction-a.reduction);
  return {interval:[low,high],paired,groups:groups.size,unresolved};
}

/** One-step diagnostic for the two-policy choice on this fixed archive.
 * Each group has at most one unknown bit. Revealing it pins either endpoint
 * of that group's contrast. A common, certain audit cost is charged once.
 * No authority to read, to deploy, or to generalize to future revisions. */
export function auditDecision(bounds: ReturnType<typeof revisionBounds>, price: number) {
  if (!Number.isFinite(price) || price<0) throw Error('invalid audit price');
  function solve(lo:number,hi:number) {
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo>hi+1e-9)
      throw Error('invalid revision interval');
    if (hi<=0) return {loss:0,alternativeProbability:0};
    if (lo>=0) return {loss:0,alternativeProbability:1};
    const alternativeProbability=hi/(hi-lo);
    return {loss:-lo*alternativeProbability,alternativeProbability};
  }
  const [lo,hi]=bounds.interval;
  const current=solve(lo,hi);
  const options=bounds.unresolved.map(x=>{
    const lower=solve(lo,hi-x.reduction);
    const upper=solve(lo+x.reduction,hi);
    const residual=Math.max(lower.loss,upper.loss);
    return {revision:structuredClone(x.revision),site:x.site,residual,
      netReduction:current.loss-residual-price};
  });
  const best=options.sort((a,b)=>b.netReduction-a.netReduction)[0];
  return {...current,read:best && best.netReduction>1e-10 ? best : null};
}
