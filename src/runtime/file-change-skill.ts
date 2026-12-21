import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import type {FileChangeDomain,FileChangeSnapshot} from './file-change-domain.js';
import {readFileActionDraw,sampleFileAction} from './file-action-sampling.js';
import {COVERAGE,trainingPreference,horizonFromSkill,renewalState,planHorizon} from './file-evidence-horizon.js';
import {isInvestment,terminalEvidenceValue} from './file-evidence-investment.js';
import {FileChangeLearner} from './file-change-learner.js';
import {OperationLedger,operationId,operationBinding} from './operation-ledger.js';
import {CounterfactualDecisionLedger} from './counterfactual-decision-ledger.js';
import {chooseFileInformation} from './file-information-policy.js';
import {fileDigest,acceptsFileConfiguration,verifyFileChange,FILE_INFORMATION_COST,VALID_CONFIG_CHANGE_CONTRACT as contract,type FileChangeTask} from './file-change-contract.js';
import {TaskResourceMeter} from './task-resource-meter.js';

export interface FileChangeSkill {
  version:'file-change-skill.v1';id:string;createdAt:number;validUntil:number;
  applicability:{objective:'valid-config';forecast:'task-window';horizonMs:1000;scopes:string[];scopeSemantics:'same-host-declared-role';maxSourceRecords:32};
  procedure:string[];
  executionBudget:{cpuMs:number;wallMs:number};
  acceptance:{metric:'valid-config-change.v1';unit:'work-credit';aggregation:'sum-per-unique-task';evidence:'original-receipt-source-bytes-bound-manifest';negativeValue:'cost-exceeds-verified-benefit'};
  failureBoundary:string[];
  /** Raw, host-trusted evidence, not permission to replay source operations. */
  source:FileChangeSnapshot;digest:string;
}
const procedure=['freeze-original-decision','wait-for-task-window','acquire-originally-selected-information','freeze-action-decision','execute-once-through-shared-ledger','verify-source-and-bound-manifest','learn-only-verified-result'];
const failureBoundary=['same-schema-and-role-semantics-only','new-tenant-and-task-identities-required','unknown-effect-requires-reconciliation','expiry-blocks-new-tasks-not-result-recovery','budget-overrun-is-failure-not-free-work','no-population-benefit-or-remote-exactly-once-claim'];
const executionBudget={cpuMs:1500,wallMs:3500};
const canonical=(v:unknown):string=>Array.isArray(v)?`[${v.map(canonical).join(',')}]`:v!==null&&typeof v==='object'?`{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical((v as Record<string,unknown>)[k])}`).join(',')}}`:JSON.stringify(v);
const digest=(v:unknown)=>createHash('sha256').update(canonical(v)).digest('hex');
function requireEvidence(condition:unknown):asserts condition {if(!condition)throw new Error('skill source contradicts original training evidence');}

/** Deliberately narrow compiler: closed full-learning training, one attempt,
 * no policy revisions, synthetic feedback, nested transfer or unresolved work.
 * Rebuild numerical state from original pre-action forecasts and raw bytes.
 * A digest alone is never accepted as validation. This is not host attestation. */
function replay(source:FileChangeSnapshot){
  requireEvidence(source?.version==='file-change-domain.v1'&&Buffer.byteLength(JSON.stringify(source))<=12*1024*1024);
  const c=source.config,scopes=c.scopes;
  requireEvidence(!c.evidencePersistence&&c.mode==='full'&&c.objective==='valid-config'&&c.forecast==='task-window'&&c.information!==undefined&&!c.resultQueryLimit&&!source.policyRevisions&&!source.skill&&!source.hypotheses&&!c.hypotheses
    &&Array.isArray(scopes)&&scopes.length>=2&&scopes.length<=16&&new Set(scopes).size===scopes.length&&scopes.every(s=>/^[a-z][a-z0-9_-]{0,31}$/.test(s))
    &&Number.isSafeInteger(c.seed)&&c.seed>=0&&c.seed<=0xffffffff&&typeof c.tenantId==='string'&&c.tenantId.length>0
    &&Array.isArray(source.records)&&source.records.length>0&&source.records.length<=32);
  const learner=new FileChangeLearner(scopes,'full',c.seed,'valid-config','task-window',undefined,c.conditionalMemory,c.actionSampling,c.informationLearning,c.observationLearning),operations=new OperationLedger();operations.restore(source.operations);
  requireEvidence(equal(operations.snapshot(),source.operations));
  const ledger=new CounterfactualDecisionLedger({maxEntries:10,deliveryEnabled:false});ledger.restore(source.decisions);
  const memoryVersion=(c.horizonTraining?'/'+c.horizonTraining:'')+(c.conditionalMemory?`/${c.conditionalMemory.version}/half-life.${c.conditionalMemory.halfLifeTasks}`:'')+(c.observationLearning?`/${c.observationLearning}`:'')+(c.informationLearning?`/${c.informationLearning}`:'')+(c.actionSampling?`/${c.actionSampling}`:'')+(c.actionEntropy?`/action-entropy.${c.actionEntropy.sourceId}`:'');
  requireEvidence(!c.actionEntropy||c.actionSampling&&equal(Object.keys(c.actionEntropy).sort(),['method','sourceId'])&&c.actionEntropy.method==='host-uniform-48.v1'&&/^[a-zA-Z0-9._/-]{1,128}$/.test(c.actionEntropy.sourceId));
  if(isInvestment(c.horizonTraining))requireEvidence(source.records.length===32&&!c.informationTiming&&!c.evidenceTraining&&
    !c.acquisitionRule&&!c.dispatchPolicy&&!c.byteChangeModel);
  if(c.horizonTraining!==undefined)requireEvidence((c.horizonTraining===COVERAGE||isInvestment(c.horizonTraining))&&scopes.length===2&&c.information==='none'&&
    c.actionSampling==='epsilon-uniform-48.v1'&&c.conditionalMemory?.version==='coupled-task-evidence.v1'&&
    c.informationBudget===undefined&&c.trainingInformation===undefined&&!c.informationLookahead&&!c.observationLearning&&!c.informationLearning);
  const ids=new Set<string>(),receiptIds=new Set<string>(),operationIds=new Set<string>();let baseline=source.initial,lastAt=0;
  requireEvidence(equal(Object.keys(baseline).sort(),[...scopes].sort()));for(const s of scopes)fileDigest(baseline[s]);
  const receipt=(d:{id:string;at:number})=>{requireEvidence(typeof d.id==='string'&&d.id.length>0&&!receiptIds.has(d.id)&&Number.isSafeInteger(d.at)&&d.at>=lastAt);receiptIds.add(d.id);};
  for(const r of source.records){
    const t=r.task,d=r.priorDecision??r.decision,info=r.information,policy=c.trainingInformation??c.information;
    requireEvidence(t&&typeof t.id==='string'&&/^[a-zA-Z0-9._-]{1,96}$/.test(t.id)&&!ids.has(t.id)&&t.phase==='train'&&r.applied&&!r.closure&&!r.originalResult&&!r.resultQueries
      &&[t.windowStart,t.windowEnd,t.deadlineAt].every(n=>Number.isSafeInteger(n)&&n>=0)&&t.windowEnd-t.windowStart===1000&&t.deadlineAt>=t.windowEnd&&t.deadlineAt<=t.windowEnd+1000
      &&t.windowStart>=lastAt&&d.at<=t.windowStart&&equal(baseline,r.baseline)&&!!info&&!!r.priorDecision&&!!r.observation&&!!r.execution);
    ids.add(t.id);receipt(d);
    const actionRandomization=c.actionSampling?readFileActionDraw(d.context.actionRandomization,c.actionEntropy,'prior'):undefined;
    const tick=ids.size-1;
    if(c.horizonTraining)requireEvidence(t.windowStart===source.records[0].task.windowStart+3000*tick);
    const forecast=learner.choose(t.windowStart,'train',actionRandomization?.numerator);
    const horizonTraining=c.horizonTraining?trainingPreference(c.horizonTraining,scopes,source.records.slice(0,tick),forecast.expectedNetValue!):undefined;
    const choice=horizonTraining?.preferred?{...forecast,...sampleFileAction(scopes,horizonTraining.preferred,actionRandomization!.numerator)}:forecast;
    const budget={tokens:0,cost:null,wallClockMs:t.deadlineAt-t.windowStart};
    const context={metric:contract.version,predictionTarget:contract.predictionTarget,phase:'train',mode:'full',windowStart:t.windowStart,windowEnd:t.windowEnd,deadlineAt:t.deadlineAt,
      baselineDigests:Object.fromEntries(scopes.map(s=>[s,fileDigest(baseline[s])])),rawPredictions:choice.rawPredictions,conditionalPredictions:choice.conditionalPredictions,expectedNetValue:choice.expectedNetValue,
      worldForecastTarget:'baseline-change-given-file-task',windowForecast:choice.windowForecast,parameterAt:choice.parameterAt,informationPolicy:policy,
      ...(horizonTraining?{horizonTraining}:{}),
      ...(c.conditionalMemory?{conditionalMemory:{...c.conditionalMemory},conditionalEvidence:choice.conditionalEvidence}:{}),
      ...(c.observationLearning?{observationLearning:c.observationLearning}:{}),
      ...(c.informationLearning?{informationLearning:c.informationLearning}:{}),
      ...(c.actionSampling?{actionSampling:c.actionSampling,actionDistribution:choice.actionDistribution,actionRandomization,...(c.actionEntropy?{actionEntropy:{...c.actionEntropy}}:{})}:{}),
      resourceBudget:{unit:'work-credit',total:contract.maxTaskCredits+FILE_INFORMATION_COST,modelTokens:0,actionAttempts:1,informationAttempts:1}};
    requireEvidence(equal(d,{id:d.id,at:d.at,nodeId:t.id,taskType:'verified-file-change',chosenModel:choice.chosen,candidates:scopes,policyVersion:'valid-config-change.v1/full/task-window.v1'+memoryVersion,context,predictions:choice.predictions,behaviorProbabilities:choice.probabilities,budget}));
    learner.capture(d);receipt(info!.decision);
    const randomization=info!.decision.context.randomization as {method:string;numerator:number}|undefined;
    if(policy==='randomized')requireEvidence(randomization&&randomization.method==='crypto-uniform-48'&&Number.isSafeInteger(randomization.numerator)&&randomization.numerator>=0&&randomization.numerator<2**48);
    else requireEvidence(randomization===undefined);
    const query=chooseFileInformation(d.predictions as Record<string,number>,policy,FILE_INFORMATION_COST,randomization?randomization.numerator/2**48:undefined,c.actionSampling,c.actionSampling?d.behaviorProbabilities!:undefined);
    requireEvidence(info!.policy===policy&&info!.decision.at>=d.at&&info!.decision.at<=t.windowStart&&equal(info!.decision,{id:info!.decision.id,at:info!.decision.at,nodeId:t.id,taskType:'file-information-choice',chosenModel:query.selected,candidates:Object.keys(query.predictions),policyVersion:`file-information.v1/${policy}${memoryVersion}`,
      predictions:query.predictions,behaviorProbabilities:query.probabilities,budget,context:{parentDecisionId:d.id,priorPredictions:d.predictions,predictedGain:query.predictedGain,quotedCost:FILE_INFORMATION_COST,unit:'work-credit',assumption:'independent Bernoulli candidates, exact current revision, epsilon=0.1 downstream',resourceBudget:context.resourceBudget,...(randomization?{randomization}:{})}}));
    const queryId=operationId({tenantId:c.tenantId,instanceId:t.id,occurrence:'inspect-config-v1'}),qop=operations.get(queryId),o=info!.observation;
    requireEvidence(info!.operationId===queryId&&info!.attempts===(qop?.attempts.length??0)&&info!.attempts<=1);
    if(query.selected==='none')requireEvidence(!o&&!qop);
    else {
      requireEvidence(o&&qop&&['effect-confirmed','goal-verified'].includes(qop.state)&&qop.binding===operationBinding('file_change_inspection',{taskId:t.id,decisionId:info!.decision.id,scope:query.selected.slice('inspect:'.length)}));
      requireEvidence(o.version==='file-inspection.v1'&&o.taskId===t.id&&o.decisionId===info!.decision.id&&o.operationId===queryId&&o.scope===query.selected.slice('inspect:'.length)
        &&Number.isSafeInteger(o.at)&&o.at>=t.windowEnd&&o.at<=t.deadlineAt&&o.digest===fileDigest(o.bytes)&&o.qualifies===(fileDigest(o.bytes)!==fileDigest(baseline[o.scope])&&acceptsFileConfiguration(o.bytes)));
      operationIds.add(queryId);
    }
    const predictions={...d.predictions} as Record<string,number>;if(o)predictions[o.scope]=o.qualifies?1:0;
    const actual=r.decision,actualRandomization=c.actionSampling?readFileActionDraw(actual.context.actionRandomization,c.actionEntropy,'action'):undefined,action=learner.chooseAfterInformation(predictions,!o?d.behaviorProbabilities??undefined:undefined,actualRandomization?.numerator);receipt(actual);
    const expectedNetValue=Object.fromEntries(scopes.map(s=>[s,contract.benefit*predictions[s]-contract.reasoning-1000*contract.waitPerMs-contract.action-contract.verification-contract.failedGoal*(1-predictions[s])-info!.attempts*FILE_INFORMATION_COST]));
    requireEvidence(actual.at>=Math.max(t.windowEnd,o?.at??0)&&actual.at<=t.deadlineAt&&equal(actual,{id:actual.id,at:actual.at,nodeId:t.id,taskType:d.taskType,chosenModel:action.chosen,candidates:scopes,policyVersion:d.policyVersion,predictions:action.predictions,behaviorProbabilities:action.probabilities,budget,
      context:{...context,...(actualRandomization?{actionRandomization:actualRandomization,actionDistribution:action.actionDistribution}:{}),priorDecisionId:d.id,informationDecisionId:info!.decision.id,expectedNetValue,observedRevision:o?{scope:o.scope,digest:o.digest,at:o.at,qualifies:o.qualifies}:null}}));
    learner.capture(actual);
    const opId=operationId({tenantId:c.tenantId,instanceId:t.id,occurrence:'verify-valid-config-v1'}),op=operations.get(opId),v=verifyFileChange(r,op?.attempts.length??0),goal=source.goals.find(g=>g.id===r.goalId);
    requireEvidence(r.operationId===opId&&op&&op.attempts.length===1&&['tool-completed','effect-confirmed','goal-verified'].includes(op.state)
      &&op.binding===operationBinding('file_change_manifest',{taskId:t.id,decisionId:actual.id,scope:actual.chosenModel})&&v.goalAchieved!==null&&equal(r.verdict,v)
      &&goal&&goal.subtasks[0]?.id===r.subtaskId&&goal.status===(v.goalAchieved?'completed':'abandoned')&&!goal.nonExecution&&(!v.goalAchieved||op.state==='goal-verified')
      &&Number.isSafeInteger(r.observation!.at)&&r.observation!.at>=actual.at&&Number.isSafeInteger(r.execution!.at)&&r.execution!.at>=actual.at&&r.execution!.at<=r.observation!.at
      &&Number.isFinite(r.execution!.elapsedMs)&&r.execution!.elapsedMs>=0);
    operationIds.add(opId);learner.learn(r);baseline=r.observation!.files;lastAt=r.observation!.at;
  }
  requireEvidence(operations.list().length===operationIds.size&&learner.matchesReplay(source.learner));
  return learner.snapshot();
}
export function compileFileChangeSkill(source:FileChangeSnapshot,options:{id:string;createdAt:number;validUntil:number}):FileChangeSkill {
  replay(source);
  if(typeof options.id!=='string'||!/^[a-zA-Z0-9._-]{1,96}$/.test(options.id)||![options.createdAt,options.validUntil].every(n=>Number.isSafeInteger(n)&&n>=0)
    ||options.createdAt<source.records.at(-1)!.observation!.at||options.validUntil<=options.createdAt)throw new Error('invalid skill identity or validity window');
  const value:Omit<FileChangeSkill,'digest'>={version:'file-change-skill.v1',...options,
    applicability:{objective:'valid-config',forecast:'task-window',horizonMs:1000,scopes:[...source.config.scopes],scopeSemantics:'same-host-declared-role',maxSourceRecords:32},
    procedure:[...procedure],executionBudget:{...executionBudget},acceptance:{metric:'valid-config-change.v1',unit:'work-credit',aggregation:'sum-per-unique-task',evidence:'original-receipt-source-bytes-bound-manifest',negativeValue:'cost-exceeds-verified-benefit'},failureBoundary:[...failureBoundary],source:structuredClone(source)};
  return {...value,digest:digest(value)};
}
/** Used on every import/restart; callers cannot substitute a signed-looking mean. */
export function validateFileChangeSkill(skill:FileChangeSkill){
  const verified=compileFileChangeSkill(skill.source,{id:skill.id,createdAt:skill.createdAt,validUntil:skill.validUntil});
  requireEvidence(equal(verified,skill));return structuredClone(verified.source.learner);
}

/** Bind a 36-window deployment to a closed action-only source. Called
 * before evaluation. The selected version and digest appear in every
 * subsequent domain receipt. A positive price is not a promotion. */
export function selectFileEvidencePlan(skill:FileChangeSkill,version:'file-evidence-plan.v1'|'file-evidence-plan.v2'='file-evidence-plan.v1'){
  if(version!=='file-evidence-plan.v1'&&version!=='file-evidence-plan.v2')throw Error('unknown file evidence plan');
  validateFileChangeSkill(skill);
  const {config,records}=skill.source;
  requireEvidence(records.length===32&&config.conditionalMemory?.version==='coupled-task-evidence.v1');
  const profile=horizonFromSkill(skill);
  const values=Object.fromEntries(config.scopes.map(s=>{
    const cells=profile[s].counts[0][2];
    return [s,Math.round(terminalEvidenceValue(cells)*1e9)/1e9];
  }));
  const supported=Object.values(values).some(x=>x>0);
  // Compare acquiring evidence with free feedback under the *same* fitted
  // planner. The abstaining first choice may preserve a useful later read.
  // This quote is for one group and does not compare against the incumbent.
  function reviewFirstGroup(){
    const scopes=config.scopes;
    const changes=Object.fromEntries(scopes.map(s=>[s,records.map(r=>r.observation!.files[s]!==r.baseline[s])]));
    const state=renewalState(scopes,profile,[],'evidence-renewal-myopic.v1',12);
    const offer=planHorizon({...state,scopes,changes,reads:1,remaining:3});
    const withReadOption=offer.returns[offer.selected];
    return {firstChoice:offer.selected,withReadOption,withoutReads:offer.never,gain:withReadOption-offer.never};
  }
  const review=version==='file-evidence-plan.v2'?reviewFirstGroup():undefined;
  const policy=supported&&(!review||review.gain>1e-10)
    ?{information:'value',informationLookahead:'evidence-renewal-myopic.v1'} as const
    :{information:'none',informationLookahead:'locked-successor.v1'} as const;
  return {version,skillDigest:skill.digest,values,...(review?{review}:{}),
    evaluationTasks:36 as const,options:{mode:'full' as const,informationBudget:12,...policy}};
}

/** Executable local procedure. The host may supply a wait port; original clocks,
 * budgets and gateway checks remain authoritative. No automatic action retries.
 * Errors retain the domain's original operation facts for explicit reconciliation. */
export async function executeFileChangeSkill(domain:FileChangeDomain,task:FileChangeTask,options:{waitUntil?:(at:number)=>Promise<void>;entry?:'ordinary'|'prospective'}={}){
  const meter=new TaskResourceMeter(executionBudget);let error:string|undefined;
  try{
    if(!domain.skillBinding())throw new Error('file domain has no verified skill');
    const r=await meter.phase('plan',()=>domain.plan(task));
    if(r.applied||r.closure)return {record:r,resources:meter.finish()};
    await meter.phase('wait',()=>options.waitUntil?options.waitUntil(task.windowEnd):new Promise<void>(resolve=>setTimeout(resolve,Math.max(0,task.windowEnd-Date.now()))));
    if(!meter.withinBudget())throw new Error('skill resource budget exhausted before dispatch');
    await meter.phase('prepare',()=>domain.prepareAction(task.id));
    if(!meter.withinBudget())throw new Error('skill resource budget exhausted before action');
    await meter.phase('action',()=>domain.execute(task.id,options.entry));
    const record=await meter.phase('verify-and-learn',()=>domain.settle(task.id));return {record,resources:meter.finish()};
  }catch(e){error=e instanceof Error?e.message:String(e);}
  return {record:domain.records().find(r=>r.task.id===task.id),resources:meter.finish(),error};
}
