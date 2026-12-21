import {isDeepStrictEqual as equal} from 'node:util';
import type {FileChangeRecord} from './file-change-contract.js';

/** Host-authenticated attestation. It is not a tool result or a verified reward.
 * The host supplies identity; this local store is not an authentication service. */
export interface FileHumanConfirmationInput {
  id:string;tenantId:string;decisionId:string;actorId:string;
  claim:'achieved'|'not-achieved'|'unknown';evidence:string;
}
export interface FileHumanConfirmation extends FileHumanConfirmationInput {
  sequence:number;at:number;taskId:string;goalId:string;operationId:string;
  policyVersion:string;metric:string;evidenceKind:'human-confirmed';verifiedGoalValue:null;
}
export interface FileHumanConfirmationState {
  version:'file-human-confirmations.v1';sequence:number;events:FileHumanConfirmation[];
}
export const FILE_HUMAN_CONFIRMATION_LIMIT=1024;
const keys=['actorId','claim','decisionId','evidence','id','tenantId'];
function text(value:unknown,max:number){if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x1f\x7f]/.test(value))throw Error('invalid human confirmation text');}
export function makeFileHumanConfirmation(input:FileHumanConfirmationInput,record:FileChangeRecord,tenantId:string,metric:string,at:number,sequence:number):FileHumanConfirmation {
  if(!input||Object.getPrototypeOf(input)!==Object.prototype||!equal(Object.keys(input).sort(),keys)
    ||Object.values(Object.getOwnPropertyDescriptors(input)).some(d=>!('value' in d)))throw Error('invalid human confirmation fields');
  for(const key of ['id','tenantId','decisionId','actorId'] as const)text(input[key],2048);
  text(input.evidence,4096);
  const decision=[record.decision,record.priorDecision].find(d=>d?.id===input.decisionId);
  if(input.tenantId!==tenantId||!decision||record.task.purpose==='observation-only'
    ||!['achieved','not-achieved','unknown'].includes(input.claim))throw Error('human confirmation does not match original business decision');
  if(!Number.isSafeInteger(at)||at<decision.at||!Number.isSafeInteger(sequence)||sequence<1)throw Error('invalid human confirmation time or cursor');
  return {...input,at,sequence,taskId:record.task.id,goalId:record.goalId,operationId:record.operationId,
    policyVersion:decision.policyVersion,metric,evidenceKind:'human-confirmed',verifiedGoalValue:null};
}
export function restoreFileHumanConfirmations(state:FileHumanConfirmationState|undefined,records:readonly FileChangeRecord[],tenantId:string,metric:string):FileHumanConfirmation[] {
  if(state===undefined)return [];
  if(!state||!equal(Object.keys(state).sort(),['events','sequence','version'])||state.version!=='file-human-confirmations.v1'
    ||!Array.isArray(state.events)||!state.events.length||state.events.length>FILE_HUMAN_CONFIRMATION_LIMIT||state.sequence!==state.events.length)throw Error('invalid human confirmation checkpoint');
  const ids=new Set<string>();let lastAt=0;
  return state.events.map((event,i)=>{
    const record=records.find(r=>r.task.id===event?.taskId);if(!record||ids.has(event.id)||event.at<lastAt)throw Error('human confirmation receipt or cursor conflict');
    const input={id:event.id,tenantId:event.tenantId,decisionId:event.decisionId,actorId:event.actorId,claim:event.claim,evidence:event.evidence};
    const expected=makeFileHumanConfirmation(input,record,tenantId,metric,event.at,i+1);
    if(!equal(event,expected))throw Error('human confirmation contradicts original binding');
    ids.add(event.id);lastAt=event.at;return expected;
  });
}
