import {acceptsFileConfiguration,fileDigest,type FileChangeRecord,type FileChangeTask} from './file-change-contract.js';
import type {FileEvidenceIntervention} from './file-evidence-intervention.js';
import type {FileEvidencePair,FileEvidencePersistenceConfig,fileEvidenceValue} from './file-evidence-persistence.js';

/** The live domain and isolated replay use exactly the same admission rules.
 * These functions do not authorize execution or certify caller-supplied facts. */
export function fileEvidenceContinuation(source:FileChangeRecord,task:FileChangeTask,config:{
  evidencePersistence:FileEvidencePersistenceConfig;evidenceResponse?:'fixed-query-label.v1';
  informationLearning?:'action-only-feedback.v1';evidenceIntervention?:FileEvidenceIntervention;
}){
  const value=source.information!.decision.context.evidenceValue as ReturnType<typeof fileEvidenceValue>,q=source.information!.observation;
  if(!value||source.information!.decision.context.evidencePlan===undefined)throw Error('missing original persistence forecast');
  const fixed=task.phase==='eval'&&config.evidenceResponse;
  const conditionalPredictions={...value.marginal};let queryScope:string|null=null,queryLabel:boolean|null=null;
  if(q&&q.at<=source.task.deadlineAt&&source.observation!.at<=source.task.deadlineAt&&q.bytes===source.observation!.files[q.scope]
    &&fileDigest(q.bytes)!==fileDigest(source.baseline[q.scope])&&task.windowStart-q.at<=config.evidencePersistence.maxLagMs){
    queryScope=q.scope;queryLabel=acceptsFileConfiguration(q.bytes);const model=value.model[q.scope];
    if(fixed)conditionalPredictions[q.scope]=queryLabel?.75:.25;
    else if(model.false.identified&&model.true.identified&&!(task.phase==='eval'&&(config.informationLearning||config.evidenceIntervention?.directUse===false)))
      conditionalPredictions[q.scope]=value.joint?.conditional[q.scope][String(queryLabel) as 'false'|'true']??model[String(queryLabel) as 'false'|'true'].probability;
  }
  const experiment=task.phase==='eval'&&queryScope!==null&&((source.information!.decision.context.review as {reason?:string}|undefined)?.reason==='nonpositive-or-unidentified-model-value'
    ||(source.information!.decision.context.intervention as {experimentalPreferenceScheduled?:boolean}|undefined)?.experimentalPreferenceScheduled===true);
  return {...(experiment?{experiment:true as const}:{}),sourceTaskId:source.task.id,sourceDecisionId:source.information!.decision.id,context:task.evidenceFrom!.context,
    ...(fixed?{response:fixed}:{}),queryScope,queryLabel,conditionalPredictions};
}

export function fileAcquiredEvidencePair(source:FileChangeRecord,record:FileChangeRecord,maxLagMs:number):FileEvidencePair|undefined{
  const q=source.information?.observation,d=record.decision,v=record.verdict;
  if(!q||q.scope!==d.chosenModel||!v?.conditionalEligible||typeof v.goalAchieved!=='boolean'||q.at>source.task.deadlineAt||source.observation!.at>source.task.deadlineAt
    ||q.bytes!==source.observation!.files[q.scope]||fileDigest(q.bytes)===fileDigest(source.baseline[q.scope])||record.task.windowStart-q.at>maxLagMs)return;
  const probability=d.behaviorProbabilities?.[d.chosenModel];
  if(probability===undefined||!Number.isFinite(probability)||probability<=0)throw Error('unknown evidence-pair observation probability');
  return {id:d.id+'/evidence-pair',context:record.task.evidenceFrom!.context,scope:q.scope,queryLabel:acceptsFileConfiguration(q.bytes),outcome:v.goalAchieved,
    at:record.observation!.at,sourceDecisionId:source.information!.decision.id,targetDecisionId:d.id,behaviorProbability:probability,evidenceKind:'verified-pair'};
}
