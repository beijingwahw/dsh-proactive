import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import type { Comparison, PairMass } from './file-paired-switch.js';

const modes = ['gate','track','blend','masked','frozen','reset','shuffle','static','noRead'] as const;
type Mode = typeof modes[number];
export type EvidenceConfig = {rule:'paired-evidence.v1'; coins:number[]} & (
  {mode:'shuffle'; swaps:number[]} | {mode:Exclude<Mode,'shuffle'>; swaps?:never}
);
export function validEvidence(cfg:EvidenceConfig) {
  if (!modes.includes(cfg.mode) || !Array.isArray(cfg.coins) || cfg.coins.length!==16) return false;
  for (const v of cfg.coins) validateFileActionDraw(v);
  if (cfg.mode!=='shuffle') return cfg.swaps===undefined;
  return Array.isArray(cfg.swaps) && cfg.swaps.length===96 && Array.from(cfg.swaps).every(v=>v===0||v===1);
}

export type EvidenceLogs = number[] | null;
const high=Math.floor(19*grid/20)/grid;
const threshold=10;

// All tables use stable role order. A is the training winner, B its rival.
// H0 says B's conditional success probability never exceeds A's before
// each fresh draw. No test of a time average or of cumulative returns.
function projection(q:PairMass, a:number, sampled0:number|null) {
  if (q[1+a]<=q[2-a]) return q;
  if (sampled0===null) {
    // With fair inspection, swapping discordant cells preserves the total
    // chance of observing both. Singleton margins project to their midpoint.
    const mid=(q[1]+q[2])/2;
    return [q[0],mid,mid,q[3]] as PairMass;
  }
  // Only one random action is observed. The joint dependence is immaterial.
  const r=q[3]+sampled0*q[2]+(1-sampled0)*q[1];
  return [(1-r)**2,r*(1-r),r*(1-r),r*r] as PairMass;
}

export function planChallenge(mode:Mode, p:Comparison, logs:EvidenceLogs, draw:number|null) {
  if (draw!==null) validateFileActionDraw(draw);
  const a=p.reference;
  const capital=logs===null?null:logs.reduce((x,v)=>x+Math.exp(v)/3,0);
  const proposing=p.shadow[1+a]>p.shadow[2-a]+1e-12;
  const authorized=capital!==null&&capital>=threshold&&proposing;
  const preferred=mode==='track'?p.proposal:mode==='blend'||mode==='reset'||mode==='static'?p.preferred:
    mode!=='frozen'&&authorized?1-a:a;
  const sampled0=draw===null?(preferred===0?high:1-high):null;
  function independent(x:number):PairMass {
    const y=1-x;
    return [x*y,a===0?y*y:x*x,a===0?x*x:y*y,x*y];
  }
  const tests=[p.shadow,independent(.3),independent(.1)].map(q=>({
    alternative:q, boundary:projection(q,a,sampled0)
  }));
  return {version:'paired-conditional.v1',threshold,logs,capital,proposing,authorized,preferred,tests,
    channel:draw===null?'action':mode==='masked'?'inspection':'partial-pair',
    draw,grid,first:draw===null?preferred:Number(draw>=grid/2)};
}

export type Challenge = ReturnType<typeof planChallenge>;
function probability(p:PairMass, labels:(boolean|null)[]) {
  if (labels[0]===null) return labels[1]?p[1]+p[3]:p[0]+p[2];
  if (labels[1]===null) return labels[0]?p[2]+p[3]:p[0]+p[1];
  return p[2*Number(labels[0])+Number(labels[1])];
}

// The observation kernel (including redirection) cancels in each ratio.
// Incomplete or stale observations kill the entire test, even if the
// operational action was successful. Never restart it on a later success.
export function resolveChallenge(c:Challenge, labels:(boolean|null)[], valid:boolean) {
  const missing={logs:null,factors:null};
  const {logs}=c;
  if (logs===null || !valid) return missing;
  if (labels.length!==2 || !Array.from(labels).every(y=>typeof y==='boolean'||y===null) ||
      (c.channel==='action'?labels.filter(y=>y!==null).length!==1:
        labels[c.first]===null || (c.channel==='inspection'&&labels[1-c.first]!==null))) return missing;
  const factors=c.tests.map(t=>probability(t.alternative,labels)/probability(t.boundary,labels));
  return {logs:logs.map((v,i)=>v+Math.log(factors[i])),factors};
}
