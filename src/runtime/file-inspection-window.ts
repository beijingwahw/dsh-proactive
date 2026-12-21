import { fileActionDistribution } from './file-action-sampling.js';
import { VALID_CONFIG_CHANGE_CONTRACT as goal, FILE_INFORMATION_COST } from './file-change-contract.js';
import { planJointInspection, type InspectionBelief } from './file-inspection-joint.js';

const H = fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const L = fileActionDistribution(['s0','s1'],'s1').probabilities.s0;
const tol = 1e-10;
const cost = goal.reasoning + goal.waitPerMs * goal.maxWindowMs + goal.action + goal.verification + goal.failedGoal;
const bit = (z:number, role:number) => (z >> (1-role)) & 1;

/**
 * Expected optimal direct value tomorrow, after spending the block's only
 * read today. Sum by visible outcomes, maximizing *after* grouping them.
 * Rows are latent components shared across dates, not independent redraws.
 */
function withoutRead({cells,weights}:InspectionBelief, action:number, learnPairs:boolean) {
  const first = action % 2;
  const groups = new Map<number, [number,number]>();
  for (const [i,row] of cells.entries()) {
    const direct = [0,1].map(f => (goal.benefit + goal.failedGoal) *
      (row[3] + H*row[2-f] + (1-H)*row[1+f]) - cost);
    for (let z=0; z<4; z++) {
      const cut = action>=2 && learnPairs && !bit(z,first) ? L : H;
      for (const f of [first, 1-first]) {
        const visible = action>=2 && learnPairs && f!==first ? z : 4 + 2*f + bit(z,f);
        const p = weights[i] * row[z] * (f===first ? cut : 1-cut);
        const pay = groups.get(visible) ?? [0,0];
        pay[0] += p * direct[0];
        pay[1] += p * direct[1];
        groups.set(visible,pay);
      }
    }
  }
  return [...groups.values()].reduce((sum,x)=>sum+Math.max(...x),0);
}

/** One inspection expires after two dates. Waiting preserves the entire
 * second-date menu. A read now leaves only direct actions tomorrow.
 * This is an expectation under the input model, not a confidence bound. */
export function planInspectionWindow(beliefs:InspectionBelief[], horizon:1|2, available:boolean,
  learnPairs=true, start=0) {
  if (typeof available!=='boolean' || (horizon===2 && !available)) throw Error('invalid block budget');
  const base = planJointInspection(beliefs,horizon,learnPairs,start);
  const direct = horizon===2 ? beliefs.map(b=>[0,1,2,3].map(k=>withoutRead(b,k,learnPairs))) : [];
  const candidates = base.candidates.filter(c=>available || c.selected===null).map(c=>{
    const next = horizon===1 || c.selected===null ? c.next :
      c.actions.reduce((s,k,j)=>s+direct[j][k],0);
    if (!Number.isFinite(c.now+next)) throw Error('invalid continuation');
    return {...c,next,value:c.now+next};
  });
  const peak = (paid:boolean)=>Math.max(...candidates.filter(c=>(c.selected!==null)===paid).map(c=>c.value));
  const wait = peak(false);
  const query = available ? peak(true) : null;
  const take = query!==null && query-wait>tol;
  const chosen = candidates.findIndex(c=>(c.selected!==null)===take &&
    c.value >= (take ? query! : wait)-tol);
  if (chosen<0) throw Error('empty inspection window');
  return {version:'inspection-window.v1' as const, unit:'work-credit' as const, price:FILE_INFORMATION_COST,
    horizon,available,learnPairs,start,forecasts:base.forecasts,wait,query,
    advantage:query===null ? null : query-wait, candidates,chosen,
    probabilities:candidates.map((_,j)=>Number(chosen===j))};
}
