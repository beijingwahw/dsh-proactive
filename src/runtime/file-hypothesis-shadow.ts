import {isDeepStrictEqual as equal} from 'node:util';
import {FileChangeLearner} from './file-change-learner.js';
import type {CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';
import {FILE_INFORMATION_COST,VALID_CONFIG_CHANGE_CONTRACT as contract,type FileChangeRecord,type FileChangeTask,type FileLearningMode} from './file-change-contract.js';
import {chooseHypothesisAction} from './file-hypothesis-policy.js';

type Choice=ReturnType<FileChangeLearner['choose']>;
export interface FileHypothesisPredictions {
  version:'file-hypothesis-predictions.v1';role:'shadow-prediction-not-policy-value'|'mixture-advice-not-policy-value';
  source:Choice;local:Choice;
  controller?:'source-local-mixture.v1';
  randomization?:{method:'crypto-uniform-48';numerator:number};
  actionRandomization?:{method:'crypto-uniform-48';numerator:number};
  /** Computed and frozen BEFORE action dispatch, never reconstructed at settlement. */
  actionForecasts?:{source:Record<string,number>;local:Record<string,number>;executed?:Record<string,number>};
  localActionNetValue?:Record<string,number>;
  sourceActionNetValue?:Record<string,number>;
}
export interface FileHypothesisEvent {
  sequence:number;decisionId:string;taskId:string;executionVersion:string;selectedScope:string;at:number;
  evidenceKind:'verified-goal';reason:string;goalAchieved:boolean;
  sourceForecast:number;localForecast:number;sourceBrier:number;localBrier:number;
  executedForecast?:number;executedBrier?:number;
}
export interface FileHypothesisSnapshot {
  version:'file-hypothesis-shadow.v1';learner:ReturnType<FileChangeLearner['snapshot']>;events:FileHypothesisEvent[];
}

/** A target-only model of the SAME visible trajectory. The domain optionally
 * uses its advice in an explicitly versioned mixture. It never owns execution,
 * scores an unobserved action as a success, or issues policy-value certificates.
 * Main receipts retain actual execution probabilities; local.chosen is only a
 * proposal. Local training uses its own frozen forecasts at the action executed. */
export class FileHypothesisShadow {
  private local:FileChangeLearner;private events:FileHypothesisEvent[]=[];private serialized:string|undefined;
  constructor(private readonly scopes:readonly string[],private readonly seed:number,private readonly mode:FileLearningMode='full'){this.scopes=[...scopes];this.local=this.fresh();}
  private fresh(){return new FileChangeLearner(this.scopes,this.mode,(this.seed^0x9e3779b9)>>>0,'valid-config','task-window');}
  predict(task:FileChangeTask,source:Choice):FileHypothesisPredictions {
    this.serialized=undefined;
    return structuredClone({version:'file-hypothesis-predictions.v1',role:'shadow-prediction-not-policy-value',source,local:this.local.choose(task.windowStart,task.phase)});
  }
  afterInformation(prior:FileHypothesisPredictions,source:Record<string,number>,observation:{scope:string;qualifies:boolean}|undefined,attempts:number):FileHypothesisPredictions {
    const local={...prior.local.predictions};if(observation)local[observation.scope]=observation.qualifies?1:0;
    return {...structuredClone(prior),actionForecasts:{source:{...source},local},
      localActionNetValue:Object.fromEntries(this.scopes.map(s=>[s,contract.benefit*local[s]-contract.reasoning-1000*contract.waitPerMs-contract.action-contract.verification-contract.failedGoal*(1-local[s])-attempts*FILE_INFORMATION_COST]))};
  }
  /** Project a model's OWN frozen forecasts onto the actually executed action.
   * Keep the real behavior probability; an expert proposal was not executed. */
  modelReceipt(d:CounterfactualDecisionReceipt,model:'source'|'local'):CounterfactualDecisionReceipt {
    const h=d.context.hypotheses as unknown as FileHypothesisPredictions;
    if(!h||h.version!=='file-hypothesis-predictions.v1'||!['shadow-prediction-not-policy-value','mixture-advice-not-policy-value'].includes(h.role))throw new Error('missing frozen hypothesis forecasts');
    const choice=h[model],final=d.context.priorDecisionId!==undefined,mixture=h.controller==='source-local-mixture.v1';
    const executed=mixture?(final?h.actionForecasts?.executed:chooseHypothesisAction(h,h.randomization!.numerator).predictions):(final?h.actionForecasts?.source:h.source.predictions);
    if(final!==!!h.actionForecasts||final!==!!h.localActionNetValue||!equal(d.predictions,executed))throw new Error('hypothesis forecast phase mismatch');
    const predictions={...(final?h.actionForecasts![model]:choice.predictions)};
    const context:Record<string,unknown>={...structuredClone(d.context),rawPredictions:{...choice.rawPredictions},conditionalPredictions:{...choice.conditionalPredictions!},
      expectedNetValue:{...(final?(model==='local'?h.localActionNetValue!:h.sourceActionNetValue??d.context.expectedNetValue as Record<string,number>):choice.expectedNetValue!)},
      windowForecast:structuredClone(choice.windowForecast!),parameterAt:choice.parameterAt,
      originalDecisionId:d.id,hypothesisForecast:model==='local'?'target-only-local.v1':'source-model.v1',measurementOnly:true};
    delete context.hypotheses;
    // This alias identifies a forecast in a separate learner; it is not a new
    // business decision, behavior policy, goal, operation or execution attempt.
    return {...structuredClone(d),id:model==='local'?`${d.id}/local-hypothesis`:d.id,predictions,context};
  }
  capture(d:CounterfactualDecisionReceipt){this.serialized=undefined;this.local.capture(this.modelReceipt(d,'local'));}
  sourceRecord(r:FileChangeRecord):FileChangeRecord{return {...r,decision:this.modelReceipt(r.decision,'source'),...(r.priorDecision?{priorDecision:this.modelReceipt(r.priorDecision,'source')}:{})};}
  learn(record:FileChangeRecord){
    const v=record.verdict;if(!v||v.goalAchieved===null||!record.observation)throw new Error('shadow update requires verified goal evidence');
    const localDecision=this.modelReceipt(record.decision,'local'),old=this.events.find(e=>e.decisionId===record.decision.id),scope=record.decision.chosenModel;
    const h=record.decision.context.hypotheses as unknown as FileHypothesisPredictions,mixture=h.controller==='source-local-mixture.v1';
    const sourceForecast=(mixture?h.actionForecasts!.source:record.decision.predictions)[scope]!,localForecast=localDecision.predictions[scope]!,y=Number(v.goalAchieved),executedForecast=record.decision.predictions[scope]!;
    const event:FileHypothesisEvent={sequence:old?.sequence??this.events.length+1,decisionId:record.decision.id,taskId:record.task.id,executionVersion:record.decision.policyVersion,
      selectedScope:scope,at:record.observation.at,evidenceKind:'verified-goal',reason:v.reason,goalAchieved:v.goalAchieved,
      sourceForecast,localForecast,sourceBrier:(sourceForecast-y)**2,localBrier:(localForecast-y)**2,...(mixture?{executedForecast,executedBrier:(executedForecast-y)**2}:{})};
    if(old){if(!equal(old,event))throw new Error('hypothesis result identity conflict');return;}
    if(this.events.length>=128)throw new Error('hypothesis evidence capacity reached; archive without discarding event identities');
    this.serialized=undefined;
    this.local.learn({...record,decision:localDecision,...(record.priorDecision?{priorDecision:this.modelReceipt(record.priorDecision,'local')}:{})});
    this.events.push(event);
  }
  diagnostics(){return {scope:'selected-action-prediction-loss' as const,policyAdvantageIdentifiable:false as const,events:this.events.length,
    sourceMeanBrier:this.events.length?this.events.reduce((n,e)=>n+e.sourceBrier,0)/this.events.length:null,
    localMeanBrier:this.events.length?this.events.reduce((n,e)=>n+e.localBrier,0)/this.events.length:null};}
  serialize(){return this.serialized??=JSON.stringify({version:'file-hypothesis-shadow.v1',learner:this.local.snapshot(),events:this.events});}
  snapshot(){return JSON.parse(this.serialize()) as FileHypothesisSnapshot;}
  matchesReplay(saved:FileHypothesisSnapshot){
    return this.local.matchesReplay(saved.learner)&&equal({...this.snapshot(),learner:saved.learner},saved);
  }
  /** Trusted in-process transaction rollback only. Disk startup recomputes both
   * learners and every event from the domain's original receipts and evidence. */
  restore(s:FileHypothesisSnapshot){
    if(!s||s.version!=='file-hypothesis-shadow.v1'||!Array.isArray(s.events)||s.events.length>128)throw new Error('invalid hypothesis preparation checkpoint');
    const ids=new Set<string>();let at=0;
    for(const [i,e]of s.events.entries()){
      if(!e||e.sequence!==i+1||typeof e.decisionId!=='string'||!e.decisionId||ids.has(e.decisionId)||typeof e.taskId!=='string'||!e.taskId||typeof e.executionVersion!=='string'||!e.executionVersion
        ||!this.scopes.includes(e.selectedScope)||!Number.isSafeInteger(e.at)||e.at<at||e.evidenceKind!=='verified-goal'||typeof e.reason!=='string'||typeof e.goalAchieved!=='boolean'
        ||[e.sourceForecast,e.localForecast].some(p=>!Number.isFinite(p)||p<0||p>1)||e.sourceBrier!==(e.sourceForecast-Number(e.goalAchieved))**2||e.localBrier!==(e.localForecast-Number(e.goalAchieved))**2
        ||e.executedForecast!==undefined&&(!Number.isFinite(e.executedForecast)||e.executedForecast<0||e.executedForecast>1||e.executedBrier!==(e.executedForecast-Number(e.goalAchieved))**2)
        ||e.executedForecast===undefined&&e.executedBrier!==undefined)throw new Error('hypothesis evidence contradicts frozen prediction');
      ids.add(e.decisionId);at=e.at;
    }
    const learner=this.fresh();learner.restore(s.learner);this.local=learner;this.events=structuredClone(s.events);this.serialized=undefined;
  }
}
