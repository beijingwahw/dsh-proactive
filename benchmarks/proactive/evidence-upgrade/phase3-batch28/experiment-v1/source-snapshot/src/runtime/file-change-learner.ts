import {FileGoalStage} from './file-goal-stage.js';
import {FileQueryStage,type FileEvidenceMarginal} from './file-query-stage.js';
import {validateFileEvidenceIntervention,type FileEvidenceIntervention} from './file-evidence-intervention.js';
import { WorldModel } from '../world-model.js';
import { PlasticityLoop } from '../plasticity/loop.js';
import type { CounterfactualDecisionReceipt } from './counterfactual-decision-ledger.js';
import {fileChangeContract, fileDigest, acceptsFileConfiguration, type FileChangeObjective, type FileChangeRecord, type FileChangeTask, type FileLearningMode} from './file-change-contract.js';
import type {FilePlanningScenario,FilePlanningProjection} from './file-lookahead-policy.js';
import {FileTaskMemory,type FileTaskMemoryConfig} from './file-task-memory.js';
import {sampleFileAction,validateFileActionDraw,type FileActionSampling} from './file-action-sampling.js';
import {FileEvidencePersistence,type FileEvidencePersistenceConfig,type FileEvidencePair} from './file-evidence-persistence.js';
export type FileChangeForecast='calendar'|'task-window';
export type FileObservationLearning='verified-query-closure.v1';
export type FileInformationLearning='action-only-feedback.v1';
export type FileFeedbackAblation='observed-scope-permutation.v1';
type InformationLabel={success:boolean;kind:'verified-goal'|'verified-observation'};

/** Learner has no filesystem, task generator, future labels, paths or outcome oracle. */
export class FileChangeLearner {
  private world=new WorldModel();
  private plasticity=new PlasticityLoop({eventLimit:10});
  private randomState:number;
  private staticArm:string|undefined;
  private lastEvidenceAt:number|undefined;
  private serializedState:string|undefined;
  private taskMemory:FileTaskMemory|undefined;
  private persistence:FileEvidencePersistence|undefined;
  private queryStage:FileQueryStage|undefined;
  private goalStage:FileGoalStage|undefined;
  constructor(readonly scopes:readonly string[],readonly mode:FileLearningMode,seed:number,readonly objective:FileChangeObjective='change',readonly forecast:FileChangeForecast='calendar',readonly feedbackAblation?:FileFeedbackAblation,readonly conditionalMemory?:FileTaskMemoryConfig,readonly actionSampling?:FileActionSampling,readonly informationLearning?:FileInformationLearning,readonly observationLearning?:FileObservationLearning,readonly evidencePersistence?:FileEvidencePersistenceConfig,readonly evidenceIntervention?:FileEvidenceIntervention,readonly evidenceMarginal?:FileEvidenceMarginal){
    if(evidenceMarginal!==undefined&&(!['query-stage.v1','query-goal-joint.v1'].includes(evidenceMarginal)||!evidencePersistence||!observationLearning||informationLearning!==undefined))throw Error('invalid query-stage model contract');
    if(evidenceIntervention?.goalMarginalUpdates===false&&evidenceMarginal!=='query-goal-joint.v1')throw Error('goal marginal control requires joint target');
    if(evidenceIntervention!==undefined){if(!evidencePersistence||informationLearning!==undefined)throw Error('incompatible factorial learner');this.evidenceIntervention=validateFileEvidenceIntervention(evidenceIntervention);}
    if(evidencePersistence!==undefined){if(!observationLearning||mode==='world-frozen'||mode==='value-frozen')throw Error('unsupported evidence persistence learner');this.evidencePersistence=Object.freeze({...evidencePersistence});}
    if(observationLearning!==undefined&&(observationLearning!=='verified-query-closure.v1'||objective!=='valid-config'||forecast!=='task-window'||actionSampling!=='epsilon-uniform-48.v1'||!['full','frozen','static','reset','shuffled'].includes(mode)||mode==='shuffled'&&feedbackAblation!=='observed-scope-permutation.v1'))throw new Error('invalid observation learning contract');
    if(informationLearning!==undefined&&(informationLearning!=='action-only-feedback.v1'||mode!=='full'||objective!=='valid-config'||forecast!=='task-window'||actionSampling!=='epsilon-uniform-48.v1'))throw new Error('invalid information learning control');
    if(actionSampling!==undefined&&(actionSampling!=='epsilon-uniform-48.v1'||objective!=='valid-config'||forecast!=='task-window'||mode==='shuffled'&&feedbackAblation!=='observed-scope-permutation.v1'))throw new Error('invalid exact action sampling contract');
    if(conditionalMemory!==undefined){if(objective!=='valid-config'||forecast!=='task-window'||!['full','frozen','static','reset','shuffled'].includes(mode)||mode==='shuffled'&&feedbackAblation!=='observed-scope-permutation.v1')throw new Error('unsupported task-memory learner');this.conditionalMemory=Object.freeze({...conditionalMemory});}
    if(feedbackAblation!==undefined&&(feedbackAblation!=='observed-scope-permutation.v1'||mode!=='shuffled'||objective!=='valid-config'||forecast!=='task-window'))throw new Error('invalid observed-feedback ablation');
    if(!['calendar','task-window'].includes(forecast))throw new Error('unknown file forecast target');this.scopes=[...scopes];this.randomState=seed>>>0;this.initialize();
  }
  private initialize(){this.world=new WorldModel();this.world.attachScopeHazard({clusterGapMs:0,forecastHorizonMs:1000,topK:this.scopes.length,hazardPriorAlpha:0.01,maxEvents:32});this.plasticity=new PlasticityLoop({eventLimit:10});this.lastEvidenceAt=undefined;this.queryStage=this.evidenceMarginal?new FileQueryStage(this.scopes):undefined;this.goalStage=this.evidenceMarginal==='query-goal-joint.v1'?new FileGoalStage(this.scopes):undefined;this.persistence=this.evidencePersistence?new FileEvidencePersistence(this.scopes,this.evidencePersistence):undefined;this.taskMemory=this.conditionalMemory?new FileTaskMemory(this.scopes,this.conditionalMemory):undefined;}
  private draw(){this.randomState=(Math.imul(1664525,this.randomState)+1013904223)>>>0;return this.randomState/4294967296;}
  choose(at:number,phase:'train'|'eval',numerator?:number,conditionalOverride?:Record<string,number>,trainingPreference?:string,reviewExperiment=false) {
    if(trainingPreference!==undefined&&(phase!=='train'&&!reviewExperiment||!this.persistence||!this.scopes.includes(trainingPreference)))throw Error('invalid evidence experimental preference');
    if(conditionalOverride&&(!this.persistence||Object.keys(conditionalOverride).join('\0')!==this.scopes.join('\0')||Object.values(conditionalOverride).some(x=>!Number.isFinite(x)||x<0||x>1)))throw Error('invalid evidence continuation forecasts');
    if(this.actionSampling)validateFileActionDraw(numerator!);
    this.serializedState=undefined;
    if(phase==='eval'&&this.mode==='reset')this.initialize();
    if(!(phase==='eval'&&['frozen','static'].includes(this.mode)))this.taskMemory?.advance(at);
    const windowForecast=this.forecast==='task-window'?this.world.forecastScopeWindow('file-task/1000',this.scopes,1000,at):undefined;
    const raw=windowForecast?{...windowForecast.predictions}:Object.fromEntries(this.scopes.map(s=>[s,0.25]));
    if(!windowForecast)for(const f of this.world.forecastScopeChanges(at)!.forecasts)raw[f.scope]=f.probability;
    // A frozen ablation freezes time-dependent parameter decay too. Actual
    // decision/observation timestamps remain the real host timestamps.
    const parameterAt=windowForecast&&phase==='eval'&&['frozen','static'].includes(this.mode)?this.lastEvidenceAt??at:at;
    const conditionalPredictions=this.objective==='valid-config'
      ?Object.fromEntries(this.scopes.map(s=>[s,conditionalOverride?.[s]??this.plasticity.calibrated(this.taskMemory?.predict(s)??this.plasticity.armProfile(`model:${s}`,parameterAt)?.posteriorMean??0.5)])):undefined;
    const predictions=Object.fromEntries(this.scopes.map(s=>[s,conditionalPredictions?raw[s]*conditionalPredictions[s]:this.plasticity.calibrated(raw[s])]));
    const c=fileChangeContract(this.objective);
    const expectedNetValue=Object.fromEntries(this.scopes.map(s=>[s,c.benefit*predictions[s]-c.reasoning-1000*c.waitPerMs-c.action-c.verification-c.failedGoal*(1-predictions[s])]));
    const scores=conditionalPredictions?expectedNetValue:predictions;
    let best=this.scopes.reduce((a,b)=>scores[b]>scores[a]?b:a);
    if(trainingPreference!==undefined)best=trainingPreference;
    if(phase==='eval'&&this.mode==='static'){this.staticArm??=best;best=this.staticArm;}
    const action=this.sample(best,numerator);
    return {predictions,rawPredictions:raw,...action,...(conditionalPredictions?{conditionalPredictions,expectedNetValue}:{}),...(windowForecast?{windowForecast,parameterAt}:{}),...(this.taskMemory?{conditionalEvidence:this.taskMemory.snapshot()}:{})};
  }
  private sample(best:string,numerator:number|undefined,unchangedPolicy?:Record<string,number>):{probabilities:Record<string,number>;chosen:string;actionDistribution?:ReturnType<typeof sampleFileAction>['actionDistribution']}{
    if(this.actionSampling)return sampleFileAction(this.scopes,best,numerator!,unchangedPolicy);
    // Legacy replay only: these are ideal epsilon probabilities, not a certified
    // conditional law for the historical seeded LCG. Never relabel old receipts.
    const probabilities=unchangedPolicy?{...unchangedPolicy}:Object.fromEntries(this.scopes.map(s=>[s,.1/this.scopes.length+(s===best?.9:0)]));
    const u=this.draw();let sum=0,chosen=this.scopes.at(-1)!;for(const s of this.scopes){sum+=probabilities[s];if(u<sum){chosen=s;break;}}
    return {probabilities,chosen};
  }
  private conditionalDecision(d:CounterfactualDecisionReceipt):CounterfactualDecisionReceipt{
    const ps=d.context.conditionalPredictions as Record<string,number>|undefined;
    if(!ps||Object.keys(ps).length!==this.scopes.length||this.scopes.some(s=>!Number.isFinite(ps[s])||ps[s]<0||ps[s]>1))throw new Error('missing frozen conditional forecasts');
    return {...structuredClone(d),id:`${d.id}/conditional-goal`,taskType:'file-goal-given-change',predictions:{...ps},
      context:{...structuredClone(d.context),parentDecisionId:d.id,predictionTarget:'goal-acceptance-given-change-and-valid-execution',measurementOnly:true}};
  }
  /** Fresh draw from the actual post-observation distribution; never reuse a
   * draw that already helped select the observation. No posterior is recomputed. */
  chooseAfterInformation(predictions:Record<string,number>,unchangedPolicy?:Record<string,number>,numerator?:number){
    if(this.actionSampling)validateFileActionDraw(numerator!);
    this.serializedState=undefined;
    if(Object.keys(predictions).length!==this.scopes.length||this.scopes.some(s=>!Number.isFinite(predictions[s])||predictions[s]<0||predictions[s]>1))throw new Error('invalid action forecasts');
    const best=this.scopes.reduce((a,b)=>predictions[b]>predictions[a]?b:a);
    const probabilities=unchangedPolicy?{...unchangedPolicy}:Object.fromEntries(this.scopes.map(s=>[s,.1/this.scopes.length+(s===best ? .9 : 0)]));
    if(Object.keys(probabilities).length!==this.scopes.length||this.scopes.some(s=>!Number.isFinite(probabilities[s])||probabilities[s]<0||probabilities[s]>1)
      ||Math.abs(Object.values(probabilities).reduce((a,b)=>a+b,0)-1)>1e-12)throw new Error('invalid unchanged action policy');
    return {predictions:{...predictions},...this.sample(best,numerator,unchangedPolicy)};
  }
  private measurement(d:CounterfactualDecisionReceipt,scope:string):CounterfactualDecisionReceipt{
    return {...this.conditionalDecision(d),id:`${d.id}/conditional-goal/${scope}`,chosenModel:scope,behaviorProbabilities:null};
  }
  capture(d:CounterfactualDecisionReceipt){
    this.serializedState=undefined;
    const conditional=this.objective==='valid-config'?this.conditionalDecision(d):undefined;
    this.plasticity.captureDecision(d);if(conditional)this.plasticity.captureDecision(conditional);
    if(d.context.informationPolicy!==undefined&&d.context.priorDecisionId===undefined)for(const s of this.scopes)this.plasticity.captureDecision(this.measurement(d,s));
  }
  learn(record:FileChangeRecord){
    this.serializedState=undefined;
    const {task,decision:d,verdict:v}=record;if(!v||v.goalAchieved===null)throw new Error('unverified learning input');
    if(this.objective==='valid-config'){this.learnConditional(record);return;}
    if(task.phase==='eval'&&(this.mode==='frozen'||this.mode==='static'))return;
    const shuffled=task.phase==='eval'&&this.mode==='shuffled';
    // Predeclared synthetic ablation: rotate labels by a task-dependent nonzero
    // offset, never rewrite the real evidence or call the synthetic label verified.
    const offset=shuffled?1+(Math.floor(task.windowStart/1000)%(this.scopes.length-1)):0;
    for(let i=0;i<this.scopes.length;i++)if(v.changed[this.scopes[(i+offset)%this.scopes.length]])this.world.observeScopeEvent(this.scopes[i],task.windowEnd);
    const success=shuffled?v.changed[this.scopes[(this.scopes.indexOf(d.chosenModel)+offset)%this.scopes.length]]:v.goalAchieved;
    this.plasticity.observeTask({taskId:`decision:${d.id}`,decisionId:d.id,forecastP:d.predictions[d.chosenModel]!,success,at:record.observation!.at,
      taskContext:d.taskType,source:'direct',evidenceKind:shuffled?'synthetic-feedback':'verified-goal',
      // Local deterministic code uses no model tokens. Work-credit tariff is NOT currency.
      contributors:[{agentId:`model:${d.chosenModel}`,success,tokens:0}]});
  }
  /** Learn a separately verified observation, never a successful business goal.
   * Only the acquired matching revision is admitted; unqueried semantic labels
   * stay verifier-only. World changes remain independently observed facts. */
  learnObservation(record:FileChangeRecord){
    const {task,decision:d,information:info,observation:o,verdict:v}=record;
    if(!this.observationLearning||task.purpose!=='observation-only'||!record.closure||record.applied||record.execution||record.priorDecision
      ||!o||o.artifact!==null||!v||v.status!=='not-executed'||v.goalAchieved!==null||v.conditionalEligible||!info)throw new Error('unverified observation-only learning input');
    this.serializedState=undefined;
    if(task.phase==='eval'&&['frozen','static'].includes(this.mode))return;
    this.learnWindow(task,d.id,v.changed,o.at);
    if(task.phase==='eval'&&(this.informationLearning||this.evidenceIntervention?.labelUpdates===false))return;
    const q=info.observation,labels=new Map<string,InformationLabel>();
    if(q&&q.at<=task.deadlineAt&&o.at<=task.deadlineAt&&q.bytes===o.files[q.scope]&&fileDigest(q.bytes)!==fileDigest(record.baseline[q.scope]))labels.set(q.scope,{success:acceptsFileConfiguration(q.bytes),kind:'verified-observation'});
    if(this.queryStage){
      if(!task.evidencePlan)throw Error('query-stage requires bound observation context');
      if(q&&labels.has(q.scope)){const probability=info.decision.behaviorProbabilities?.[info.decision.chosenModel];if(probability===undefined||!Number.isFinite(probability)||probability<=0)throw Error('unknown query-stage behavior probability');const shuffled=task.phase==='eval'&&this.mode==='shuffled',scope=shuffled?this.scopes[(this.scopes.indexOf(q.scope)+1)%this.scopes.length]:q.scope;this.queryStage.observe({id:info.decision.id+'/query-stage',context:task.evidencePlan.context,scope,label:labels.get(q.scope)!.success,at:o.at,sourceDecisionId:info.decision.id,behaviorProbability:probability,evidenceKind:shuffled?'synthetic-feedback':'verified-observation'});}
      return;
    }
    this.learnLabels(task,d,{},labels,o.at,false);
  }
  private learnConditional(record:FileChangeRecord){
    const {task,decision:d,verdict:v}=record;
    if((this.feedbackAblation||this.conditionalMemory||this.actionSampling)&&!record.information)throw new Error('conditional learning requires acquired-label receipts');
    if(task.phase==='eval'&&(this.mode==='frozen'||this.mode==='static'))return;
    const conditional=this.conditionalDecision(d);
    if(v!.conditionalEligible&&(!v!.changed[d.chosenModel]||typeof v!.accepted?.[d.chosenModel]!=='boolean'||v!.accepted[d.chosenModel]!==v!.goalAchieved))throw new Error('inconsistent conditional goal evidence');
    // World-frozen and value-frozen isolate the two learning channels. Shuffling
    // changes ONLY goal feedback; its world receives the identical real trajectory.
    this.learnWindow(task,(record.priorDecision??d).id,v!.changed,record.observation!.at);
    if(task.phase==='eval'&&this.mode==='value-frozen')return;
    if(record.information){this.learnInformationLabels(record);this.learnGoalStage(record);return;}
    if(!v!.conditionalEligible)return;
    const shuffled=task.phase==='eval'&&this.mode==='shuffled';
    const offset=1+(Math.floor(task.windowStart/1000)%(this.scopes.length-1));
    const labelScope=shuffled?this.scopes[(this.scopes.indexOf(d.chosenModel)+offset)%this.scopes.length]:d.chosenModel;
    const success=v!.accepted![labelScope];if(typeof success!=='boolean')throw new Error('missing conditional acceptance observation');
    this.plasticity.observeTask({taskId:`decision:${conditional.id}`,decisionId:conditional.id,forecastP:conditional.predictions[d.chosenModel]!,success,at:record.observation!.at,
      taskContext:conditional.taskType,source:'direct',evidenceKind:shuffled?'synthetic-feedback':'verified-goal',contributors:[{agentId:`model:${d.chosenModel}`,success,tokens:0}]});
  }
  private learnGoalStage(record:FileChangeRecord){
    if(!this.goalStage||!record.verdict?.conditionalEligible||record.task.phase==='eval'&&this.evidenceIntervention?.goalMarginalUpdates===false)return;
    const {task,decision:d,verdict:v}=record;if(!task.evidenceFrom||typeof v.goalAchieved!=='boolean')throw Error('missing bound goal-stage result');
    const probability=d.behaviorProbabilities?.[d.chosenModel];if(probability===undefined)throw Error('unknown goal-stage behavior probability');
    const shuffled=task.phase==='eval'&&this.mode==='shuffled',scope=shuffled?this.scopes[(this.scopes.indexOf(d.chosenModel)+1)%this.scopes.length]:d.chosenModel;
    this.goalStage.observe({id:d.id+'/goal-stage',context:task.evidenceFrom.context,scope,selectedScope:d.chosenModel,outcome:v.goalAchieved,at:record.observation!.at,decisionId:d.id,behaviorProbability:probability,evidenceKind:shuffled?'synthetic-feedback':'verified-goal'});
  }
  goalStageForecast(context:string,phase:'train'|'eval'){if(!this.goalStage)throw Error('goal-stage not enabled');return (phase==='eval'&&this.mode==='reset'?new FileGoalStage(this.scopes):this.goalStage).forecast(context);}
  private learnInformationLabels(record:FileChangeRecord){
    const {task,verdict:v,information:info}=record,prior=record.priorDecision??record.decision;
    const labels=new Map<string,InformationLabel>();
    const o=info!.observation;
    // A query is evidence about this revision, not goal achievement. Only a
    // matching independently re-read revision can update the conditional model.
    if(!(task.phase==='eval'&&(this.informationLearning||this.evidenceIntervention?.labelUpdates===false))&&o&&o.at<=task.deadlineAt&&record.observation!.at<=task.deadlineAt&&o.bytes===record.observation!.files[o.scope]
      &&fileDigest(o.bytes)!==fileDigest(record.baseline[o.scope]))labels.set(o.scope,{success:acceptsFileConfiguration(o.bytes),kind:'verified-observation'});
    if(v!.conditionalEligible)labels.set(record.decision.chosenModel,{success:v!.goalAchieved!,kind:'verified-goal'});
    this.learnLabels(task,prior,v!.accepted!,labels,record.observation!.at,false);
  }
  private learnWindow(task:FileChangeTask,decisionId:string,changed:Record<string,boolean>,at:number){
    if(!(task.phase==='eval'&&this.mode==='world-frozen')){
      for(const scope of this.scopes)if(changed[scope])this.world.observeScopeEvent(scope,at);
      if(this.forecast==='task-window')this.world.observeScopeWindow({id:`${decisionId}/window`,context:'file-task/1000',windowStart:task.windowStart,windowEnd:task.windowEnd,observedAt:at,changes:{...changed}});
    }
    if(this.forecast==='task-window')this.lastEvidenceAt=at;
  }
  private learnLabels(task:FileChangeTask,prior:CounterfactualDecisionReceipt,accepted:Record<string,boolean>,labels:Map<string,InformationLabel>,at:number,simulation:boolean){
    for(const [scope,label] of labels){
      const shuffled=task.phase==='eval'&&this.mode==='shuffled';
      const offset=1+(Math.floor(task.windowStart/1000)%(this.scopes.length-1));
      const permuted=this.scopes[(this.scopes.indexOf(scope)+offset)%this.scopes.length];
      // The new control permutes the destinations of ONLY acquired labels.
      // Legacy checkpoints retain their oracle-rotation semantics for replay;
      // that control cannot identify a matched-information learning effect.
      const target=shuffled&&this.feedbackAblation?permuted:scope,d=this.measurement(prior,target);
      const success=shuffled&&!this.feedbackAblation?accepted[permuted]:label.success;
      this.plasticity.observeTask({taskId:`decision:${d.id}`,decisionId:d.id,forecastP:d.predictions[target]!,success,at,
        taskContext:d.taskType,source:'direct',evidenceKind:simulation||shuffled?'synthetic-feedback':label.kind,contributors:[{agentId:`model:${target}`,success,tokens:0}]});
      this.taskMemory?.observe(target,success,task.windowStart);
    }
  }
  /** Freeze an isolated prediction sandbox. No filesystem, goal, operation or
   * result ledger is available here. Synthetic labels never enter the live
   * learner; only the projected next action distribution leaves the sandbox. */
  informationProjector(task:FileChangeTask,prior:CounterfactualDecisionReceipt,nextAt:number):(scenario:FilePlanningScenario)=>FilePlanningProjection{
    if(this.scopes.length!==2||this.objective!=='valid-config'||this.forecast!=='task-window'||task.phase!=='eval'||prior.context.informationPolicy===undefined
      ||!Number.isSafeInteger(nextAt)||nextAt<=task.windowEnd)throw new Error('invalid information projection scope');
    const checkpoint=this.snapshot(),receipt=structuredClone(prior),window=structuredClone(task);
    return scenario=>{
      for(const values of [scenario.changed,scenario.accepted])if(!values||Object.keys(values).join('\0')!==this.scopes.join('\0')||Object.values(values).some(v=>typeof v!=='boolean'))throw new Error('invalid planning world outcome');
      if(!Array.isArray(scenario.observedScopes)||new Set(scenario.observedScopes).size!==scenario.observedScopes.length||scenario.observedScopes.some(s=>!this.scopes.includes(s)||!scenario.changed[s]))throw new Error('unobserved acceptance cannot train a projection');
      if(this.informationLearning&&(!this.scopes.includes(scenario.actionScope!)||scenario.changed[scenario.actionScope!]&&!scenario.observedScopes.includes(scenario.actionScope!)))throw new Error('action-only projection requires the actual action feedback');
      const learnedScopes=this.informationLearning?scenario.observedScopes.filter(s=>s===scenario.actionScope):scenario.observedScopes;
      const sandbox=new FileChangeLearner(this.scopes,this.mode,checkpoint.randomState,this.objective,this.forecast,this.feedbackAblation,this.conditionalMemory,this.actionSampling,this.informationLearning,this.observationLearning,this.evidencePersistence,this.evidenceIntervention,this.evidenceMarginal);sandbox.restore(checkpoint);
      if(!['frozen','static'].includes(this.mode)){
        sandbox.learnWindow(window,`planning:${receipt.id}`,scenario.changed,window.windowEnd);
        if(this.mode!=='value-frozen')sandbox.learnLabels(window,receipt,scenario.accepted,new Map(learnedScopes.map(s=>[s,{success:scenario.accepted[s],kind:'verified-observation'}])),window.windowEnd,true);
      }
      // The projected distribution is integrated, not executed. Its dummy cell
      // never leaves this sandbox and never consumes a live entropy source.
      const next=sandbox.choose(nextAt,'eval',this.actionSampling?0:undefined);return {predictions:next.predictions,probabilities:next.probabilities};
    };
  }
  events(){return this.plasticity.eventLog();}
  queryStageForecast(context:string,phase:'train'|'eval'){if(!this.queryStage)throw Error('query-stage not enabled');return (phase==='eval'&&this.mode==='reset'?new FileQueryStage(this.scopes):this.queryStage).forecast(context);}
  evidenceForecast(context:string){if(!this.persistence)throw Error('evidence persistence not enabled');return this.persistence.forecast(context);}
  learnTransition(event:FileEvidencePair,phase:'train'|'eval'){
    if(!this.persistence)throw Error('evidence persistence not enabled');
    if(phase==='eval'&&(['frozen','static'].includes(this.mode)||this.informationLearning||this.evidenceIntervention?.transitionUpdates===false))return;
    this.serializedState=undefined;
    const shuffled=phase==='eval'&&this.mode==='shuffled',scope=shuffled?this.scopes[(this.scopes.indexOf(event.scope)+1)%this.scopes.length]:event.scope;
    this.persistence.observe({...event,scope,evidenceKind:shuffled?'synthetic-feedback':event.evidenceKind});
  }
  private state(){
    const state={world:this.world.serialize(),plasticity:this.plasticity.snapshotState(),randomState:this.randomState,staticArm:this.staticArm??null,
      ...(this.forecast==='task-window'?{lastEvidenceAt:this.lastEvidenceAt??null}:{}),...(this.taskMemory?{conditionalMemory:this.taskMemory.snapshot()}:{}),...(this.persistence?{evidencePersistence:this.persistence.snapshot()}:{}),...(this.queryStage?{queryStage:this.queryStage.snapshot()}:{}),...(this.goalStage?{goalStage:this.goalStage.snapshot()}:{})};
    return state;
  }
  /** Immutable serialized image, invalidated by every public state transition.
   * Repeated operation checkpoints need not copy and encode unchanged learning
   * history. Public snapshots still return independently mutable JSON values. */
  serialize(){return this.serializedState??=JSON.stringify(this.state());}
  snapshot(){return JSON.parse(this.serialize()) as ReturnType<FileChangeLearner['state']>;}
  /** In-process preparation rollback. Disk recovery still recomputes this state
   * from original receipts and independently verified observations in the host. */
  restore(snapshot:ReturnType<FileChangeLearner['snapshot']>){
    this.serializedState=undefined;
    if(!Number.isSafeInteger(snapshot.randomState)||snapshot.randomState<0||snapshot.randomState>0xffffffff
      ||snapshot.staticArm!==null&&!this.scopes.includes(snapshot.staticArm))throw new Error('invalid learner preparation checkpoint');
    const world=new WorldModel();world.deserialize(snapshot.world);
    const plasticity=new PlasticityLoop({eventLimit:10});plasticity.restoreState(snapshot.plasticity);
    const taskMemory=this.conditionalMemory?new FileTaskMemory(this.scopes,this.conditionalMemory):undefined;
    if(!!taskMemory!==(snapshot.conditionalMemory!==undefined))throw new Error('task-memory configuration/checkpoint mismatch');
    if(taskMemory)taskMemory.restore(snapshot.conditionalMemory!);
    if(this.forecast==='task-window'&&snapshot.lastEvidenceAt!==null&&(!Number.isSafeInteger(snapshot.lastEvidenceAt)||snapshot.lastEvidenceAt!<0))throw new Error('invalid window evidence cutoff');
    const persistence=this.evidencePersistence?new FileEvidencePersistence(this.scopes,this.evidencePersistence):undefined;if(!!persistence!==(snapshot.evidencePersistence!==undefined))throw Error('evidence persistence checkpoint mismatch');if(persistence)persistence.restore(snapshot.evidencePersistence!);
    const queryStage=this.evidenceMarginal?new FileQueryStage(this.scopes):undefined;if(!!queryStage!==(snapshot.queryStage!==undefined))throw Error('query-stage checkpoint mismatch');if(queryStage)queryStage.restore(snapshot.queryStage!);
    const goalStage=this.evidenceMarginal==='query-goal-joint.v1'?new FileGoalStage(this.scopes):undefined;if(!!goalStage!==(snapshot.goalStage!==undefined))throw Error('goal-stage checkpoint mismatch');if(goalStage)goalStage.restore(snapshot.goalStage!);
    this.goalStage=goalStage;this.queryStage=queryStage;this.persistence=persistence;this.world=world;this.plasticity=plasticity;this.randomState=snapshot.randomState;this.staticArm=snapshot.staticArm??undefined;
    this.lastEvidenceAt=snapshot.lastEvidenceAt??undefined;
    this.taskMemory=taskMemory;
  }
}
