import { fileActionDistribution } from './file-action-sampling.js';
import { FILE_CHANGE_CONTRACT as tariff, FILE_INFORMATION_COST as price } from './file-change-contract.js';

export interface ReviewFact { id: string; role: 0 | 1; hit: boolean }
export interface ReviewedLabel { index: number; hit: boolean }

const high = fileActionDistribution(['s0','s1'], 's0').probabilities.s0;
const scale = (tariff.benefit + tariff.failedGoal) * 64 * (2 * high - 1);
const cells: number[][] = [];
for (const x of [.1,.3,.5,.7,.9]) for (const y of [.1,.3,.5,.7,.9]) {
  for (const edge of [Math.max(0,x+y-1),x*y,Math.min(x,y)]) {
    const z = .25*x*y + .75*edge;
    cells.push([1-x-y+z,y-z,x-z,z]);
  }
}
const sum = (v: number[]) => v.reduce((a,b) => a+b,0);
const normalize = (v: number[]) => {
  const s = sum(v);
  if (!(s > 0)) throw Error('invalid review likelihood');
  return v.map(p => p/s);
};
function marginal(q: number[], fact: ReviewFact) {
  const p = q[2-fact.role] + q[3];
  return fact.hit ? p : 1-p;
}
function joint(mass: number[]) {
  return [0,1,2,3].map(i => sum(cells.map((q,k) => q[i]*mass[k])));
}
function disposition(mass: number[]) {
  const q = joint(mass);
  const rank = Number(q[1] > q[2]+1e-12);
  return { joint:q, rank, predictedHits:64*(q[3]+high*q[2-rank]+(1-high)*q[1+rank]) };
}
function branch(fact: ReviewFact, mass: number[], hit: boolean) {
  const z = fact.role ? 2*Number(hit)+Number(fact.hit) : 2*Number(fact.hit)+Number(hit);
  // The selected label is already in the posterior. Condition the opposite
  // label within each world, never charge the selected likelihood twice.
  const raw = cells.map((q,k) => mass[k]*q[z]/marginal(q,fact));
  return { p:sum(raw), mass:normalize(raw) };
}

function search(facts: readonly ReviewFact[], available: number[], mass: number[], depth: number) {
  const base = disposition(mass);
  const strata = new Set<number>();
  let selected: number | null = null, best = 0;
  const candidates = [];
  if (depth) for (const index of available) {
    const fact = facts[index], key = 2*fact.role+Number(fact.hit);
    if (strata.has(key)) continue;
    strata.add(key);
    const rest = available.filter(i => i !== index);
    let gain = -price, immediate = -price, pass = 0;
    for (const hit of [false,true]) {
      const child = branch(fact,mass,hit);
      if (hit) pass = child.p;
      const after = disposition(child.mass);
      const delta = scale*(after.joint[2-after.rank]-after.joint[2-base.rank]);
      const continuation = depth>1 ? search(facts,rest,child.mass,depth-1).best : 0;
      immediate += child.p*delta;
      gain += child.p*(delta+continuation);
    }
    candidates.push({index,id:fact.id,opposite:1-fact.role,pass,immediate,gain});
    if (gain > best+1e-10) { best=gain; selected=index; }
  }
  return { ...base, depth, candidates, selected, best };
}

/** Offline, fixed exogenous file revisions only. Facts must come from the
 * verified operation in a single ordered training series. This pure planner
 * has no file access and never receives a future outcome. */
export function reviewPlan(facts: readonly ReviewFact[], labels: readonly ReviewedLabel[], depth=2) {
  if (!Array.isArray(facts) || facts.length!==32 || !Array.isArray(labels) || labels.length>8 ||
      (depth!==1 && depth!==2)) throw Error('invalid review window');
  let mass = cells.map(() => 1/cells.length);
  const ids = new Set<string>(), seen = new Set<number>();
  for (const f of facts) {
    if (!f || typeof f.id!=='string' || !f.id || ids.has(f.id) ||
        (f.role!==0 && f.role!==1) || typeof f.hit!=='boolean') throw Error('invalid training fact');
    ids.add(f.id);
    mass = normalize(cells.map((q,i) => mass[i]*marginal(q,f)));
  }
  for (const r of labels) {
    if (!r || !Number.isInteger(r.index) || r.index<0 || r.index>=32 ||
        seen.has(r.index) || typeof r.hit!=='boolean') throw Error('invalid reviewed label');
    seen.add(r.index);
    mass = branch(facts[r.index],mass,r.hit).mass;
  }
  const remaining = 8-labels.length;
  const plan = search(facts,facts.map((_,i)=>i).filter(i=>!seen.has(i)),mass,Math.min(depth,remaining));
  const actions = ['stop',...plan.candidates.map(c=>String(c.index))];
  const chosen = plan.selected===null ? 'stop' : String(plan.selected);
  return { version:'paired-review.v1', unit:'work-credit', price, remaining, horizon:64,
    ...plan, probabilities:Object.fromEntries(actions.map(k=>[k,Number(k===chosen)])) };
}
