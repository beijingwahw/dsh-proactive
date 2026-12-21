import {fileDigest,type FileChangeRecord} from './file-change-contract.js';
import {FILE_TASK_DISCOUNTS} from './file-task-discounts.js';
import {trackingBelief,type FileTaskMemorySnapshot} from './file-task-memory.js';
import {sampleFileAction,type FileActionRandomization} from './file-action-sampling.js';

import {isViabilityRule,viabilityProof,type ViabilityRule} from './file-reference-viability.js';

export type SuffixRule=ViabilityRule|'reference-suffix.v1'|'suffix-free.v1';
export function isSuffixRule(rule:unknown):rule is SuffixRule {
  return isViabilityRule(rule)||rule==='reference-suffix.v1'||rule==='suffix-free.v1';
}

type Tracking=Extract<FileTaskMemorySnapshot,{version:'tracking-task-evidence.v1'}>;
type Predictions=Record<string,number>;
interface SuffixDecision {
  version:SuffixRule;
  source:string;
  rescue:string;
  scope:string;
  followUps:string[];
  referencePreferred:string;
  extraPreferred:string;
  conditional:number;
  reason:'use'|'protect'|'unresolved';
  applied:boolean;
  assumedSuccess:string|null;
  priorDecisionId:string|null;
  protectedPreferred:string|null;
  viability?:ReturnType<typeof viabilityProof>;
}

/** Keep the no-read tracking filter in the existing learner. The extra
 * verified action label has its own forecast and can affect only the declared
 * suffix. A hypothetical hidden result never enters either filter. */
export function suffixDecision(rule:SuffixRule, scopes:readonly string[], prefix:readonly FileChangeRecord[],
    remaining:number, memory:FileTaskMemorySnapshot, preferred:string,
    rank:(p:Predictions)=>string):SuffixDecision|undefined {
  if(remaining>(isViabilityRule(rule)?4:2))return;
  const i=prefix.findIndex(r=>r.task.phase==='eval'&&r.information?.observation);
  if(i<0)return;
  const origin=prefix[i], read=origin.information!.observation!, observed=origin.observation;
  const ref=origin.decision.context.referenceAction as {rule:string;scope:string}|undefined;
  const scope=origin.decision.chosenModel;
  if(!ref||ref.rule!==rule||ref.scope!==read.scope||read.scope===scope||read.qualifies||
      !origin.applied||!origin.verdict?.conditionalEligible||origin.verdict.goalAchieved!==true||
      !observed||observed.at>origin.task.deadlineAt||read.at>origin.task.deadlineAt||
      read.bytes!==observed.files[read.scope]||
      fileDigest(read.bytes)===fileDigest(origin.baseline[read.scope]))return;
  const before=origin.priorDecision!.context.conditionalEvidence as Tracking;
  if(before.version!=='tracking-task-evidence.v1'||memory.version!==before.version)
    throw Error('suffix policy requires tracking evidence');
  const keep=FILE_TASK_DISCOUNTS[memory.halfLifeTasks-1];
  const project=trackingBelief.project, condition=trackingBelief.condition;
  const followUps:string[]=[];
  let extra=project(condition(before.arms[scope],true),keep);
  for(const r of prefix.slice(i+1)){
    if(r.applied&&r.verdict?.conditionalEligible&&r.decision.chosenModel===scope){
      extra=condition(extra,r.verdict.goalAchieved!);
      followUps.push(r.decision.id);
    }
    extra=project(extra,keep);
  }
  const conditional=trackingBelief.probability(extra);
  const decision:SuffixDecision={version:rule,source:read.decisionId,rescue:origin.decision.id,scope,followUps,
    referencePreferred:preferred,extraPreferred:rank({[scope]:conditional}),conditional,
    reason:'use',applied:true,assumedSuccess:null,priorDecisionId:null,protectedPreferred:null};
  if(prefix.slice(i+1).some(r=>!r.applied||!r.priorDecision||!r.observation||
      r.observation.at>r.task.deadlineAt||typeof r.verdict?.goalAchieved!=='boolean'))
    return {...decision,reason:'unresolved',applied:false};
  if(isViabilityRule(rule)){
    // Only a bound, timely artifact makes a changed file's label observable.
    // A goal miss due to infrastructure is not a negative validity label.
    if(prefix.some(r=>!r.applied||!r.verdict||!r.observation||r.observation.at>r.task.deadlineAt||
        (!r.verdict.conditionalEligible&&r.verdict.reason!=='unchanged-file')))
      return {...decision,reason:'unresolved',applied:false};
    if(rule==='viable-free.v1')return decision;
    const viability=viabilityProof(scopes,prefix,i,remaining,memory,keep);
    return viability.safe.includes(decision.extraPreferred)?{...decision,viability}:
      {...decision,viability,reason:'protect',applied:false,protectedPreferred:viability.safe[0]};
  }
  if(remaining!==1||rule==='suffix-free.v1'||i===prefix.length-1)return decision;

  const last=prefix.at(-1)!, prior=last.priorDecision!;
  const previous=prior.context.suffix as SuffixDecision;
  if(previous?.rescue!==decision.rescue)throw Error('missing preceding suffix decision');
  decision.priorDecisionId=prior.id;
  const draw=last.decision.context.actionRandomization as FileActionRandomization;
  const reference=sampleFileAction(scopes,previous.referencePreferred,draw.numerator).chosen;
  if(reference===last.decision.chosenModel||last.verdict?.goalAchieved===true)return decision;
  if(!last.verdict!.changed[reference])return decision;

  // Only a success on the unselected, changed file could have spent the
  // single saved hit. Compute precisely that continuation's ranking. Both
  // actions see identical change bits. Do not use verifier-only acceptance.
  const priorMemory=prior.context.conditionalEvidence as Tracking;
  const assumed=Object.fromEntries(scopes.map(s=>{
    const a=priorMemory.arms[s];
    const next=project(s===reference?condition(a,true):a,keep);
    return [s,trackingBelief.probability(next)];
  }));
  return {...decision,reason:'protect',applied:false,assumedSuccess:reference,protectedPreferred:rank(assumed)};
}
