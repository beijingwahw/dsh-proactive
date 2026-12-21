import {isDeepStrictEqual as equal} from 'node:util';
import {createHash} from 'node:crypto';
import type {FileChangeSnapshot} from './file-change-domain.js';
import type {CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';
import {FileFiniteEvidence,type FileFiniteWorld,type FileFinitePlanInput,type FileFiniteEvidenceEvent} from './file-finite-evidence.js';
import {fileDigest,acceptsFileConfiguration,verifyFileChange} from './file-change-contract.js';
import {operationId} from './operation-ledger.js';
import {readFileFiniteFeedbackDraw} from './file-finite-feedback.js';

const insist=(condition:unknown,message:string)=>{if(!condition)throw Error(`finite evidence study: ${message}`);};
/** Read-only bridge from an already verified domain. This repeats the byte,
 * operation and original-probability checks relevant to the finite model. It
 * does not authenticate caller-supplied snapshots or manufacture online model
 * predictions for historical decisions. No hidden acceptance label is emitted. */
export function readFileFiniteEvidenceEvents(input:Pick<FileChangeSnapshot,'config'|'records'|'operations'>,definition:FileFiniteWorld,pendingGoalDecisionId?:string){
  const source=structuredClone(input),c=source.config,scopes=c.scopes,events:FileFiniteEvidenceEvent[]=[];
  insist(c.objective==='valid-config'&&c.actionSampling==='epsilon-uniform-48.v1'&&c.observationLearning==='verified-query-closure.v1'&&c.evidencePersistence&&equal(scopes,definition.scopes),'incompatible observed domain');
  insist(source.records.length%2===0,'incomplete observed pair');
  const operations=new Map(source.operations.records.map(o=>[o.id,o]));insist(operations.size===source.operations.records.length,'duplicate operation records');
  const selectedProbability=(d:CounterfactualDecisionReceipt,candidates:string[])=>{
    const probabilities=d.behaviorProbabilities;
    insist(equal(d.candidates,candidates)&&probabilities&&equal(Object.keys(probabilities),candidates)&&candidates.includes(d.chosenModel)
      &&candidates.every(s=>Number.isFinite(probabilities![s])&&probabilities![s]>=0&&probabilities![s]<=1&&Number.isSafeInteger(probabilities![s]*2**48))
      &&candidates.reduce((n,s)=>n+probabilities![s]*2**48,0)===2**48&&probabilities![d.chosenModel]>0,'unknown original selection law');
    return probabilities![d.chosenModel];
  };
  const operation=(taskId:string,id:string,occurrence:string,attempts:number)=>{
    const identity={tenantId:c.tenantId,instanceId:taskId,occurrence};insist(operationId(identity)===id,'operation identity mismatch');
    const op=operations.get(id);
    if(attempts===0){insist(!op||op.attempts.length===0,'unexpected effect attempt');return;}
    insist(op&&equal(op.identity,identity)&&op.attempts.length===attempts&&['tool-completed','effect-confirmed','goal-verified'].includes(op.state),'unknown or unconfirmed execution');
  };
  let previousAt=-1;const taskIds=new Set<string>(),decisionIds=new Set<string>();
  for(let i=0;i<source.records.length;i+=2){
    const q=source.records[i],g=source.records[i+1],plan=q.task.evidencePlan,from=g.task.evidenceFrom,qi=q.information,gi=g.information;
    insist(plan&&from&&q.task.purpose==='observation-only'&&!g.task.purpose&&q.observationApplied&&q.closure&&!q.applied&&!q.execution&&!q.priorDecision
      &&(g.applied||g.decision.id===pendingGoalDecisionId)&&g.execution&&!g.execution.error&&!g.closure&&g.priorDecision&&g.task.informationAccess==='unavailable'&&q.task.phase===g.task.phase,'unclosed or unsupported pair');
    insist(equal(from,{context:plan!.context,taskId:q.task.id})&&equal(plan!.target,{id:g.task.id,windowStart:g.task.windowStart,windowEnd:g.task.windowEnd,deadlineAt:g.task.deadlineAt}),'unbound target');
    insist(qi&&gi&&qi.policy===q.decision.context.informationPolicy&&gi.policy==='none'&&gi.attempts===0&&!gi.observation&&gi.decision.chosenModel==='none','unbound information records');
    operation(q.task.id,q.operationId,'verify-valid-config-v1',0);operation(g.task.id,g.operationId,'verify-valid-config-v1',1);
    operation(g.task.id,gi!.operationId,'inspect-config-v1',0);
    for(const r of [q,g]){
      insist(!taskIds.has(r.task.id)&&r.observation&&r.verdict&&!r.resultQueries&&!r.originalResult,'missing or duplicate result');taskIds.add(r.task.id);
      insist(r.observation!.at>=r.task.windowEnd&&r.observation!.at<=r.task.deadlineAt&&r.observation!.at>=previousAt,'expired or out-of-order result');previousAt=r.observation!.at;
      insist(equal(verifyFileChange(r,r===q?0:1),r.verdict),'independent bytes contradict verdict');
      insist(scopes.every(s=>fileDigest(r.baseline[s])!==fileDigest(r.observation!.files[s])),'all-revised model assumption contradicted');
      insist(r.decision.nodeId===r.task.id&&r.information!.decision.nodeId===r.task.id,'foreign original decision');
      for(const d of [r.decision,r.information!.decision]){insist(!decisionIds.has(d.id),'duplicate original decision');decisionIds.add(d.id);}
    }
    insist(equal(g.baseline,q.observation!.files)&&g.verdict!.conditionalEligible&&typeof g.verdict!.goalAchieved==='boolean','target is not a verified conditional outcome');
    const queryProbability=selectedProbability(qi!.decision,['none',...scopes.map(s=>'inspect:'+s)]),goalProbability=selectedProbability(g.decision,scopes);
    let query:FileFiniteEvidenceEvent['query'];
    if(qi!.decision.chosenModel==='none'){
      insist(qi!.attempts===0&&!qi!.observation,'unselected query outcome');operation(q.task.id,qi!.operationId,'inspect-config-v1',0);
      query={scope:null,label:null,behaviorProbability:queryProbability};
    }else{
      const o=qi!.observation;
      insist(qi!.attempts===1&&o&&o.version==='file-inspection.v1'&&o.taskId===q.task.id&&o.decisionId===qi!.decision.id&&o.operationId===qi!.operationId
        &&qi!.decision.chosenModel==='inspect:'+o.scope&&scopes.includes(o.scope)&&o.at>=q.task.windowEnd&&o.at<=q.observation!.at
        &&o.bytes===q.observation!.files[o.scope]&&o.digest===fileDigest(o.bytes)&&o.qualifies===acceptsFileConfiguration(o.bytes),'unverified acquired query');
      operation(q.task.id,qi!.operationId,'inspect-config-v1',1);query={scope:o!.scope,label:acceptsFileConfiguration(o!.bytes),behaviorProbability:queryProbability};
    }
    insist(acceptsFileConfiguration(g.observation!.files[g.decision.chosenModel])===g.verdict!.goalAchieved,'selected outcome contradicts target bytes');
    events.push({id:g.decision.id+'/finite-pair',context:from!.context,phase:g.task.phase,at:g.observation!.at,sourceDecisionId:qi!.decision.id,targetDecisionId:g.decision.id,
      query,goal:{scope:g.decision.chosenModel,outcome:g.verdict!.goalAchieved!,behaviorProbability:goalProbability}});
  }
  return events;
}
export function createFileFiniteEvidenceStudy(input:Pick<FileChangeSnapshot,'config'|'records'|'operations'>,definition:FileFiniteWorld){
  const mode=input.config.mode;
  if(mode==='value-frozen'||mode==='world-frozen'||mode==='adaptive')throw Error('finite evidence study: unsupported learning control');
  const model=new FileFiniteEvidence(definition,mode);
  const decisions=new Map(input.records.map(r=>[r.decision.id,r.decision]));
  for(const event of readFileFiniteEvidenceEvents(input,definition)){
    const original=decisions.get(event.targetDecisionId)!.context.finiteFeedback;
    if(mode==='shuffled'&&event.phase==='eval'){
      const draw=readFileFiniteFeedbackDraw(original),identity=input.config.finiteFeedbackEntropy;
      insist(draw.method===(identity?.method??'crypto-uniform-48')&&draw.sourceId===identity?.sourceId,'original feedback entropy source mismatch');
      model.observe(event,draw);
    }else{
      insist(original===undefined,'unexpected feedback draw on a factual decision');
      model.observe(event);
    }
  }
  const snapshot=model.snapshot();
  return {version:'file-finite-evidence-study.v1' as const,kind:'model-study-not-execution' as const,snapshot,
    provenance:{pairs:input.records.length/2,originalDecisionProbabilities:true as const,verifiedSelectedBytes:true as const,unselectedLabelsUsed:false as const,
      modelDefinitionSource:'explicit-caller-hypotheses-not-inferred-from-hidden-outcomes',modelDefinitionHash:createHash('sha256').update(JSON.stringify(snapshot.world)).digest('hex'),
      contemporaneousHistoricalForecasts:false as const,automaticPolicyActivation:false as const},
    forecast:(context:string,query?:{scope:string;label:boolean})=>model.forecast(context,query),
    plan:(input:FileFinitePlanInput)=>model.plan(input)};
}
