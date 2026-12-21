import type {CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';
import {FILE_ACTION_GRID,fileActionDistribution,validateFileActionDraw} from './file-action-sampling.js';
import {FILE_INFORMATION_COST,VALID_CONFIG_CHANGE_CONTRACT,type FileChangeRecord} from './file-change-contract.js';

import {auditModel,auditDigest} from './file-audit-values.js';

export type AuditLogger='audit-mixture.v1'|'audit-uniform-viable.v1';
export function isAuditLogger(x:unknown):x is AuditLogger {
  return x==='audit-mixture.v1'||x==='audit-uniform-viable.v1';
}
export type AuditSuffixRule=AuditLogger|'audit-learned.v1'|'audit-permuted.v1';
export function isAuditSuffixRule(x:unknown):x is AuditSuffixRule {
  return isAuditLogger(x)||x==='audit-learned.v1'||x==='audit-permuted.v1';
}
export type AuditRule=AuditSuffixRule|'audit-lottery.v1'|'audit-timing.v1';
export function isAuditRule(x:unknown):x is AuditRule {
  return isAuditSuffixRule(x)||x==='audit-lottery.v1'||x==='audit-timing.v1';
}

export function auditVersionSuffix(rule:unknown){
  return isAuditRule(rule)&&rule!=='audit-lottery.v1'?'/audit-model.'+auditDigest:'';
}

const value=VALID_CONFIG_CHANGE_CONTRACT.benefit+VALID_CONFIG_CHANGE_CONTRACT.failedGoal;

/** No access to still-hidden outcomes. Cell is defined by the PREVIOUS
 * selected action and its actual verified result, never by today's draw. */
export function auditCell(preferred:string,last:Pick<FileChangeRecord,'decision'|'verdict'>){
  const hit=last.verdict?.goalAchieved;
  if(typeof hit!=='boolean')throw Error('missing prior audit outcome');
  return (last.decision.chosenModel===preferred?'stay':'switch')+(hit?'-hit':'-miss');
}
/** A mixture of whole stopping times, not a fresh mixture at each task.
 * One unit for each of 16 opportunities and never, plus 3*17 units
 * for the target's first stop (including never). Once the target fires,
 * passing it leaves only the uniform component. A cut is floored at each
 * conditional draw, so consumers must multiply the recorded probabilities.
 */
function loggerChoice(prefix:readonly FileChangeRecord[],rule:AuditLogger,h:number,buy:boolean,numerator:number){
  validateFileActionDraw(numerator);
  const pending=!prefix.slice(8).some(r=>{
    const previous=r.information?.decision.context.auditOffer as {proposal:boolean};
    return previous.proposal;
  });
  const proposal=pending&&buy;
  const bonus=rule==='audit-mixture.v1'&&pending?51:0;
  const cut=Number(BigInt(FILE_ACTION_GRID)*BigInt(1+(proposal?bonus:0))/BigInt(h+1+bonus));
  return {pending,proposal,cut};
}

function loggedWait(r:FileChangeRecord,rule:AuditLogger){
  const d=r.information?.decision;
  const offer=d?.context.auditOffer as {version?:string,proposal?:boolean}|undefined;
  return d?.chosenModel==='none'&&offer?.version===rule&&typeof offer.proposal==='boolean';
}

export function supportedAudit(prefix:readonly FileChangeRecord[],h:number,rule?:AuditRule){
  return h>=1&&h<=16&&prefix.length+h===24&&prefix.every((r,i)=>
    (!isAuditLogger(rule)||i<8||loggedWait(r,rule))&&r.task.phase===(i<8?'train':'eval')&&r.applied&&!!r.observation&&r.observation.at<=r.task.deadlineAt&&
    typeof r.verdict?.goalAchieved==='boolean'&&(r.verdict.conditionalEligible||r.verdict.reason==='unchanged-file'));
}

/** A single stopping opportunity with a positive probability of no purchase.
 * Floor once at the exact 48-bit grid. A conditional hazard differs from
 * the probability of reaching this task with the read still available. */
export function chooseAudit(d:CounterfactualDecisionReceipt,prefix:readonly FileChangeRecord[],
    h:number,rule:AuditRule,numerator?:number){
  const scopes=d.candidates,law=d.behaviorProbabilities;
  if(!scopes||!law||scopes.length!==2)throw Error('missing audit candidates or action probabilities');
  function prediction(scope:string){
    const p=d.predictions[scope];
    if(typeof p!=='number'||!Number.isFinite(p)||p<0||p>1)throw Error('missing pre-action forecast');
    return p;
  }
  const [a,b]=scopes;
  const preferred=law[a]>law[b]?a:b;
  const expected=fileActionDistribution(scopes,preferred).probabilities;
  if(!scopes.every(s=>expected[s]===law[s]))throw Error('invalid audit reference law');
  const now=scopes.reduce((sum,s)=>sum+law[s]*prediction(s),0);
  const common={version:rule,remainingTasks:h,preferred,returnBoundClaimed:false};
  if(!supportedAudit(prefix,h,rule))return {selected:'none',predictions:{none:now},predictedGain:{none:0},
    probabilities:{none:1},plan:{...common,reason:'unsupported'}};
  const last=prefix.at(-1)!;
  const cell=auditCell(preferred,last);
  const key='inspect:'+preferred,other=preferred===a?b:a;
  const middle=law[preferred]-fileActionDistribution(scopes,other).probabilities[preferred];
  if(rule!=='audit-lottery.v1'){
    // A paid success is recorded iff the matched no-read draw would
    // have failed. This model predicts that contrast directly. Do not let
    // shrinkage predict more additional hits than the remaining headroom.
    const variant=rule==='audit-permuted.v1'?'permuted':'learned';
    const entry=auditModel.table.find(x=>x.cell===cell);
    if(!entry)throw Error('unknown audit cell');
    const total=auditModel.table.reduce((sum,x)=>sum+x.weight,0);
    let waitOption=0;
    for(let left=1;left<h;left++){
      waitOption=auditModel.table.reduce((sum,x)=>
        sum+x.weight*Math.max(waitOption,value*x[variant]-FILE_INFORMATION_COST),0)/total;
    }
    // A rescue requires BOTH a failed preferred arm and a successful
    // alternative, under the same middle draw. Apply the sharp upper
    // bound at the original marginals, without assuming independence.
    const upper=middle*Math.min(1-prediction(preferred),prediction(other));
    const forecast=Math.min(entry[variant],upper);
    const buyGain=value*forecast-FILE_INFORMATION_COST;
    const diff=buyGain-waitOption;
    const buy=diff>1e-12;
    if(isAuditLogger(rule)){
      const log=loggerChoice(prefix,rule,h,buy,numerator!);
      const probability=log.cut/FILE_ACTION_GRID;
      return {selected:numerator!<log.cut?key:'none',predictions:{none:now,[key]:now+forecast},
        predictedGain:{none:0,[key]:diff},probabilities:{none:1-probability,[key]:probability},
        plan:{...common,cell,previousDecisionId:last.decision.id,reason:'sample',forecast,
          modelDigest:auditDigest,upper,variant,samples:entry.count,rawForecast:entry[variant],waitOption,buyGain,
          suffixWindows:4,...log}};
    }
    return {selected:buy?key:'none',predictions:{none:now,[key]:now+forecast},
      predictedGain:{none:0,[key]:diff},probabilities:{none:Number(!buy),[key]:Number(buy)},
      plan:{...common,cell,previousDecisionId:last.decision.id,reason:buy?'buy':'wait',forecast,
        modelDigest:auditDigest,upper,variant,samples:entry.count,rawForecast:entry[variant],waitOption,buyGain,
        suffixWindows:rule==='audit-timing.v1'?0:4}};
  }
  const forecast=middle*(1-prediction(preferred))*prediction(other);
  validateFileActionDraw(numerator!);
  const cut=Math.floor(FILE_ACTION_GRID/(h+1));
  const p=cut/FILE_ACTION_GRID;
  return {selected:numerator!<cut?key:'none',predictions:{none:now,[key]:now+forecast},
    predictedGain:{none:0,[key]:value*forecast-FILE_INFORMATION_COST},
    probabilities:{none:1-p,[key]:p},
    plan:{...common,cell,previousDecisionId:last.decision.id,reason:'lottery',cut,forecast}};
}
