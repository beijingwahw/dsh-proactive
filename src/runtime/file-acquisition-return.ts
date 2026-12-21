import {isAuditRule} from './file-audit-timing.js';
import {isSuffixRule} from './file-reference-suffix.js';
import { createHash } from 'node:crypto';
import { FILE_ACTION_GRID, fileActionDistribution } from './file-action-sampling.js';
import { FILE_CHANGE_CONTRACT, FILE_INFORMATION_COST, type FileChangeRecord, type FileLearningMode } from './file-change-contract.js';

const rules = ['never', 'after-quiet', 'after-active', 'always'] as const;
type Rule = typeof rules[number];
type Context = 'quiet' | 'active' | 'unavailable';
import type { PairedReadRule } from './file-paired-read.js';
import type { FilePlanningProjection, FilePlanningScenario } from './file-lookahead-policy.js';
import { isResponsiveRead, type FileStoppingRule, type FileReferenceRule } from './file-multi-window.js';
import { reviewsRead, type ReviewedRead } from './file-read-review.js';
import {isJointRule, type JointRule} from './file-joint-goal.js';
import {isTemporalRule,type TemporalRule} from './file-temporal-goal.js';
export type FileAcquisitionRule = 'adaptive-window-budget.v1' | 'adaptive-window-budget.v2' | TemporalRule | JointRule | ReviewedRead | FileReferenceRule | FileStoppingRule | PairedReadRule | 'verified-excess-return.v1' | 'previous-quiet-read.v1' | 'forecast-reserve.v1' | 'next-task-evidence.v1' | 'four-successor-evidence.v1' | 'neglected-evidence.v1';

export function isStoppingRule(rule:FileAcquisitionRule|undefined):rule is FileStoppingRule {
  return rule==='one-read-stopping.v1'||rule==='one-read-consume.v1'||isResponsiveRead(rule);
}

export function isReferenceRule(rule:FileAcquisitionRule|undefined):rule is FileReferenceRule {
  return isAuditRule(rule)||isSuffixRule(rule)||rule==='reference-read.v1'||rule==='reference-ungated.v1'||rule==='reference-all.v1';
}

export function usesPricedInspection(rule:FileAcquisitionRule|undefined) {
  return isTemporalRule(rule)||isJointRule(rule)||isStoppingRule(rule)||isReferenceRule(rule);
}

export function usesSingleReadPlan(rule:FileAcquisitionRule|undefined) {
  return usesPricedInspection(rule)||locksCurrentAction(rule);
}

export function locksCurrentAction(rule:FileAcquisitionRule|undefined) {
  return rule==='next-task-evidence.v1'||rule==='four-successor-evidence.v1'||rule==='neglected-evidence.v1'||reviewsRead(rule);
}

interface FutureLabelInput extends FilePlanningProjection {
  change:Record<string,number>;
  acceptance:Record<string,number>;
  baselineAccepted:Record<string,boolean>;
  remainingTasks:number;
  mode:'value'|'always';
}

/** One extra label, with the current action distribution locked in advance.
 * Compare both next-action laws against the SAME conditional outcome model.
 * A forecast revision without a decision change contributes exactly zero. */
export function chooseFutureLabel(input:FutureLabelInput, project:(scenario:FilePlanningScenario)=>FilePlanningProjection) {
  const scopes=Object.keys(input.predictions);
  const check=(p:Record<string,number>,law=false)=>{
    if(!p || Object.keys(p).join('\0')!==scopes.join('\0') ||
       Object.values(p).some(x=>!Number.isFinite(x)||x<0||x>1) ||
       law && Math.abs(Object.values(p).reduce((n,x)=>n+x,0)-1)>1e-12)
      throw Error('missing or invalid future-label probabilities');
  };
  if(scopes.length!==2||!['value','always'].includes(input.mode)||!Number.isSafeInteger(input.remainingTasks)||
      input.remainingTasks<1||input.remainingTasks>128||scopes.some(s=>typeof input.baselineAccepted[s]!=='boolean'))
    throw Error('invalid future-label plan');
  check(input.predictions);check(input.probabilities,true);check(input.change);check(input.acceptance);
  const keys=['none',...scopes.map(s=>'inspect:'+s)];
  const current=scopes.reduce((n,s)=>n+input.predictions[s]*input.probabilities[s],0);
  const predictions=Object.fromEntries(keys.map(k=>[k,current]));
  const nextGoalLift=Object.fromEntries(keys.map(k=>[k,0]));
  const extraLabelProbability=Object.fromEntries(keys.map(k=>[k,0]));
  let projections=0;
  if(input.remainingTasks>1)for(let state=0;state<9;state++){
    const changed:Record<string,boolean>={},accepted:Record<string,boolean>={};
    let mass=1;
    for(const [i,s] of scopes.entries()){
      const code=i===0?state%3:Math.floor(state/3), pc=input.change[s], pa=input.acceptance[s];
      mass*=code===0?1-pc:pc*(code===1?1-pa:pa);
      changed[s]=code!==0;
      accepted[s]=code===0?input.baselineAccepted[s]:code===2;
    }
    for(const [i,actionScope] of scopes.entries()){
      const other=scopes[1-i],weight=mass*input.probabilities[actionScope];
      // Querying the action scope duplicates its label. An unchanged file
      // provides no new conditional evidence, even if it was inspected.
      if(!changed[other]||weight===0)continue;
      const key='inspect:'+other;
      const evaluate=(observedScopes:string[])=>{
        const result=project({changed:{...changed},accepted:{...accepted},actionScope,observedScopes});
        projections++;check(result.predictions);check(result.probabilities,true);
        return result;
      };
      const actionLabels=changed[actionScope]?[actionScope]:[];
      const blind=evaluate(actionLabels),informed=evaluate([other,...actionLabels]);
      extraLabelProbability[key]+=weight;
      nextGoalLift[key]+=weight*scopes.reduce((sum,s)=>sum+informed.predictions[s]*
        (informed.probabilities[s]-blind.probabilities[s]),0);
    }
  }
  const predictedGain=Object.fromEntries(keys.map(k=>[k,k==='none'?0:10.5*nextGoalLift[k]-FILE_INFORMATION_COST]));
  const best=predictedGain[keys[2]]>predictedGain[keys[1]]+1e-12?keys[2]:keys[1];
  const selected=input.remainingTasks>1&&(input.mode==='always'||predictedGain[best]>1e-12)?best:'none';
  return {selected,predictions,predictedGain,probabilities:Object.fromEntries(keys.map(k=>[k,Number(k===selected)])),
    plan:{version:'next-task-evidence.v1' as const,remainingTasks:input.remainingTasks,projections,
      currentActionLocked:true,extraLabelProbability,nextGoalLift,returnBoundClaimed:false,
      consumer:'full-label-learning',continuation:'next-task-without-inspection'}};
}

/** Marginal value of one read for the remaining windows *after* this one.
 * Future positive net margins are modeled as independent draws from past
 * pre-observation forecasts. No counterfactual success labels are needed. */
export function reserveInspection(values: readonly number[], remainingTasks: number, slots: number): number {
  if (![remainingTasks, slots].every(x => Number.isSafeInteger(x) && x >= 1 && x <= 128)
      || values.length > 32 || values.some(x => !Number.isFinite(x) || x < 0 || x > 10.5))
    throw Error('invalid forecast reservation');
  if (!values.length || slots >= remainingTasks) return 0;
  const future = new Float64Array(slots + 1);
  for (let t = 1; t < remainingTasks; t++) {
    // Descending capacity preserves both previous-horizon terms.
    for (let b = slots; b > 0; b--) {
      let value = 0;
      for (const gain of values) value += Math.max(future[b], gain + future[b-1]);
      future[b] = value / values.length;
    }
  }
  return Math.max(0, future[slots] - future[slots-1]);
}

export function chooseReservedInspection(prefix: readonly FileChangeRecord[], remainingTasks: number,
    remainingReads: number, gains: Record<string,number>, mode: FileLearningMode) {
  const sources: string[] = [], opportunities: number[] = [];
  const frozen = mode === 'frozen' || mode === 'static';
  for (let i = prefix.length - 1; mode !== 'reset' && i >= 0 && sources.length < 32; i--) {
    const record = prefix[i];
    if (frozen && record.task.phase !== 'train') continue;
    const decision = record.information?.decision;
    if (!decision?.candidates || decision.candidates.length < 2) continue;
    const margins = decision.context.predictedGain as Record<string,number>;
    sources.push(decision.id);
    opportunities.push(Math.max(0, ...decision.candidates.map(key => margins[key])));
  }
  const reservationValue = reserveInspection(opportunities, remainingTasks, remainingReads);
  const best = Object.keys(gains).reduce((a,b) => gains[b] > gains[a] ? b : a);
  const selected = gains[best] > reservationValue + 1e-12 ? best : 'none';
  return {version:'forecast-reserve.v1' as const, sources, opportunities,
    remainingTasks, remainingReads, reservationValue, selected};
}

function fires(rule: Rule, context: Context) {
  return rule === 'always' || rule === 'after-quiet' && context === 'quiet' || rule === 'after-active' && context === 'active';
}

function observed(record: FileChangeRecord | undefined, scopes: readonly string[], at: number) {
  if (!record?.applied) return null;
  const {observation, verdict} = record.originalResult ?? record;
  if (!observation || !verdict || typeof verdict.goalAchieved !== 'boolean' ||
      !['unchanged-file', 'verified-changed-content'].includes(verdict.reason) ||
      observation.at > at || observation.at > record.task.deadlineAt ||
      scopes.some(s => typeof verdict.changed[s] !== 'boolean')) return null;
  const info = record.information;
  if (!info || (info.decision.chosenModel === 'none' ? info.attempts !== 0 :
      info.attempts !== 1 || !info.observation || info.decision.chosenModel !== 'inspect:' + info.observation.scope ||
      info.observation.at > observation.at || info.observation.bytes !== observation.files[info.observation.scope])) return null;
  return scopes.map(s => verdict.changed[s]!);
}

function previousContext(record: FileChangeRecord | undefined, scopes: readonly string[], at: number): Context {
  const bits = observed(record, scopes, at);
  return bits === null ? 'unavailable' : bits.some(Boolean) ? 'active' : 'quiet';
}

export function choosePreviousQuietRead(scopes: readonly string[], last: FileChangeRecord | undefined, at: number) {
  const context = previousContext(last, scopes, at);
  return {version:'previous-quiet-read.v1' as const, context, source:last?.decision.id ?? null,
    selected:context === 'quiet' ? 'inspect:' + scopes[0] : 'none'};
}

/** Estimate a finite set of read rules on the immutable original action laws.
 * Alternative returns assume a stable file revision and a timely bound manifest
 * on either scope. Only actual business verdicts enter the execution ledger. */
export function chooseVerifiedAcquisition(scopes: readonly string[], prefix: readonly FileChangeRecord[], at: number, mode: FileLearningMode) {
  if (scopes.length !== 2 || scopes[0] === scopes[1]) throw Error('two distinct native scopes required');
  const context = previousContext(prefix.at(-1), scopes, at);
  const source = prefix.at(-1)?.decision.id ?? null;
  const frozen = mode === 'frozen' || mode === 'static';
  const indices: number[] = [];
  for (let i = prefix.length - 1; mode !== 'reset' && i >= 0 && indices.length < 32; i--) {
    if (!frozen || prefix[i]!.task.phase === 'train') indices.push(i);
  }
  indices.reverse();
  const laws = scopes.map(s => fileActionDistribution(scopes, s).probabilities);
  const rows = indices.map(i => {
    const record = prefix[i]!, prior = record.priorDecision ?? record.decision;
    const law = prior.behaviorProbabilities;
    const supported = law && Object.keys(law).length === 2 && laws.some(p => scopes.every(s => p[s] === law[s]));
    return {id:record.decision.id, priorId:prior.id, operationId:record.operationId,
      context:previousContext(prefix[i-1], scopes, prior.at), law:supported ? law : null, bits:observed(record, scopes, at)};
  });
  const sources = rows.map(r => ({decisionId:r.id, priorId:r.priorId, operationId:r.operationId}));
  const missing = rows.filter(r => !r.bits || !r.law).map(r => r.id);
  const header = {version:'verified-excess-return.v1' as const, context, source, sources, missing};
  if (!rows.length || missing.length) return {...header, status:rows.length ? 'incomplete-window' : 'empty-window',
    net:null, winner:'never' as Rule, selected:'none'};
  // Shuffle whole verified outcomes across the same frozen contexts and action laws.
  const labels = rows.map((row, i) => ({bits:row.bits!, key:mode === 'shuffled' ?
    createHash('sha256').update(JSON.stringify(['return-shuffle.v1', at, i])).digest('hex') : ''}));
  if (mode === 'shuffled') labels.sort((a,b) => a.key.localeCompare(b.key));
  const sums = {never:0n, 'after-quiet':0n, 'after-active':0n, always:0n};
  const grid = BigInt(FILE_ACTION_GRID);
  const hitTenths = BigInt(10 * (FILE_CHANGE_CONTRACT.benefit + FILE_CHANGE_CONTRACT.failedGoal));
  const readTenths = BigInt(10 * FILE_INFORMATION_COST);
  for (const [i,row] of rows.entries()) {
    const bits = labels[i]!.bits;
    // A paid exact read of the first scope makes the other preferable iff the
    // first did not change. With equal labels, either choice has equal payoff.
    const after = laws[bits[0] ? 0 : 1]!;
    let deltaCells = 0;
    for (const [j,s] of scopes.entries()) if (bits[j]) deltaCells += (after[s]! - row.law![s]!) * FILE_ACTION_GRID;
    const gain = hitTenths * BigInt(deltaCells) - readTenths * grid;
    for (const rule of rules) if (fires(rule, row.context)) sums[rule] += gain;
  }
  const winner = rules.reduce((best,rule) => sums[rule] > sums[best] ? rule : best);
  const net = Object.fromEntries(rules.map(rule => [rule, Number(sums[rule]) / (10 * FILE_ACTION_GRID)]));
  return {...header, status:'scored', net, winner, selected:fires(winner,context) ? 'inspect:' + scopes[0] : 'none'};
}
