import { createHash } from 'node:crypto';
import type { CounterfactualDecisionReceipt } from './counterfactual-decision-ledger.js';
import type { FileInformationPolicy } from './file-information-policy.js';
import type {FileInspectionCacheReceipt} from './file-inspection-cache.js';

export const FILE_INFORMATION_COST=0.4;
export const FILE_MISSED_CHANGE_COST=2;
export interface FileInformationObservation {
  version:'file-inspection.v1'|'file-byte-change-inspection.v1'; taskId:string; decisionId:string; operationId:string;
  scope:string; at:number; bytes:string; digest:string; qualifies:boolean;
  /** Exact-content predicate reuse; never a cached business goal. */
  cache?:FileInspectionCacheReceipt;
}

/** Fixed local experiment tariff, NOT a dollar cost or measured energy bill. */
export const FILE_CHANGE_CONTRACT = Object.freeze({
  version: 'file-change.v1', unit: 'work-credit', aggregation: 'sum-per-unique-task',
  benefit: 10, reasoning: 0.2, waitPerMs: 0.0001, action: 1, verification: 0.4, failedGoal: 0.5,
  maxTaskCredits: 2.2, maxWindowMs: 1000, maxFileBytes: 65536,
  predictionTarget: 'changed-file-with-valid-manifest-by-deadline',
  negativeValue: 'spent resources and failed-goal penalty exceed verified benefit',
  evidenceSource: 'host reads source and artifact bytes after execution; no agent score',
});
export const VALID_CONFIG_CHANGE_CONTRACT = Object.freeze({...FILE_CHANGE_CONTRACT,
  version:'valid-config-change.v1',predictionTarget:'changed-schema-valid-file-with-bound-manifest-by-deadline',
  evidenceSource:'host independently parses config.v1 bytes and binds the manifest to the original decision',
});
export type FileChangeObjective = 'change' | 'valid-config';
/**
 * `adaptive` keeps the imported model as a prior, scores target observations
 * prequentially, and opens a local regime when the evidence crosses a bounded
 * change-point gate. The gate is part of the receipt and can be replayed.
 */
export type FileLearningMode = 'full' | 'frozen' | 'reset' | 'shuffled' | 'static' | 'adaptive' | 'value-frozen' | 'world-frozen';
export function fileChangeContract(objective:FileChangeObjective='change'){return objective==='valid-config'?VALID_CONFIG_CHANGE_CONTRACT:FILE_CHANGE_CONTRACT;}
export interface FileEvidencePlan {context:string;target:{id:string;windowStart:number;windowEnd:number;deadlineAt:number}}
export interface FileChangeTask { /** Host-declared wait after window close, before dispatch. */ dispatchDelayMs?:number; evidencePlan?:FileEvidencePlan; evidenceFrom?:{context:string;taskId:string}; /** Explicit observation request; never dispatch a business manifest. */ purpose?:'observation-only'; /** Host-declared query unavailability, frozen before choosing. */ informationAccess?:'unavailable'; id: string; phase: 'train' | 'eval'; windowStart: number; windowEnd: number; deadlineAt: number; /** Host-bound finite quota for the opt-in learning rollout, including this task. */ remainingTasks?:number }
/** Base64 is retained so an independent scorer can recompute digests from bytes. */
export type FileInventory = Record<string, string>;
export interface FileObservation { at: number; files: FileInventory; artifact: string | null }
export interface FileGoalVerdict {
  status: 'goal-achieved' | 'goal-not-achieved' | 'result-missing' | 'not-executed';
  goalAchieved: boolean | null; reason: string; changed: Record<string, boolean>;
  /** Verifier-only semantic labels. Learning may use the selected valid result
   * and a separately acquired matching query. Legacy oracle ablations read other
   * labels and cannot support matched-information learning comparisons. */
  accepted?:Record<string,boolean>; conditionalEligible?:boolean;
  costs: { reasoning: number; waiting: number; action: number; verification: number; failure: number; total: number; information?:number };
  netValue: number | null;
  /** Verified missed opportunity, separate from resource consumption. */
  opportunityLoss?: number | null;
}
export interface FileChangeRecord {
  task: FileChangeTask; decision: CounterfactualDecisionReceipt; baseline: FileInventory;
  operationId: string; goalId: string; subtaskId: string; applied: boolean;
  /** Separate consumption cursor; does not mean business execution or goal value. */
  observationApplied?:true;
  priorDecision?:CounterfactualDecisionReceipt;
  information?:{policy:FileInformationPolicy;decision:CounterfactualDecisionReceipt;operationId:string;attempts:number;observation?:FileInformationObservation};
  execution?: { at: number; elapsedMs: number; error?: string };
  closure?: {kind:'not-executed';at:number;reason:string};
  originalResult?: {observation:FileObservation;verdict:FileGoalVerdict};
  resultQueries?:Array<{id:string;startedAt:number;status:'pending'|'observed'|'failed';observation?:FileObservation;error?:string}>;
  observation?: FileObservation; verdict?: FileGoalVerdict;
}
export function fileDigest(base64: string): string {
  const bytes=Buffer.from(base64,'base64');
  if(bytes.length>FILE_CHANGE_CONTRACT.maxFileBytes || bytes.toString('base64')!==base64)throw new Error('invalid bounded file evidence');
  return createHash('sha256').update(bytes).digest('hex');
}
export function acceptsFileConfiguration(base64:string):boolean {
  fileDigest(base64); // enforce canonical bounded byte evidence before parsing
  try{
    const value:unknown=JSON.parse(Buffer.from(base64,'base64').toString('utf8'));
    if(!value||typeof value!=='object'||Array.isArray(value))return false;
    const v=value as Record<string,unknown>;
    return Object.keys(v).sort().join(',')==='revision,schema,unit,value'&&v.schema==='config.v1'&&v.unit==='ms'
      &&Number.isSafeInteger(v.revision)&&Number(v.revision)>=0&&typeof v.value==='number'&&Number.isFinite(v.value)&&v.value>=0&&v.value<=1000;
  }catch{return false;}
}
/** Trusted verifier: never accepts a Promise status, reward or success flag. */
export function verifyFileChange(record: FileChangeRecord, attempts: number, completedAt?:()=>number): FileGoalVerdict {
  const metric=record.decision.context.metric;
  if(metric!==FILE_CHANGE_CONTRACT.version&&metric!==VALID_CONFIG_CHANGE_CONTRACT.version)throw new Error('unknown file goal metric');
  const conditional=metric===VALID_CONFIG_CHANGE_CONTRACT.version,contract=fileChangeContract(conditional?'valid-config':'change');
  const o=record.observation;if(!o)throw new Error('missing independent observation');
  if(record.closure&&(record.closure.kind!=='not-executed'||attempts!==0||o.artifact!==null||!Number.isSafeInteger(record.closure.at)||record.closure.at<o.at
    ||typeof record.closure.reason!=='string'||!record.closure.reason.trim()||record.closure.reason.length>1024||/[\r\n\x00-\x1f\x7f]/.test(record.closure.reason)))throw new Error('invalid no-execution closure');
  if(o.at<record.task.windowEnd)throw new Error('verification before window closes');
  const scopes=record.decision.candidates!;
  if(Object.keys(o.files).length!==scopes.length || scopes.some(s=>typeof o.files[s]!=='string'||typeof record.baseline[s]!=='string'))throw new Error('incomplete file evidence');
  const changed=Object.fromEntries(scopes.map(s=>[s,fileDigest(record.baseline[s])!==fileDigest(o.files[s])]));
  const accepted=conditional?Object.fromEntries(scopes.map(s=>[s,acceptsFileConfiguration(o.files[s])])):undefined;
  let conditionalEligible=false;
  let status:FileGoalVerdict['status']='goal-not-achieved', reason='unchanged-file',goalAchieved:boolean|null=false;
  if(attempts===0){status='not-executed';reason='no-execution-attempt';goalAchieved=null;}
  else if(o.artifact===null){status='result-missing';reason='tool-completion-without-artifact';goalAchieved=null;}
  else {
    let a:Record<string,unknown>|undefined;try{a=JSON.parse(o.artifact);}catch{/* malformed output is known failure */}
    const chosen=record.decision.chosenModel;
    const bound=a?.version===contract.version && a?.taskId===record.task.id && a?.decisionId===record.decision.id
      && a?.operationId===record.operationId && a?.scope===chosen;
    const matchesContent=a?.digest===fileDigest(o.files[chosen]);
    // Live verification stamps completion after the bounded parsing and digest
    // work. Offline scoring uses the retained authoritative timestamp unchanged.
    if(completedAt)o.at=completedAt();
    if(!bound)reason='artifact-binding-mismatch';
    else if(!matchesContent)reason='artifact-content-mismatch';
    // Host observation time is authoritative; an artifact's self-declared timestamp is not.
    else if(o.at>record.task.deadlineAt)reason='verification-expired';
    else if(changed[chosen]){
      conditionalEligible=conditional;
      if(conditional&&!accepted![chosen])reason='configuration-schema-invalid';
      else{status='goal-achieved';reason=conditional?'verified-valid-configuration-change':'verified-changed-content';goalAchieved=true;}
    }
  }
  const delay=record.task.dispatchDelayMs??0;
  if(!Number.isSafeInteger(delay)||delay<0||delay>record.task.deadlineAt-record.task.windowEnd
    ||record.decision.context.dispatchDelayMs!==record.task.dispatchDelayMs
    ||attempts>0&&o.at<record.task.windowEnd+delay)throw Error('invalid dispatch delay');
  const costs={reasoning:FILE_CHANGE_CONTRACT.reasoning,waiting:(record.task.windowEnd-record.task.windowStart+Math.min(delay,o.at-record.task.windowEnd))*FILE_CHANGE_CONTRACT.waitPerMs,
    action:attempts*FILE_CHANGE_CONTRACT.action,verification:FILE_CHANGE_CONTRACT.verification*(1+(record.resultQueries?.length??0)),
    failure:goalAchieved===false?FILE_CHANGE_CONTRACT.failedGoal:0,total:0,
    ...(record.information?{information:record.information.attempts*FILE_INFORMATION_COST}:{})};
  costs.total=costs.reasoning+costs.waiting+costs.action+costs.verification+costs.failure+(costs.information??0);
  if(record.decision.context.dispatchPolicy!==undefined){
    const assessed=o.at<=record.task.deadlineAt && (record.closure!==undefined ||
      reason==='verified-changed-content' || reason==='unchanged-file' && goalAchieved===false);
    const opportunityLoss=assessed?Number(!goalAchieved && Object.values(changed).some(Boolean))*FILE_MISSED_CHANGE_COST:null;
    return {status,reason,goalAchieved,changed,costs,opportunityLoss,netValue:opportunityLoss===null?null:
      (goalAchieved?contract.benefit:0)-costs.total-opportunityLoss};
  }
  return {status,reason,goalAchieved,changed,...(conditional?{accepted,conditionalEligible}:{}),costs,netValue:record.closure?-costs.total:goalAchieved===null?null:(goalAchieved?contract.benefit:0)-costs.total};
}
