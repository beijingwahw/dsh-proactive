import {isDeepStrictEqual as equal} from 'node:util';
import {FileChangeLearner} from './file-change-learner.js';
import type {FileChangeSnapshot} from './file-change-domain.js';
import type {CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';
import {acceptsFileConfiguration,fileDigest,verifyFileChange,FILE_INFORMATION_COST,type FileChangeRecord,type FileInventory} from './file-change-contract.js';
import {readFileActionDraw,validateFileActionDraw} from './file-action-sampling.js';
import {fileEvidenceValue} from './file-evidence-persistence.js';
import {factorialEvidenceDecision} from './file-evidence-intervention.js';
import {fileEvidenceContinuation,fileAcquiredEvidencePair} from './file-evidence-transition.js';
import {operationId} from './operation-ledger.js';

interface FileEvidenceReplaySource {
  config:FileChangeSnapshot['config'];checkpoint:ReturnType<FileChangeLearner['snapshot']>;
  baseline:FileInventory;completedAt:number;taskIds:string[];ordinal:number;policyVersion:string;
}
const requireEqual=(a:unknown,b:unknown,reason:string)=>{if(!equal(a,b))throw Error(`paired projection: ${reason}`);};
const requireThat=(ok:unknown,reason:string)=>{if(!ok)throw Error(`paired projection: ${reason}`);};

/** Freeze one learning transition, not a model of the future environment.
 * All branches start from the same copied state and use live learner methods.
 * Supplied bytes and draws are hypothetical, not authenticated observations.
 * The returned inner checkpoint must never be ingested as live evidence; domain
 * restart continues to recompute its learner from original verified records. */
export function createFileEvidenceReplayProjector(input:FileEvidenceReplaySource){
  const source=structuredClone(input),c=source.config,scopes=c.scopes;
  requireThat(c.evidenceMarginal==='query-goal-joint.v1'&&c.evidencePersistence&&c.observationLearning&&c.evidenceTraining
    &&c.objective==='valid-config'&&c.forecast==='task-window'&&c.actionSampling==='epsilon-uniform-48.v1'
    &&!c.hypotheses&&!c.informationLookahead&&!c.informationLearning&&!c.evidenceResponse
    &&c.informationBudget===undefined&&!c.resultQueryLimit,'unsupported paired projection configuration');
  return (branch:{query:FileChangeRecord;goal:FileChangeRecord})=>{
    const {query:q,goal:g}=structuredClone(branch);
    const qt=q?.task,gt=g?.task;
    requireThat(qt?.purpose==='observation-only'&&qt.evidencePlan&&!qt.evidenceFrom&&!gt?.purpose&&gt?.evidenceFrom
      &&gt.informationAccess==='unavailable'&&!gt.evidencePlan,'expected one observation and its declared goal');
    const context=qt.evidencePlan!.context;
    requireThat(typeof context==='string'&&/^[a-zA-Z0-9._/-]{1,96}$/.test(context),'invalid evidence context');
    requireEqual(gt.evidenceFrom,{context,taskId:qt.id},'foreign source');
    requireEqual({id:gt.id,windowStart:gt.windowStart,windowEnd:gt.windowEnd,deadlineAt:gt.deadlineAt},qt.evidencePlan!.target,'changed future target');
    requireThat(gt.id!==qt.id&&gt.windowStart>qt.windowEnd&&gt.windowStart-qt.windowEnd<=c.evidencePersistence!.maxLagMs,'invalid pair horizon');
    requireEqual(q.baseline,source.baseline,'changed frozen baseline');
    requireThat(q.closure&&q.observationApplied&&!q.applied&&!q.priorDecision&&!q.execution&&q.observation?.artifact===null,'unclosed observation');
    requireThat(g.applied&&!g.closure&&g.priorDecision&&g.execution&&!g.execution.error&&typeof g.verdict?.goalAchieved==='boolean','unknown goal execution or result');
    requireThat(!q.originalResult&&!g.originalResult&&!q.resultQueries&&!g.resultQueries,'result reconciliation outside projection scope');
    requireEqual(g.baseline,q.observation!.files,'noncontiguous pair inventory');
    const ids=[q.decision?.id,q.information?.decision.id,g.priorDecision!.id,g.information?.decision.id,g.decision?.id];
    requireThat(ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=256)&&new Set(ids).size===ids.length,'ambiguous decision identity');
    for(const r of [q,g]){
      const t=r.task,prior=r.priorDecision??r.decision;
      requireThat(t.phase==='eval'&&typeof t.id==='string'&&/^[a-zA-Z0-9._-]{1,96}$/.test(t.id)&&!source.taskIds.includes(t.id)
        &&[t.windowStart,t.windowEnd,t.deadlineAt,r.observation?.at,prior.at].every(n=>Number.isSafeInteger(n)&&Number(n)>=0)
        &&t.windowEnd-t.windowStart===1000&&t.deadlineAt>=t.windowEnd&&t.deadlineAt<=t.windowEnd+1000
        &&prior.at>=source.completedAt&&prior.at<=t.windowStart&&r.observation!.at>=t.windowEnd&&r.observation!.at<=t.deadlineAt,'invalid or late task timeline');
      requireEqual(r.operationId,operationId({tenantId:c.tenantId,instanceId:t.id,occurrence:'verify-valid-config-v1'}),'foreign business operation');
      requireEqual(Object.keys(r.baseline),scopes,'baseline candidates');
      requireEqual(Object.keys(r.observation!.files),scopes,'observation candidates');
      for(const s of scopes){fileDigest(r.baseline[s]);fileDigest(r.observation!.files[s]);}
      const info=r.information;
      requireThat(info&&Number.isSafeInteger(info.decision.at)&&info.decision.at>=prior.at&&info.decision.at<=t.windowStart,'information decision timeline');
      requireEqual(info!.operationId,operationId({tenantId:c.tenantId,instanceId:t.id,occurrence:'inspect-config-v1'}),'foreign information operation');
      requireEqual(info!.decision.context.parentDecisionId,prior.id,'information parent');
      requireEqual(info!.decision.context.quotedCost,FILE_INFORMATION_COST,'information price');
      requireEqual(info!.decision.context.unit,'work-credit','information cost unit');
      requireEqual(info!.decision.nodeId,t.id,'information task');
      requireEqual(info!.decision.candidates,['none',...scopes.map(s=>'inspect:'+s)],'information candidates');
      requireEqual(info!.decision.taskType,r===q?'file-observation-choice':'file-information-choice','information decision type');
      requireEqual(prior.context.baselineDigests,Object.fromEntries(scopes.map(s=>[s,fileDigest(r.baseline[s])])),'baseline receipt binding');
      requireEqual(verifyFileChange(r,r===q?0:1),r.verdict,'raw result contradicts verdict');
    }
    requireThat(q.closure!.at<=g.priorDecision!.at&&q.observation!.at<=g.priorDecision!.at,'goal precedes observation closure');
    requireThat(Number.isSafeInteger(g.execution!.at)&&g.execution!.at>=g.decision.at&&g.execution!.at<=g.observation!.at
      &&Number.isFinite(g.execution!.elapsedMs)&&g.execution!.elapsedMs>=0&&Number.isSafeInteger(g.decision.at)&&g.decision.at>=gt.windowEnd&&g.decision.at<=gt.deadlineAt,'invalid goal execution time');

    const sandbox=new FileChangeLearner(scopes,c.mode,source.checkpoint.randomState,c.objective,c.forecast,c.feedbackAblation,c.conditionalMemory,
      c.actionSampling,c.informationLearning,c.observationLearning,c.evidencePersistence,c.evidenceIntervention,c.evidenceMarginal);
    sandbox.restore(source.checkpoint);
    const draw=(d:CounterfactualDecisionReceipt,stage:'prior'|'action')=>readFileActionDraw(d.context.actionRandomization,c.actionEntropy,stage).numerator;
    const verifyChoice=(r:FileChangeRecord,d:CounterfactualDecisionReceipt,choice:ReturnType<FileChangeLearner['chooseAfterInformation']>,stage:'prior'|'action')=>{
      requireEqual(d.nodeId,r.task.id,'action task');requireEqual(d.taskType,'verified-file-change','action type');
      requireEqual(d.policyVersion,source.policyVersion,'policy version');requireEqual(d.candidates,scopes,'action candidates');
      requireEqual(d.predictions,choice.predictions,'changed original predictions');requireEqual(d.behaviorProbabilities,choice.probabilities,'changed or unknown action law');
      requireEqual(d.chosenModel,choice.chosen,'changed selected action');requireEqual(d.context.actionDistribution,choice.actionDistribution,'changed action intervals');
      for(const [key,value] of Object.entries({metric:'valid-config-change.v1',predictionTarget:r===q?'inspected-revision-changed-and-config-valid':'changed-schema-valid-file-with-bound-manifest-by-deadline',phase:'eval',mode:c.mode,windowStart:r.task.windowStart,windowEnd:r.task.windowEnd,deadlineAt:r.task.deadlineAt,
        evidenceMarginal:c.evidenceMarginal,evidencePersistence:c.evidencePersistence,informationPolicy:r===g?'none':r.information!.policy,
        observationLearning:c.observationLearning,evidenceTraining:c.evidenceTraining,evidenceIntervention:c.evidenceIntervention,evidenceReview:c.evidenceReview,
        actionSampling:c.actionSampling,actionEntropy:c.actionEntropy,informationEntropy:c.informationEntropy,conditionalMemory:c.conditionalMemory,feedbackAblation:c.feedbackAblation}))requireEqual(d.context[key],value,`changed ${key}`);
      const available=r===q&&r.task.informationAccess!=='unavailable';
      const resourceBudget={unit:'work-credit',total:(r===q?.7:2.2)+(available?FILE_INFORMATION_COST:0),modelTokens:0,actionAttempts:r===q?0:1,informationAttempts:available?1:0};
      requireEqual(d.budget,{tokens:0,cost:null,wallClockMs:r.task.deadlineAt-r.task.windowStart},'changed cost budget');
      requireEqual(d.context.resourceBudget,resourceBudget,'changed resource budget');
      requireEqual(r.information!.decision.budget,d.budget,'query budget');requireEqual(r.information!.decision.context.resourceBudget,resourceBudget,'query resource budget');
      if(stage==='prior')for(const key of ['rawPredictions','conditionalPredictions','windowForecast','parameterAt','conditionalEvidence','expectedNetValue'] as const)
        requireEqual(d.context[key],(choice as ReturnType<FileChangeLearner['choose']>)[key],`changed ${key}`);
    };
    const queryForecast=sandbox.queryStageForecast(context,'eval');
    const qChoice=sandbox.choose(qt.windowStart,'eval',draw(q.decision,'prior'),Object.fromEntries(scopes.map(s=>[s,queryForecast.scopes[s].probability])));
    verifyChoice(q,q.decision,qChoice,'prior');requireEqual(q.decision.context.queryStageForecast,queryForecast,'query forecast');
    requireEqual(q.decision.context.evidencePlan,qt.evidencePlan,'query plan');
    sandbox.capture(q.decision);
    const qi=q.information!,qd=qi.decision;
    requireEqual(qi.policy,qt.informationAccess==='unavailable'?'none':c.information,'query policy');
    const value=fileEvidenceValue({scopes,model:sandbox.evidenceForecast(context),goalForecast:sandbox.goalStageForecast(context,'eval'),
      currentChange:qChoice.rawPredictions,currentAcceptance:qChoice.conditionalPredictions!,futureChange:qChoice.rawPredictions,cost:FILE_INFORMATION_COST,
      ...(c.mode==='static'?{fixedPreferred:qChoice.actionDistribution!.preferred}:{})});
    requireEqual(qd.context.evidenceValue,value,'changed frozen evidence forecast');requireEqual(qd.context.evidencePlan,qt.evidencePlan,'information target');
    requireEqual(qd.policyVersion,source.policyVersion+'/evidence-value.v1','information policy version');
    requireEqual(qd.predictions,Object.fromEntries(['none',...scopes.map(s=>'inspect:'+s)].map(k=>[k,k==='none'?0:qChoice.predictions[k.slice(8)]])),'information predictions');
    const available=qt.informationAccess!=='unavailable',keys=['none',...scopes.map(s=>'inspect:'+s)];
    let n:number|undefined;
    if(c.evidenceIntervention||c.evidenceReview){
      const r=qd.context.randomization as {method:string;sourceId?:string;numerator:number};
      requireThat(r,'missing information draw');validateFileActionDraw(r.numerator);n=r.numerator;
      requireEqual(r.method,c.informationEntropy?.method??'crypto-uniform-48','information entropy method');
      requireEqual(r.sourceId,c.informationEntropy?.sourceId,'information entropy identity');
    }else requireEqual(qd.context.randomization,undefined,'unexpected information draw');
    const review=c.evidenceReview?{version:c.evidenceReview,reason:!value.identified||value.netIncrement!<=0?'nonpositive-or-unidentified-model-value':'positive-model-value',longTermGainClaimed:false,
      followup:'query-matched-experiment.v1',additionalQueryCost:FILE_INFORMATION_COST,goalValueRange:[-2.2,8.3]}:undefined;
    const intervention=c.evidenceIntervention?factorialEvidenceDecision(c.evidenceIntervention,scopes,n!,source.ordinal,available,c.mode==='static'):undefined;
    requireEqual(qd.context.review,review,'review control');requireEqual(qd.context.intervention,intervention?.intervention,'factorial control');
    const fallback=scopes.reduce((a,b)=>qChoice.predictions[b]*(1-qChoice.predictions[b])>qChoice.predictions[a]*(1-qChoice.predictions[a])?b:a),best=value.bestScope??fallback;
    const probability=!available?0:qi.policy==='always'?1:qi.policy==='value'?(value.identified&&value.netIncrement!>0?1:review?.5:0):0;
    const selected=probability===1||probability===.5&&n!<2**47?'inspect:'+best:'none';
    requireEqual(qd.chosenModel,intervention?.chosenModel??selected,'query selection');
    requireEqual(qd.behaviorProbabilities,intervention?.behaviorProbabilities??Object.fromEntries(keys.map(k=>[k,k==='none'?1-probability:k==='inspect:'+best?probability:0])),'unknown or changed query law');
    if(qd.chosenModel==='none')requireThat(qi.attempts===0&&!qi.observation,'unselected query effect');
    else{
      const o=qi.observation;
      requireThat(qi.attempts===1&&o&&o.version==='file-inspection.v1'&&o.taskId===qt.id&&o.decisionId===qd.id&&o.operationId===qi.operationId
        &&o.scope===qd.chosenModel.slice(8)&&Number.isSafeInteger(o.at)&&o.at>=qt.windowEnd&&o.at<=q.observation!.at
        &&o.digest===fileDigest(o.bytes)&&o.qualifies===(fileDigest(o.bytes)!==fileDigest(q.baseline[o.scope])&&acceptsFileConfiguration(o.bytes)),'unknown or inconsistent query result');
    }
    sandbox.learnObservation(q);
    const continuation=fileEvidenceContinuation(q,gt,{...c,evidencePersistence:c.evidencePersistence!}),prior=g.priorDecision!;
    const gChoice=sandbox.choose(gt.windowStart,'eval',draw(prior,'prior'),continuation.conditionalPredictions,continuation.experiment?continuation.queryScope??undefined:undefined,continuation.experiment);
    verifyChoice(g,prior,gChoice,'prior');requireEqual(prior.context.evidenceContinuation,continuation,'changed continuation');
    requireEqual(prior.context.evidenceFrom,gt.evidenceFrom,'goal context');
    sandbox.capture(prior);
    const gi=g.information!;
    requireThat(gi.policy==='none'&&gi.attempts===0&&!gi.observation&&gi.decision.chosenModel==='none','unavailable goal query');
    requireEqual(gi.decision.behaviorProbabilities,Object.fromEntries(keys.map(k=>[k,Number(k==='none')])),'goal query law');
    requireEqual(g.decision.context.priorDecisionId,prior.id,'final parent');requireEqual(g.decision.context.informationDecisionId,gi.decision.id,'final query parent');
    requireEqual(g.decision.context.conditionalPredictions,prior.context.conditionalPredictions,'final conditional predictions');
    const final=sandbox.chooseAfterInformation(prior.predictions as Record<string,number>,prior.behaviorProbabilities!,draw(g.decision,'action'));
    verifyChoice(g,g.decision,final,'action');
    requireEqual(g.decision.context,{...prior.context,actionRandomization:g.decision.context.actionRandomization,actionDistribution:final.actionDistribution,
      priorDecisionId:prior.id,informationDecisionId:gi.decision.id,observedRevision:null},'changed final receipt context');
    sandbox.capture(g.decision);
    sandbox.learn(g);
    const event=fileAcquiredEvidencePair(q,g,c.evidencePersistence!.maxLagMs);if(event)sandbox.learnTransition(event,'eval');
    return {version:'file-evidence-replay-projection.v1' as const,hypothetical:true as const,policyValueIdentifiable:false as const,
      checkpoint:sandbox.snapshot()};
  };
}
