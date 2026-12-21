import type {CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';
import type {TemporalGoal} from './file-temporal-goal.js';
import {archivedCells,archivedDigest} from './file-archived-values.js';
import {FILE_INFORMATION_COST} from './file-change-contract.js';

export type ArchiveRule='archived-value.v1'|'archived-shift.v1'|'archived-first.v1';
export function isArchiveRule(x:unknown):x is ArchiveRule{
  return x==='archived-value.v1'||x==='archived-shift.v1'||x==='archived-first.v1';
}

/** Price a read for its impact on ALL later actions, holding today's law
 * fixed. The table is derived from paired verified-file replays with known
 * exogenous revisions. It cannot be fit from bandit observations alone. */
export function planArchived(d:CounterfactualDecisionReceipt,g:Extract<TemporalGoal,{version:'markov-evidence.v1'}>,h:number,rule:ArchiveRule,masked:boolean){
  const scopes=d.candidates!, [a,b]=g.arms;
  const stage=h>8?'early':'late';
  const gap=Math.abs((a.wins+1)*(b.n+2)-(b.wins+1)*(a.n+2));
  const kind=a.wins+b.wins===0?'empty':10*gap<=(a.n+2)*(b.n+2)?'close':'apart';
  const variant=rule==='archived-shift.v1'?'shifted':'learned';
  const cells=scopes.map(scope=>{
    const role=scope===g.preferred?'preferred':'other';
    const key=[variant,stage,kind,role].join('/');
    const row=archivedCells[key];
    if(!row)throw Error('missing archived return estimate');
    return {key,...row};
  });
  const preferred=Number(scopes[1]===g.preferred);
  const unavailable=h===1?'terminal':
    !g.archiveClock||g.tick+h!==24?'clock':
    a.n+b.n!==g.tick?'incomplete':
    a.active||b.active?'temporal':null;
  const scheduled=rule==='archived-first.v1';
  const eligible=cells.map(c=>c.blocks>=2&&c.minimum!==null&&c.minimum>0&&c.net>0);
  const gains=cells.map(c=>unavailable==='terminal'?-FILE_INFORMATION_COST:unavailable?null:c.net);
  const best=eligible[1]&&(!eligible[0]||cells[1].net>cells[0].net)?1:0;
  const decision=unavailable?-1:scheduled?(h===16?1-preferred:-1):eligible[best]?best:-1;
  const reason=unavailable??(scheduled?(h===16?'scheduled':'passed'):
    eligible[best]?'buy':cells.every(c=>c.blocks<2)?'support':'value');
  // Off-contract histories expose only abstention. A zero-filled forecast
  // for an unidentified alternative would corrupt offline value estimates.
  const keys=unavailable?['none']:['none',...scopes.map(s=>'inspect:'+s)];
  const selected=keys[decision+1];
  const now=scopes.reduce((n,s)=>n+d.predictions[s]!*d.behaviorProbabilities![s],0);
  return {selected,probabilities:Object.fromEntries(keys.map(k=>[k,Number(k===selected)])),
    predictions:Object.fromEntries(keys.map(k=>[k,now])),
    predictedGain:Object.fromEntries(keys.map((k,i)=>[k,i?gains[i-1]!:0])),
    plan:{version:rule,remainingTasks:h,horizon:h,currentActionLocked:true,terminal:h===1,
      consumer:masked?'action-only-feedback.v1':'verified-pair.v1',returnBoundClaimed:false,
      archive:{version:'archived-returns.v1',digest:archivedDigest,variant,stage,kind,reason,
        target:'remaining-logical-net-vs-no-purchase.v1',cells:unavailable?[]:cells}}};
}
