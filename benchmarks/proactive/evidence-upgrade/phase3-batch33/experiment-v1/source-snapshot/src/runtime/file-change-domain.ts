import type {FileEvidenceMarginal,FileQueryStage} from './file-query-stage.js';
import {validateFileEvidenceIntervention,factorialEvidenceDecision,type FileEvidenceIntervention} from './file-evidence-intervention.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { GoalEngine } from '../goal-engine.js';
import { CounterfactualDecisionLedger, type CounterfactualDecisionInput } from './counterfactual-decision-ledger.js';
import { OperationLedger, operationBinding, operationId } from './operation-ledger.js';
import { InvocationGateway, ManifestPolicyEngine, LocalBudgetReservationPort, InMemoryIdempotencyStore, createEffectManifest } from './invocation-gateway.js';
import { ExecutionContextManager } from './execution-context.js';
import { InMemoryRedactedAuditSink } from './audit-store.js';
import { ProspectiveMemoryRuntime } from './prospective-memory-runtime.js';
import { FileChangeLearner, type FileChangeForecast, type FileFeedbackAblation, type FileInformationLearning, type FileObservationLearning } from './file-change-learner.js';
import { FILE_CHANGE_CONTRACT, FILE_INFORMATION_COST, fileChangeContract, fileDigest, acceptsFileConfiguration, verifyFileChange, type FileInformationObservation, type FileChangeObjective, type FileChangeRecord, type FileChangeTask, type FileInventory, type FileLearningMode } from './file-change-contract.js';
import { chooseFileInformation, type FileInformationPolicy } from './file-information-policy.js';
import {chooseFileLookahead} from './file-lookahead-policy.js';
import {validateFileChangeSkill,type FileChangeSkill} from './file-change-skill.js';
import {FileHypothesisShadow,type FileHypothesisPredictions,type FileHypothesisSnapshot} from './file-hypothesis-shadow.js';
import {chooseHypothesisAction,chooseHypothesisInformation} from './file-hypothesis-policy.js';
import {ForecastClaimMonitor,type ForecastClaimSnapshot} from './forecast-claim-monitor.js';
import type {FileTaskMemoryConfig} from './file-task-memory.js';
import {readFileActionDraw,type FileActionSampling,type FileActionRandomization,type FileActionEntropyIdentity} from './file-action-sampling.js';
import {fileEvidenceValue,type FileEvidencePersistenceConfig} from './file-evidence-persistence.js';
import {fileEvidenceContinuation,fileAcquiredEvidencePair} from './file-evidence-transition.js';
import {createFileEvidenceReplayProjector} from './file-evidence-projection.js';
import {createFileFiniteEvidenceStudy} from './file-finite-evidence-study.js';
import type {FileFiniteWorld} from './file-finite-evidence.js';
import {FileFinitePolicy,type FileFinitePolicyConfig} from './file-finite-policy.js';
import {readFileFiniteFeedbackDraw,type FileFiniteFeedbackDraw} from './file-finite-feedback.js';
type FileDecisionChoice=ReturnType<FileChangeLearner['choose']>&{finiteEvidence?:ReturnType<FileFinitePolicy['query']>;finiteSource?:ReturnType<FileFinitePolicy['choice']>['finiteSource'];baseForecast?:ReturnType<FileChangeLearner['choose']>;queryStageForecast?:ReturnType<FileQueryStage['forecast']>;hypotheses?:FileHypothesisPredictions;actionRandomization?:FileActionRandomization;evidenceContinuation?:{sourceTaskId:string;sourceDecisionId:string;context:string;response?:'fixed-query-label.v1';experiment?:true;queryScope:string|null;queryLabel:boolean|null;conditionalPredictions:Record<string,number>}};

export interface FileInformationEntropy {method:'host-uniform-48.v1';sourceId:string;/** Trusted host: independent uniform 48-bit value, stable per task; never conditioned on labels. */draw:(taskId:string)=>number}
export interface FileActionEntropy extends FileActionEntropyIdentity {/** Trusted host: fresh independent uniform cell per task/stage, independent of labels and acquisition draws; stable on retry. */draw:(taskId:string,stage:'prior'|'action')=>number}
export interface FileChangeDomainOptions {
  /** Explicit finite-world execution policy; disabled unless configured. */
  finiteEvidence?:FileFinitePolicyConfig;
  /** Independent feedback resampling draw, never shared with action/query bits. */
  finiteFeedbackEntropy?:FileInformationEntropy;
  root:string; scopes:string[]; tenantId:string; seed:number; mode:FileLearningMode; now?:()=>number;
  objective?:FileChangeObjective;
  information?:FileInformationPolicy;
  forecast?:FileChangeForecast;
  /** Explicit common training policy; mode/information apply only to evaluation. */
  trainingInformation?:FileInformationPolicy;
  /** Extra paid result-query attempts reserved before the original decision. */
  resultQueryLimit?:number;
  /** Opt-in transfer of verified training, never of source operation ownership. */
  skill?:FileChangeSkill;
  /** Explicit shadow or equal-advice control; neither grants policy promotion. */
  hypotheses?:'source-local-shadow.v1'|'source-local-mixture.v1';
  /** Serial evidence against the source forecast claim; never a value certificate. */
  sourceClaim?:'serial-source-forecast.v1';
  /** Two-scope rollout through isolated real learning; no optimality or return bound. */
  informationLookahead?:'two-task-learning.v1';
  /** Whole-domain inspection attempt allowance. Unknown/cancelled attempts count. */
  informationBudget?:number;
  /** Frozen model diagnostics; never an execution fact or policy-value reward. */
  informationDiagnostics?:'marginal-learning.v1';
  /** Synthetic control using only acquired labels; never a verified reward. */
  feedbackAblation?:FileFeedbackAblation;
  /** Quantized lottery allocating a durable query allowance across remaining tasks. */
  informationTiming?:'budget-paced.v1';
  /** Host-owned paired experiment entropy; source identity and draw are frozen. */
  informationEntropy?:FileInformationEntropy;
  /** Task-relative forgetting of acquired conditional evidence; original audit remains intact. */
  conditionalMemory?:FileTaskMemoryConfig;
  /** Evaluation-only control: query still changes this action and costs money. */
  evidencePersistence?:FileEvidencePersistenceConfig;
  /** Explicit training-only experimental preference; still uses the real epsilon law. */
  evidenceTraining?:'query-matched-preference.v1';evidenceReview?:'half-on-nonpositive.v1';evidenceResponse?:'fixed-query-label.v1';evidenceIntervention?:FileEvidenceIntervention;evidenceMarginal?:FileEvidenceMarginal;
  observationLearning?:FileObservationLearning;
  informationLearning?:FileInformationLearning;
  actionSampling?:FileActionSampling;
  actionEntropy?:FileActionEntropy;
  /** Test/embedded host storage. Must atomically commit the entire snapshot. */
  persist?:(snapshot:FileChangeSnapshot)=>void;
}
export interface FileChangeSnapshot {
  version:'file-change-domain.v1'; config:{finiteFeedbackEntropy?:Omit<FileInformationEntropy,'draw'>;finiteEvidence?:FileFinitePolicyConfig;tenantId:string;scopes:string[];seed:number;mode:FileLearningMode;objective?:FileChangeObjective;information?:FileInformationPolicy;forecast?:FileChangeForecast;trainingInformation?:FileInformationPolicy;resultQueryLimit?:number;hypotheses?:'source-local-shadow.v1'|'source-local-mixture.v1';sourceClaim?:'serial-source-forecast.v1';informationLookahead?:'two-task-learning.v1';informationBudget?:number;informationDiagnostics?:'marginal-learning.v1';feedbackAblation?:FileFeedbackAblation;informationTiming?:'budget-paced.v1';informationEntropy?:Omit<FileInformationEntropy,'draw'>;conditionalMemory?:FileTaskMemoryConfig;observationLearning?:FileObservationLearning;evidencePersistence?:FileEvidencePersistenceConfig;evidenceTraining?:'query-matched-preference.v1';evidenceReview?:'half-on-nonpositive.v1';evidenceResponse?:'fixed-query-label.v1';evidenceIntervention?:FileEvidenceIntervention;evidenceMarginal?:FileEvidenceMarginal;informationLearning?:FileInformationLearning;actionSampling?:FileActionSampling;actionEntropy?:FileActionEntropyIdentity};
  initial:FileInventory; records:FileChangeRecord[];
  learner:ReturnType<FileChangeLearner['snapshot']>; decisions:ReturnType<CounterfactualDecisionLedger['snapshot']>;
  operations:ReturnType<OperationLedger['snapshot']>; goals:ReturnType<GoalEngine['serialize']>; prospective:string;
  finiteEvidence?:ReturnType<FileFinitePolicy['snapshot']>;
  policyRevisions?:FileInformationRevision[];
  skill?:FileChangeSkill;
  hypotheses?:FileHypothesisSnapshot;
  sourceClaims?:ForecastClaimSnapshot;
}
export interface FileInformationRevision {
  id:string;information:FileInformationPolicy;definitionHash:string;previousId:string;firstRecord:number;activatedAt:number;
}
const TOOL='file_change_manifest';
const INSPECT='file_change_inspection';
const equal=(a:unknown,b:unknown)=>isDeepStrictEqual(a,b);
/** Opt-in, single-owner, bounded local domain. No default project scan or remote
 * exactly-once claim. All decisions, facts and learning share one atomic checkpoint. */
export class FileChangeDomain {
  readonly learner:FileChangeLearner;
  private readonly finiteEvidence?:FileFinitePolicy;
  private readonly hypotheses?:FileHypothesisShadow;
  private readonly sourceClaims?:ForecastClaimMonitor;
  readonly operations:OperationLedger;
  private readonly decisions:CounterfactualDecisionLedger;
  private readonly goals=new GoalEngine({maxActiveGoals:1,maxSubtaskAttempts:1,dedupeEnabled:false});
  private readonly prospective:ProspectiveMemoryRuntime;
  private readonly gateway:InvocationGateway;
  private readonly contexts=new ExecutionContextManager();
  private readonly root:string;
  private initial:FileInventory;
  private entries:FileChangeRecord[]=[];
  private sealedRecords=new Map<string,string>();
  private suppressPersist=false;
  private active=false;
  private policyRevisions:FileInformationRevision[]=[];
  private policyCommitPending=false;
  private recoveryRecordIndex:number|undefined;
  private recoveryRecords:FileChangeRecord[]|undefined;
  private recoveryInformationSpent:number|undefined;
  constructor(private readonly options:FileChangeDomainOptions){
    if(!['full','frozen','reset','shuffled','static','value-frozen','world-frozen'].includes(options.mode)||!Number.isSafeInteger(options.seed)||options.seed<0||options.seed>0xffffffff
      ||options.objective!==undefined&&!['change','valid-config'].includes(options.objective)
      ||options.information!==undefined&&(!['none','value','always','randomized'].includes(options.information)||options.objective!=='valid-config')
      ||options.forecast!==undefined&&(!['calendar','task-window'].includes(options.forecast)||options.forecast==='task-window'&&options.objective!=='valid-config')
      ||options.trainingInformation!==undefined&&(!['none','value','always','randomized'].includes(options.trainingInformation)||options.forecast!=='task-window'||options.information===undefined)
      ||options.resultQueryLimit!==undefined&&(!Number.isSafeInteger(options.resultQueryLimit)||options.resultQueryLimit<0||options.resultQueryLimit>3)
      ||options.hypotheses!==undefined&&(!['source-local-shadow.v1','source-local-mixture.v1'].includes(options.hypotheses)||!options.skill||options.hypotheses==='source-local-shadow.v1'&&options.mode!=='full'||options.trainingInformation!==undefined)
      ||options.sourceClaim!==undefined&&(options.sourceClaim!=='serial-source-forecast.v1'||!options.hypotheses)
      ||options.informationLookahead!==undefined&&(options.informationLookahead!=='two-task-learning.v1'||options.objective!=='valid-config'||options.forecast!=='task-window'||options.information===undefined||options.scopes?.length!==2||options.hypotheses!==undefined||options.trainingInformation!==undefined)
      ||options.informationBudget!==undefined&&(!Number.isSafeInteger(options.informationBudget)||options.informationBudget<0||options.informationBudget>128||options.information===undefined||options.hypotheses!==undefined)
      ||options.informationDiagnostics!==undefined&&(options.informationDiagnostics!=='marginal-learning.v1'||options.informationLookahead!=='two-task-learning.v1')
      ||options.feedbackAblation!==undefined&&(options.feedbackAblation!=='observed-scope-permutation.v1'||options.mode!=='shuffled'||options.objective!=='valid-config'||options.forecast!=='task-window'||options.information===undefined||options.hypotheses!==undefined)
      ||options.informationTiming!==undefined&&(options.informationTiming!=='budget-paced.v1'||options.informationLookahead!=='two-task-learning.v1'||options.informationBudget===undefined||options.information==='randomized')
      ||options.informationEntropy!==undefined&&(!options.informationEntropy||options.informationEntropy.method!=='host-uniform-48.v1'||typeof options.informationEntropy.sourceId!=='string'||!/^[a-zA-Z0-9._/-]{1,128}$/.test(options.informationEntropy.sourceId)||typeof options.informationEntropy.draw!=='function'||!(options.informationTiming||options.evidenceTraining))
      ||options.conditionalMemory!==undefined&&(options.objective!=='valid-config'||options.forecast!=='task-window'||options.information===undefined||options.hypotheses!==undefined||!['full','frozen','static','reset','shuffled'].includes(options.mode)||options.mode==='shuffled'&&options.feedbackAblation!=='observed-scope-permutation.v1')
      ||options.evidencePersistence!==undefined&&(!options.observationLearning||options.informationLookahead!==undefined||options.informationTiming!==undefined||options.skill!==undefined)
      ||options.evidenceReview!==undefined&&(options.evidenceReview!=='half-on-nonpositive.v1'||!options.evidenceTraining||options.evidenceResponse!==undefined)
      ||options.evidenceResponse!==undefined&&(options.evidenceResponse!=='fixed-query-label.v1'||!options.evidenceTraining||options.mode!=='frozen'||options.information!=='always')
      ||options.evidenceTraining!==undefined&&(options.evidenceTraining!=='query-matched-preference.v1'||!options.evidencePersistence||options.trainingInformation!=='always')
      ||options.observationLearning!==undefined&&(options.observationLearning!=='verified-query-closure.v1'||options.actionSampling!=='epsilon-uniform-48.v1'||!['full','frozen','static','reset','shuffled'].includes(options.mode))
      ||options.informationLearning!==undefined&&(options.informationLearning!=='action-only-feedback.v1'||options.mode!=='full'||options.actionSampling!=='epsilon-uniform-48.v1')
      ||options.actionSampling!==undefined&&(options.actionSampling!=='epsilon-uniform-48.v1'||options.objective!=='valid-config'||options.forecast!=='task-window'||options.information===undefined||options.hypotheses!==undefined||options.mode==='shuffled'&&options.feedbackAblation!=='observed-scope-permutation.v1')
      ||options.actionEntropy!==undefined&&(!options.actionEntropy||!options.actionSampling||options.actionEntropy.method!=='host-uniform-48.v1'||typeof options.actionEntropy.sourceId!=='string'||!/^[a-zA-Z0-9._/-]{1,128}$/.test(options.actionEntropy.sourceId)||typeof options.actionEntropy.draw!=='function')
      ||['value-frozen','world-frozen'].includes(options.mode)&&options.objective!=='valid-config'
      ||!options.tenantId||!Array.isArray(options.scopes)||options.scopes.length<2||options.scopes.length>16||new Set(options.scopes).size!==options.scopes.length
      ||options.scopes.some(s=>!/^[a-z][a-z0-9_-]{0,31}$/.test(s)))throw new Error('invalid file domain configuration');
    if(options.evidenceMarginal!==undefined&&(!['query-stage.v1','query-goal-joint.v1'].includes(options.evidenceMarginal)||!options.evidencePersistence||!options.evidenceTraining||options.evidenceResponse!==undefined||options.informationLearning!==undefined))throw Error('incompatible query-stage contract');
    if(options.evidenceIntervention!==undefined){validateFileEvidenceIntervention(options.evidenceIntervention);if(!options.evidenceTraining||options.scopes.length!==2||options.information!=='value'||options.evidenceReview!==undefined||options.evidenceResponse!==undefined||options.informationLearning!==undefined)throw Error('incompatible factorial evidence controls');}
    const finiteV2=options.finiteEvidence?.version==='file-finite-policy.v2';
    if(options.finiteFeedbackEntropy&&(!finiteV2||options.mode!=='shuffled'||options.finiteFeedbackEntropy.method!=='host-uniform-48.v1'||typeof options.finiteFeedbackEntropy.sourceId!=='string'||!/^[a-zA-Z0-9._/-]{1,128}$/.test(options.finiteFeedbackEntropy.sourceId)||typeof options.finiteFeedbackEntropy.draw!=='function'))throw Error('invalid finite feedback entropy');
    if(options.finiteEvidence&&(options.information!=='value'||options.objective!=='valid-config'||options.forecast!=='task-window'||options.actionSampling!=='epsilon-uniform-48.v1'||!options.observationLearning||!options.evidencePersistence||options.informationBudget===undefined
      ||!['full','frozen','reset','static',...(finiteV2?['shuffled']:[])].includes(options.mode)||(finiteV2?options.trainingInformation!=='value':options.trainingInformation!==undefined)||options.resultQueryLimit||options.skill||options.hypotheses||options.sourceClaim||options.informationLookahead||options.informationDiagnostics||options.feedbackAblation&&!(finiteV2&&options.mode==='shuffled')||options.informationTiming||options.informationEntropy||options.evidenceMarginal||options.evidenceIntervention||options.evidenceReview||options.evidenceResponse||options.evidenceTraining||options.informationLearning
      ||!equal(options.scopes,options.finiteEvidence.world.scopes)))throw Error('incompatible finite policy configuration');
    this.options={...options,...(options.finiteFeedbackEntropy?{finiteFeedbackEntropy:{...options.finiteFeedbackEntropy}}:{}),...(options.finiteEvidence?{finiteEvidence:structuredClone(options.finiteEvidence)}:{}),...(options.evidenceIntervention?{evidenceIntervention:validateFileEvidenceIntervention(options.evidenceIntervention)}:{}),...(options.evidencePersistence?{evidencePersistence:{...options.evidencePersistence}}:{}),...(options.actionEntropy?{actionEntropy:{...options.actionEntropy}}:{}),...(options.conditionalMemory?{conditionalMemory:{...options.conditionalMemory}}:{}),...(options.informationEntropy?{informationEntropy:{...options.informationEntropy}}:{}),scopes:[...options.scopes],...(options.skill?{skill:structuredClone(options.skill)}:{})};
    if(this.options.finiteEvidence)this.finiteEvidence=new FileFinitePolicy(this.options.finiteEvidence,options.mode as 'full'|'frozen'|'reset'|'static'|'shuffled');
    const skill=this.options.skill;
    const learned=skill?validateFileChangeSkill(skill):undefined;
    if(skill&&(options.objective!=='valid-config'||options.forecast!=='task-window'||options.information===undefined
      ||options.tenantId===skill.source.config.tenantId||!equal(options.scopes,skill.applicability.scopes)))throw new Error('skill outside declared schema, roles or tenant boundary');
    this.root=fs.realpathSync(options.root);
    for(const name of ['input','artifacts']){
      const dir=path.join(this.root,name);fs.mkdirSync(dir,{recursive:true});
      if(fs.lstatSync(dir).isSymbolicLink()||fs.realpathSync(dir)!==dir)throw new Error('domain directory must be local and direct');
    }
    this.learner=new FileChangeLearner(this.options.scopes,options.mode,options.seed,options.objective,options.forecast,options.feedbackAblation,options.conditionalMemory,options.actionSampling,options.informationLearning,options.observationLearning,options.evidencePersistence,this.options.evidenceIntervention,options.evidenceMarginal);
    if(skill&&!equal(options.conditionalMemory,skill.source.config.conditionalMemory))throw new Error('skill task-memory contract mismatch');
    if(learned)this.learner.restore({...learned,randomState:options.seed,staticArm:null});
    if(options.hypotheses)this.hypotheses=new FileHypothesisShadow(this.options.scopes,options.seed,options.mode);
    if(options.sourceClaim)this.sourceClaims=new ForecastClaimMonitor({familyId:createHash('sha256').update(JSON.stringify([options.tenantId,skill!.digest,options.sourceClaim])).digest('hex'),alpha:.05,bet:.5,maxEvents:128});
    this.operations=new OperationLedger({now:()=>this.now(),persist:()=>this.flush()});
    this.decisions=new CounterfactualDecisionLedger({clock:()=>this.now(),maxEntries:10,deliveryEnabled:false});
    this.gateway=new InvocationGateway({contexts:this.contexts,operations:this.operations,policy:new ManifestPolicyEngine(),budget:new LocalBudgetReservationPort(),
      idempotency:new InMemoryIdempotencyStore(),audit:new InMemoryRedactedAuditSink()});
    this.prospective=new ProspectiveMemoryRuntime({now:()=>this.now(),maxTerminalIntentions:10,maxEvidence:32},{operationLedger:this.operations,persistExecutionState:()=>this.flush(),
      hasTool:name=>name===TOOL,issueTool:(_name,args)=>this.invoke(this.find(String(args.taskId)),false)});
    const stateFile=path.join(this.root,'state.json');
    if(fs.existsSync(stateFile)){
      if(fs.statSync(stateFile).size>24*1024*1024)throw new Error('domain checkpoint exceeds capacity');
      const s=JSON.parse(fs.readFileSync(stateFile,'utf8')) as FileChangeSnapshot;
      this.initial=s.initial;this.restore(s);
    }else this.initial=this.readInventory();
  }
  private finiteEntropyIdentity(){const e=this.options.finiteFeedbackEntropy;return e?{method:e.method,sourceId:e.sourceId}:undefined;}
  private finiteFeedbackEnabled(t:FileChangeTask){return !!this.finiteEvidence&&this.options.mode==='shuffled'&&t.phase==='eval';}
  private newFiniteFeedbackDraw(t:FileChangeTask):FileFiniteFeedbackDraw{return {version:'file-finite-feedback-draw.v1',...(this.finiteEntropyIdentity()??{method:'crypto-uniform-48' as const}),numerator:this.options.finiteFeedbackEntropy?this.options.finiteFeedbackEntropy.draw(t.id):randomBytes(6).readUIntBE(0,6)};}
  private savedFiniteFeedback(value:unknown){const d=readFileFiniteFeedbackDraw(value),expected=this.finiteEntropyIdentity();if(d.method!==(expected?.method??'crypto-uniform-48')||d.sourceId!==expected?.sourceId)throw Error('finite feedback entropy identity mismatch');return d;}
  private actionEntropyIdentity(){const e=this.options.actionEntropy;return e?{method:e.method,sourceId:e.sourceId}:undefined;}
  private newActionDraw(t:FileChangeTask,stage:'prior'|'action'){return readFileActionDraw({...this.actionEntropyIdentity()??{method:'crypto-uniform-48'},stage,numerator:this.options.actionEntropy?this.options.actionEntropy.draw(t.id,stage):randomBytes(6).readUIntBE(0,6)},this.actionEntropyIdentity(),stage);}
  private entropyIdentity(){const e=this.options.informationEntropy;return e?{method:e.method,sourceId:e.sourceId}:undefined;}
  private config(){return {...(this.options.finiteFeedbackEntropy?{finiteFeedbackEntropy:this.finiteEntropyIdentity()}:{}),...(this.options.finiteEvidence?{finiteEvidence:structuredClone(this.options.finiteEvidence)}:{}),tenantId:this.options.tenantId,scopes:[...this.options.scopes],seed:this.options.seed,mode:this.options.mode,...(this.options.objective==='valid-config'?{objective:this.options.objective}:{}),...(this.options.information!==undefined?{information:this.options.information}:{}),
    ...(this.options.forecast==='task-window'?{forecast:this.options.forecast}:{}),...(this.options.trainingInformation!==undefined?{trainingInformation:this.options.trainingInformation}:{}),
    ...(this.options.resultQueryLimit?{resultQueryLimit:this.options.resultQueryLimit}:{}),...(this.options.hypotheses?{hypotheses:this.options.hypotheses}:{}),...(this.options.sourceClaim?{sourceClaim:this.options.sourceClaim}:{}),...(this.options.informationLookahead?{informationLookahead:this.options.informationLookahead}:{}),...(this.options.informationBudget!==undefined?{informationBudget:this.options.informationBudget}:{}),...(this.options.informationDiagnostics?{informationDiagnostics:this.options.informationDiagnostics}:{}),...(this.options.feedbackAblation?{feedbackAblation:this.options.feedbackAblation}:{}),...(this.options.informationTiming?{informationTiming:this.options.informationTiming}:{}),...(this.options.informationEntropy?{informationEntropy:this.entropyIdentity()}: {}),...(this.options.conditionalMemory?{conditionalMemory:{...this.options.conditionalMemory}}:{}),...(this.options.evidenceMarginal?{evidenceMarginal:this.options.evidenceMarginal}:{}),...(this.options.evidenceIntervention?{evidenceIntervention:{...this.options.evidenceIntervention}}:{}),...(this.options.evidenceReview?{evidenceReview:this.options.evidenceReview}:{}),...(this.options.evidenceResponse?{evidenceResponse:this.options.evidenceResponse}:{}),...(this.options.evidenceTraining?{evidenceTraining:this.options.evidenceTraining}:{}),...(this.options.evidencePersistence?{evidencePersistence:{...this.options.evidencePersistence}}:{}),...(this.options.observationLearning?{observationLearning:this.options.observationLearning}:{}),...(this.options.informationLearning?{informationLearning:this.options.informationLearning}:{}),...(this.options.actionSampling?{actionSampling:this.options.actionSampling}:{}),...(this.options.actionEntropy?{actionEntropy:this.actionEntropyIdentity()}:{})};}
  private isEvidenceTraining(t:FileChangeTask){return t.phase==='train'&&this.options.evidenceTraining!==undefined;}
  private modeFor(t:FileChangeTask){return t.phase==='train'&&this.options.trainingInformation!==undefined?'full':this.options.mode;}
  private revisionFor(t:FileChangeTask){
    if(t.phase==='train'&&this.options.trainingInformation!==undefined)return undefined;
    const found=this.entries.findIndex(r=>r.task.id===t.id),index=this.recoveryRecordIndex??(found<0?this.entries.length:found);
    for(let i=this.policyRevisions.length-1;i>=0;i--)if(this.policyRevisions[i].firstRecord<=index)return this.policyRevisions[i];
    return undefined;
  }
  private informationFor(t:FileChangeTask){if(t.informationAccess==='unavailable')return 'none' as const;return t.phase==='train'&&this.options.trainingInformation!==undefined?this.options.trainingInformation:this.revisionFor(t)?.information??this.options.information;}
  private defaultPolicyVersion(mode=this.options.mode,commonTraining=false){return `${this.contract().version}/${mode}${this.finiteEvidence?'/'+this.options.finiteEvidence!.version+'/'+this.finiteEvidence.definitionHash:''}${this.options.forecast==='task-window'?'/task-window.v1':''}${this.options.skill?`/skill.${this.options.skill.digest}`:''}${this.options.hypotheses?`/${this.options.hypotheses}`:''}${this.options.sourceClaim?`/${this.options.sourceClaim}`:''}${this.options.informationLookahead?`/${this.options.informationLookahead}`:''}${this.options.informationBudget===undefined?'':`/query-budget.${this.options.informationBudget}`}${this.options.informationDiagnostics?`/${this.options.informationDiagnostics}`:''}${!commonTraining&&this.options.feedbackAblation?`/${this.options.feedbackAblation}`:''}${this.options.informationTiming?`/${this.options.informationTiming}`:''}${this.options.informationEntropy?`/entropy.${this.options.informationEntropy.sourceId}`:''}${this.options.conditionalMemory?`/${this.options.conditionalMemory.version}/half-life.${this.options.conditionalMemory.halfLifeTasks}`:''}${this.options.evidenceMarginal?'/'+this.options.evidenceMarginal:''}${!commonTraining&&this.options.evidenceIntervention?'/factorial-evidence.v1/'+createHash('sha256').update(JSON.stringify(this.options.evidenceIntervention)).digest('hex').slice(0,16):''}${!commonTraining&&this.options.evidenceReview?`/${this.options.evidenceReview}`:''}${!commonTraining&&this.options.evidenceResponse?`/${this.options.evidenceResponse}`:''}${this.options.evidenceTraining?`/${this.options.evidenceTraining}`:''}${this.options.evidencePersistence?`/${this.options.evidencePersistence.version}/lag.${this.options.evidencePersistence.maxLagMs}/minimum.${this.options.evidencePersistence.minimumPairs}`:''}${this.options.observationLearning?`/${this.options.observationLearning}`:''}${!commonTraining&&this.options.informationLearning?`/${this.options.informationLearning}`:''}${this.options.actionSampling?`/${this.options.actionSampling}`:''}${this.options.actionEntropy?`/action-entropy.${this.options.actionEntropy.sourceId}`:''}`;}
  private policyVersion(t:FileChangeTask){return this.revisionFor(t)?.id??this.defaultPolicyVersion(this.modeFor(t),this.isEvidenceTraining(t));}
  private definitionHash(information:FileInformationPolicy){return createHash('sha256').update(JSON.stringify(['file-information-program.v1',this.contract(),this.options.mode,this.options.scopes,this.options.seed,this.options.forecast??'calendar',this.options.resultQueryLimit??0,information,...(this.options.skill?[this.options.skill.digest]:[]),...(this.options.hypotheses?[this.options.hypotheses]:[]),...(this.options.sourceClaim?[this.options.sourceClaim]:[]),...(this.options.informationLookahead?[this.options.informationLookahead]:[]),...(this.options.informationBudget===undefined?[]:[['query-budget.v1',this.options.informationBudget]]),...(this.options.informationDiagnostics?[this.options.informationDiagnostics]:[]),...(this.options.feedbackAblation?[this.options.feedbackAblation]:[]),...(this.options.informationTiming?[this.options.informationTiming]:[]),...(this.options.informationEntropy?[this.entropyIdentity()]:[]),...(this.options.conditionalMemory?[this.options.conditionalMemory]:[]),...(this.options.evidenceMarginal?[this.options.evidenceMarginal]:[]),...(this.options.evidenceIntervention?[this.options.evidenceIntervention]:[]),...(this.options.evidenceReview?[this.options.evidenceReview]:[]),...(this.options.evidenceResponse?[this.options.evidenceResponse]:[]),...(this.options.evidenceTraining?[this.options.evidenceTraining]:[]),...(this.options.evidencePersistence?[this.options.evidencePersistence]:[]),...(this.options.observationLearning?[this.options.observationLearning]:[]),...(this.options.informationLearning?[this.options.informationLearning]:[]),...(this.options.actionSampling?[this.options.actionSampling]:[]),...(this.options.actionEntropy?[this.actionEntropyIdentity()]:[])])).digest('hex');}
  describeInformationPolicy(information:FileInformationPolicy){
    if(this.finiteEvidence)throw Error('finite policy activation requires a new declared run');
    if(this.options.information===undefined||this.options.informationTiming&&information==='randomized'||!['none','value','always','randomized'].includes(information))throw new Error('invalid file information program');
    return {information,definitionHash:this.definitionHash(information)};
  }
  currentInformationPolicy(){
    if(this.options.information===undefined)throw new Error('file information policy not enabled');
    const revision=this.policyRevisions.at(-1);
    return {id:revision?.id??this.defaultPolicyVersion(),information:revision?.information??this.options.information,
      definitionHash:revision?.definitionHash??(this.finiteEvidence?createHash('sha256').update(JSON.stringify(['file-finite-domain-program.v1',this.config()])).digest('hex'):this.definitionHash(this.options.information)),status:this.policyCommitPending?'persistence-pending' as const:'active' as const};
  }
  /** Explicit deployment port. Admission is blocked until the complete revision
   * is durable. Old task receipts and already known operations are never changed. */
  activateInformationPolicy(input:{id:string;information:FileInformationPolicy;expectedPreviousId:string}){
    if(this.finiteEvidence)throw Error('finite policy activation requires a new declared run');
    if(this.options.informationTiming&&input?.information==='randomized')throw new Error('paced timing does not compose with the legacy randomized policy');
    if(!input||typeof input.id!=='string'||!/^[a-zA-Z0-9._/-]{1,200}$/.test(input.id)||!['none','value','always','randomized'].includes(input.information))throw new Error('invalid file policy revision');
    const current=this.currentInformationPolicy(),definitionHash=this.definitionHash(input.information);
    const known=input.id===this.defaultPolicyVersion()?this.definitionHash(this.options.information!):this.policyRevisions.find(r=>r.id===input.id)?.definitionHash;
    if(known!==undefined&&known!==definitionHash)throw new Error('file policy version identity conflict');
    if(current.id===input.id){
      if(current.definitionHash!==definitionHash||![current.id,this.policyRevisions.at(-1)?.previousId].includes(input.expectedPreviousId))throw new Error('stale policy activation');
      this.flush();this.policyCommitPending=false;return this.currentInformationPolicy();
    }
    if(this.active||input.expectedPreviousId!==current.id||this.entries.some(r=>!r.applied&&!r.closure))throw new Error('policy activation requires the current version and closed tasks');
    if(this.policyRevisions.length>=256)throw new Error('policy revision capacity reached');
    const at=this.now(),previous=this.entries.at(-1);
    if(at<(this.policyRevisions.at(-1)?.activatedAt??0)||previous&&at<Math.max(previous.observation!.at,previous.closure?.at??0))throw new Error('policy activation time moved backwards');
    this.policyRevisions.push({id:input.id,information:input.information,definitionHash,previousId:current.id,firstRecord:this.entries.length,activatedAt:at});
    this.policyCommitPending=true;this.flush();this.policyCommitPending=false;return this.currentInformationPolicy();
  }
  private contract(){return fileChangeContract(this.options.objective);}
  /** Derived from original operation attempts; there is no refundable counter. */
  informationAllowance(){
    if(this.options.informationBudget===undefined)return undefined;
    const spent=this.recoveryInformationSpent??this.entries.reduce((n,r)=>n+(r.information?this.operations.get(r.information.operationId)?.attempts.length??0:0),0),limit=this.options.informationBudget;
    if(spent>limit)throw new Error('file information budget exceeded');
    return {version:'file-information-budget.v1' as const,limit,spent,remaining:limit-spent};
  }
  private now(){const n=this.options.now?.()??Date.now();if(!Number.isSafeInteger(n)||n<0)throw new Error('invalid host time');return n;}
  private decisionTimeAllowed(at:number,task:FileChangeTask){return this.options.objective==='valid-config'?at<=task.windowStart:at===task.windowStart;}
  private identity(task:FileChangeTask){return {tenantId:this.options.tenantId,instanceId:task.id,occurrence:this.options.objective==='valid-config'?'verify-valid-config-v1':'verify-window-v1'};}
  private informationIdentity(task:FileChangeTask){return {tenantId:this.options.tenantId,instanceId:task.id,occurrence:'inspect-config-v1'};}
  private informationArgs(r:FileChangeRecord){return {taskId:r.task.id,decisionId:r.information!.decision.id,scope:r.information!.decision.chosenModel.slice('inspect:'.length)};}
  private args(r:FileChangeRecord){return {taskId:r.task.id,decisionId:r.decision.id,scope:r.decision.chosenModel};}
  private find(id:string){const r=this.entries.find(r=>r.task.id===id);if(!r)throw new Error('unknown file task');return r;}
  artifactPath(id:string){if(!/^op1\.[a-f0-9]{64}$/.test(id))throw new Error('invalid operation key');return path.join(this.root,'artifacts',`${id}.json`);}
  private readFile(scope:string){
    if(!this.options.scopes.includes(scope))throw new Error('scope outside allowlist');
    const p=path.join(this.root,'input',`${scope}.txt`),s=fs.lstatSync(p);
    if(!s.isFile()||s.isSymbolicLink()||s.size>FILE_CHANGE_CONTRACT.maxFileBytes)throw new Error('invalid bounded source file');
    return fs.readFileSync(p).toString('base64');
  }
  private readInventory():FileInventory{return Object.fromEntries(this.options.scopes.map(s=>[s,this.readFile(s)]));}
  private validateTask(t:FileChangeTask){
    if(this.options.evidenceMarginal&&!t?.evidencePlan&&!t?.evidenceFrom)throw Error('query-stage requires paired task targets');
    if(!t||typeof t.id!=='string'||!/^[a-zA-Z0-9._-]{1,96}$/.test(t.id)||!['train','eval'].includes(t.phase)
      ||[t.windowStart,t.windowEnd,t.deadlineAt].some(x=>!Number.isSafeInteger(x)||x<0)
      ||t.windowEnd-t.windowStart!==1000||t.deadlineAt<t.windowEnd||t.deadlineAt-t.windowEnd>1000)throw new Error('invalid file task window');
    if(t.informationAccess!==undefined&&(t.informationAccess!=='unavailable'||!this.options.observationLearning))throw new Error('invalid task information availability');
    if(t.purpose!==undefined&&(t.purpose!=='observation-only'||!this.options.observationLearning||this.options.informationLookahead||this.options.informationTiming||t.phase!=='eval'&&!this.options.evidencePersistence||!['always','none',...(this.options.evidencePersistence?['value']:[])].includes(this.informationFor(t)!)))throw new Error('invalid observation-only task contract');
    if(t.evidencePlan!==undefined){const e=t.evidencePlan,x=e?.target;if(!this.options.evidencePersistence||t.purpose!=='observation-only'||t.evidenceFrom||!e||!equal(Object.keys(e).sort(),['context','target'])||typeof e.context!=='string'||!/^[a-zA-Z0-9._/-]{1,96}$/.test(e.context)||!x||!equal(Object.keys(x).sort(),['deadlineAt','id','windowEnd','windowStart'])||typeof x.id!=='string'||!/^[a-zA-Z0-9._-]{1,96}$/.test(x.id)||x.id===t.id||[x.windowStart,x.windowEnd,x.deadlineAt].some(n=>!Number.isSafeInteger(n)||n<0)||x.windowEnd-x.windowStart!==1000||x.deadlineAt<x.windowEnd||x.deadlineAt>x.windowEnd+1000||x.windowStart<=t.windowEnd||x.windowStart-t.windowEnd>this.options.evidencePersistence.maxLagMs)throw Error('invalid evidence target plan');}
    if(t.evidenceFrom!==undefined&&(!this.options.evidencePersistence||t.purpose||t.informationAccess!=='unavailable'||!t.evidenceFrom||!equal(Object.keys(t.evidenceFrom).sort(),['context','taskId'])||typeof t.evidenceFrom.context!=='string'||!/^[a-zA-Z0-9._/-]{1,96}$/.test(t.evidenceFrom.context)||typeof t.evidenceFrom.taskId!=='string'))throw Error('invalid evidence source link');
    if(this.options.evidencePersistence&&t.purpose==='observation-only'&&!t.evidencePlan)throw Error('persistence observation requires a frozen target');
    this.finiteEvidence?.validateTask(t);
    if(this.options.informationLookahead&&(t.phase!=='eval'||!Number.isSafeInteger(t.remainingTasks)||t.remainingTasks!<1||t.remainingTasks!>128||!Number.isSafeInteger(t.windowStart+3000)))throw new Error('learning rollout requires a finite evaluation quota');
  }
  private validateContinuation(t:FileChangeTask,previous?:FileChangeTask){
    if(previous?.evidencePlan){const e=previous.evidencePlan,{id,windowStart,windowEnd,deadlineAt}=t;if(!equal({id,windowStart,windowEnd,deadlineAt},e.target)||!equal(t.evidenceFrom,{context:e.context,taskId:previous.id})||t.phase!==previous.phase)throw Error('continuation contradicts original evidence target');}
    else if(t.evidenceFrom)throw Error('evidence source must be the immediately previous task');
    if(this.options.informationLookahead&&previous&&(t.remainingTasks!==previous.remainingTasks!-1||t.windowStart!==previous.windowStart+3000))throw new Error('learning rollout quota or task cadence changed');
  }
  private mixture(){return this.options.hypotheses==='source-local-mixture.v1';}
  private savedDraw(value:unknown){
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='method,numerator'||(value as {method:unknown}).method!=='crypto-uniform-48')throw new Error('missing original hypothesis draw');
    const n=(value as {numerator:number}).numerator;if(!Number.isSafeInteger(n)||n<0||n>=2**48)throw new Error('invalid original hypothesis draw');return n;
  }
  private choose(t:FileChangeTask,numerator?:number,originalActionDraw?:FileActionRandomization):FileDecisionChoice{
    const continuation=this.finiteEvidence?undefined:this.evidenceContinuation(t),queryStageForecast=this.options.evidenceMarginal&&t.evidencePlan?this.learner.queryStageForecast(t.evidencePlan.context,t.phase):undefined,queryConditional=queryStageForecast?Object.fromEntries(this.options.scopes.map(scope=>[scope,queryStageForecast.scopes[scope].probability])):undefined;
    const trainingPreference=(t.phase==='train'&&this.options.evidenceTraining||continuation?.experiment)?continuation?.queryScope??undefined:undefined;
    const choice={...this.learner.choose(t.windowStart,t.phase,originalActionDraw?.numerator,queryConditional??continuation?.conditionalPredictions,trainingPreference,continuation?.experiment),...(queryStageForecast?{queryStageForecast}:{}),...(continuation?{evidenceContinuation:continuation}:{}),...(originalActionDraw?{actionRandomization:originalActionDraw}:{})},hypotheses=this.hypotheses?.predict(t,choice);
    if(this.finiteEvidence){
      const source=t.evidenceFrom?this.evidenceSource(t):undefined,receipt=source?source.decision.context.finiteEvidence as ReturnType<FileFinitePolicy['query']>:this.finiteEvidence.query(t,this.informationAllowance()!.remaining);
      const finite=this.finiteEvidence.choice(t,receipt,originalActionDraw!.numerator,source);
      return {...choice,...finite,baseForecast:choice,rawPredictions:Object.fromEntries(this.options.scopes.map(s=>[s,1])),conditionalPredictions:finite.predictions,expectedNetValue:this.expectedNet(finite.predictions,0)};
    }
    if(!this.mixture())return {...choice,...(hypotheses?{hypotheses}:{})};
    const mixed=chooseHypothesisAction(hypotheses!,numerator!);
    return {...choice,predictions:mixed.predictions,probabilities:mixed.probabilities,chosen:mixed.chosen,expectedNetValue:this.expectedNet(mixed.predictions,0),
      hypotheses:{...hypotheses!,role:'mixture-advice-not-policy-value',controller:'source-local-mixture.v1',randomization:{method:'crypto-uniform-48',numerator:numerator!}}};
  }
  private evidenceSource(t:FileChangeTask){const records=this.recoveryRecords??this.entries,index=records.findIndex(r=>r.task.id===t.id),source=records[index<0?records.length-1:index-1];if(!t.evidenceFrom||source?.task.id!==t.evidenceFrom.taskId||!source.task.evidencePlan||source.task.evidencePlan.context!==t.evidenceFrom.context||!source.observationApplied)throw Error('missing verified preceding observation');return source;}
  private evidenceContinuation(t:FileChangeTask){
    if(!t.evidenceFrom)return undefined;
    return fileEvidenceContinuation(this.evidenceSource(t),t,{...this.options,evidencePersistence:this.options.evidencePersistence!});
  }
  private learnEvidencePair(r:FileChangeRecord){
    if(!r.task.evidenceFrom)return;
    const event=fileAcquiredEvidencePair(this.evidenceSource(r.task),r,this.options.evidencePersistence!.maxLagMs);
    if(event)this.learner.learnTransition(event,r.task.phase);
  }
  private expectedNet(predictions:Record<string,number>,attempts:number){const c=this.contract();return Object.fromEntries(this.options.scopes.map(s=>[s,c.benefit*predictions[s]-c.reasoning-1000*c.waitPerMs-c.action-c.verification-c.failedGoal*(1-predictions[s])-attempts*FILE_INFORMATION_COST]));}
  private capture(d:Parameters<FileChangeLearner['capture']>[0]){this.learner.capture(this.mixture()?this.hypotheses!.modelReceipt(d,'source'):d);this.hypotheses?.capture(d);}
  private learnEvidence(r:FileChangeRecord,atomic=true){
    // Single and dual-model updates share the same atomic model boundary.
    // Raw verification and operation facts were committed before this call.
    const source=atomic?this.learner.snapshot():undefined,local=atomic?this.hypotheses?.snapshot():undefined,finite=atomic?this.finiteEvidence?.snapshot():undefined;
    try{this.learner.learn(this.mixture()?this.hypotheses!.sourceRecord(r):r);this.hypotheses?.learn(r);this.learnEvidencePair(r);if(this.finiteEvidence)this.finiteEvidence.observe({config:this.config(),records:[this.evidenceSource(r.task),r],operations:this.operations.snapshot()});}
    catch(error){if(source)this.learner.restore(source);if(local)this.hypotheses!.restore(local);if(finite)this.finiteEvidence!.rollback(finite);throw error;}
  }
  private decisionContext(t:FileChangeTask,baseline:FileInventory,choice:FileDecisionChoice){
    const contract=this.contract(),allowance=this.informationAllowance(),available=t.informationAccess!=='unavailable'&&this.options.information!==undefined&&(allowance?.remaining??1)>0;
    return {metric:contract.version,predictionTarget:choice.queryStageForecast||choice.finiteEvidence&&t.evidencePlan?'inspected-revision-changed-and-config-valid':contract.predictionTarget,phase:t.phase,mode:this.modeFor(t),
      ...(t.evidencePlan?{evidencePlan:structuredClone(t.evidencePlan)}:{}),...(t.evidenceFrom?{evidenceFrom:{...t.evidenceFrom}}:{}),...(choice.evidenceContinuation?{evidenceContinuation:structuredClone(choice.evidenceContinuation)}:{}),...(choice.queryStageForecast?{queryStageForecast:structuredClone(choice.queryStageForecast)}:{}),
      ...(choice.finiteEvidence?{finiteEvidence:structuredClone(choice.finiteEvidence),...(choice.finiteSource?{finiteSource:choice.finiteSource}:{})}:{}),
      ...(t.purpose?{purpose:t.purpose,measurementOnly:true}:{}),...(t.informationAccess?{informationAccess:t.informationAccess}:{}),
      windowStart:t.windowStart,windowEnd:t.windowEnd,deadlineAt:t.deadlineAt,
      baselineDigests:Object.fromEntries(this.options.scopes.map(s=>[s,fileDigest(baseline[s])])),
      ...(choice.finiteEvidence?{predictionComposition:'finite-world-direct.v1',baseForecast:choice.baseForecast,rawPredictions:choice.rawPredictions,conditionalPredictions:choice.conditionalPredictions,expectedNetValue:choice.expectedNetValue}:this.mixture()?{predictionComposition:'equal-source-local-advice.v1',expectedNetValue:choice.expectedNetValue}:{rawPredictions:choice.rawPredictions,
        ...(choice.conditionalPredictions?{conditionalPredictions:choice.conditionalPredictions,expectedNetValue:choice.expectedNetValue}:{}),
        ...(choice.windowForecast?{worldForecastTarget:'baseline-change-given-file-task',windowForecast:choice.windowForecast,parameterAt:choice.parameterAt}:{})}),
      ...(this.informationFor(t)!==undefined?{informationPolicy:this.informationFor(t)}:{}),
      ...(this.options.informationLookahead?{informationLookahead:this.options.informationLookahead,remainingTasks:t.remainingTasks!,nextTaskAt:t.windowStart+3000}:{}),
      ...(allowance?{informationAllowance:allowance}:{}),
      ...(this.options.informationDiagnostics?{informationDiagnostics:this.options.informationDiagnostics}:{}),
      ...(!this.isEvidenceTraining(t)&&this.options.feedbackAblation?{feedbackAblation:this.options.feedbackAblation}:{}),
      ...(this.options.informationTiming?{informationTiming:this.options.informationTiming}:{}),
      ...(this.options.informationEntropy?{informationEntropy:this.entropyIdentity()}:{}),
      ...(this.revisionFor(t)?{policyDefinitionHash:this.revisionFor(t)!.definitionHash}:{}),
      ...(this.options.skill?{skill:this.skillBinding()}:{}),
      ...(this.options.conditionalMemory?{conditionalMemory:{...this.options.conditionalMemory},conditionalEvidence:choice.conditionalEvidence}:{}),
      ...(this.options.evidenceMarginal?{evidenceMarginal:this.options.evidenceMarginal}:{}),...(!this.isEvidenceTraining(t)&&this.options.evidenceIntervention?{evidenceIntervention:{...this.options.evidenceIntervention}}:{}),...(!this.isEvidenceTraining(t)&&this.options.evidenceReview?{evidenceReview:this.options.evidenceReview}:{}),...(!this.isEvidenceTraining(t)&&this.options.evidenceResponse?{evidenceResponse:this.options.evidenceResponse}:{}),...(this.options.evidenceTraining?{evidenceTraining:this.options.evidenceTraining}:{}),...(this.options.evidencePersistence?{evidencePersistence:{...this.options.evidencePersistence}}:{}),...(this.options.observationLearning?{observationLearning:this.options.observationLearning}:{}),...(!this.isEvidenceTraining(t)&&this.options.informationLearning?{informationLearning:this.options.informationLearning}:{}),
      ...(this.options.actionSampling?{actionSampling:this.options.actionSampling,actionDistribution:choice.actionDistribution,actionRandomization:choice.actionRandomization,...(this.options.actionEntropy?{actionEntropy:this.actionEntropyIdentity()}:{})}:{}),
      ...(choice.hypotheses?{hypotheses:choice.hypotheses}:{}),
      resourceBudget:{unit:FILE_CHANGE_CONTRACT.unit,total:(t.purpose==='observation-only'?0.7:FILE_CHANGE_CONTRACT.maxTaskCredits)+(available?FILE_INFORMATION_COST:0)+(this.options.resultQueryLimit??0)*FILE_CHANGE_CONTRACT.verification,modelTokens:0,actionAttempts:t.purpose==='observation-only'?0:1,
        ...(this.options.information!==undefined?{informationAttempts:available?1:0}:{}),...(this.options.resultQueryLimit?{resultQueries:this.options.resultQueryLimit}:{})}};
  }
  private informationInput(r:FileChangeRecord,numerator?:number):CounterfactualDecisionInput{
    const policy=this.informationFor(r.task)!,d=r.priorDecision??r.decision,allowance=d.context.informationAllowance as ReturnType<FileChangeDomain['informationAllowance']>;
    let randomization:{method:'crypto-uniform-48'|'host-uniform-48.v1';numerator:number;sourceId?:string}|undefined;
    if(policy==='randomized'||this.options.informationTiming||r.task.evidencePlan&&r.task.phase==='eval'&&(this.options.evidenceReview||this.options.evidenceIntervention)){
      // Recovery consumes the original evidence, never a new random draw. This
      // RNG is independent of the task controller and downstream policy RNG.
      const identity=this.entropyIdentity(),saved=numerator===undefined?r.information?.decision.context.randomization:{...(identity??{method:'crypto-uniform-48'}),numerator};
      if(!saved||typeof saved!=='object'||Array.isArray(saved)||Object.keys(saved).sort().join(',')!==(identity?'method,numerator,sourceId':'method,numerator')
        ||(saved as Record<string,unknown>).method!==(identity?.method??'crypto-uniform-48')||identity&&(saved as Record<string,unknown>).sourceId!==identity.sourceId||!Number.isSafeInteger((saved as Record<string,unknown>).numerator)
        ||Number((saved as Record<string,unknown>).numerator)<0||Number((saved as Record<string,unknown>).numerator)>=2**48)throw new Error('invalid original information randomization');
      randomization=saved as typeof randomization;
    }
    if(this.finiteEvidence&&r.task.evidencePlan){
      const receipt=d.context.finiteEvidence as ReturnType<FileFinitePolicy['query']>,keys=['none',...this.options.scopes.map(s=>'inspect:'+s)],selected=receipt.selected;
      return {nodeId:r.task.id,taskType:'file-observation-choice',chosenModel:selected,candidates:keys,policyVersion:this.policyVersion(r.task)+'/finite-query.v1',
        predictions:Object.fromEntries(keys.map(k=>[k,k==='none'?0:d.predictions[k.slice(8)]!])),behaviorProbabilities:Object.fromEntries(keys.map(k=>[k,Number(k===selected)])),budget:{...d.budget},
        context:{parentDecisionId:d.id,purpose:r.task.purpose,evidencePlan:structuredClone(r.task.evidencePlan),finiteEvidence:structuredClone(receipt),predictionTarget:'inspected-revision-changed-and-config-valid',quotedCost:FILE_INFORMATION_COST,unit:'work-credit',resourceBudget:d.context.resourceBudget,informationAllowance:allowance}};
    }
    if(r.task.evidencePlan){
      const value=fileEvidenceValue({scopes:this.options.scopes,model:this.learner.evidenceForecast(r.task.evidencePlan.context),...(this.options.evidenceMarginal==='query-goal-joint.v1'?{goalForecast:this.learner.goalStageForecast(r.task.evidencePlan.context,r.task.phase)}:{}),currentChange:d.context.rawPredictions as Record<string,number>,currentAcceptance:d.context.conditionalPredictions as Record<string,number>,futureChange:d.context.rawPredictions as Record<string,number>,cost:FILE_INFORMATION_COST,...(r.task.phase==='eval'&&this.options.evidenceResponse?{fixedResponse:true as const}:{}),...(r.task.phase==='train'&&this.options.evidenceTraining?{queryPreferred:true as const}:{}),...(r.task.phase==='eval'&&this.options.mode==='static'?{fixedPreferred:(d.context.actionDistribution as {preferred:string}).preferred}:{}),...(r.task.phase==='eval'&&!this.isEvidenceTraining(r.task)&&this.options.informationLearning?{queryAffectsChoice:false as const}:{})}),scopes=this.options.scopes,keys=['none',...scopes.map(s=>'inspect:'+s)],fallback=scopes.reduce((a,b)=>d.predictions[b]!*(1-d.predictions[b]!)>d.predictions[a]!*(1-d.predictions[a]!)?b:a),best=value.bestScope??fallback;
      const available=(allowance?.remaining??1)>0&&r.task.informationAccess!=='unavailable',review=r.task.phase==='eval'&&this.options.evidenceReview?{version:this.options.evidenceReview,reason:!value.identified||value.netIncrement!<=0?'nonpositive-or-unidentified-model-value':'positive-model-value',longTermGainClaimed:false,followup:'query-matched-experiment.v1',additionalQueryCost:FILE_INFORMATION_COST,goalValueRange:[-2.2,8.3]}:undefined;
      const history=this.recoveryRecords??this.entries,index=history.findIndex(x=>x.task.id===r.task.id),ordinal=history.slice(0,index<0?history.length:index).filter(x=>x.task.phase==='eval'&&x.task.evidencePlan).length;
      const intervention=r.task.phase==='eval'&&this.options.evidenceIntervention?factorialEvidenceDecision(this.options.evidenceIntervention,scopes,randomization!.numerator,ordinal,available,this.options.mode==='static'):undefined;
      const probability=!available?0:policy==='always'?1:policy==='value'?(value.identified&&value.netIncrement!>0?1:review?.5:0):0;
      const selected=probability===1||probability===.5&&randomization!.numerator<2**47?'inspect:'+best:'none';
      return {nodeId:r.task.id,taskType:'file-observation-choice',chosenModel:intervention?.chosenModel??selected,candidates:keys,policyVersion:this.policyVersion(r.task)+'/evidence-value.v1',predictions:Object.fromEntries(keys.map(k=>[k,k==='none'?0:d.predictions[k.slice(8)]!])),behaviorProbabilities:intervention?.behaviorProbabilities??Object.fromEntries(keys.map(k=>[k,k==='none'?1-probability:k==='inspect:'+best?probability:0])),budget:{...d.budget},context:{parentDecisionId:d.id,purpose:r.task.purpose,evidencePlan:structuredClone(r.task.evidencePlan),evidenceValue:value,...(intervention?{intervention:intervention.intervention,randomization}:{}),...(review?{review,randomization}:{}),predictionTarget:'inspected-revision-changed-and-config-valid',quotedCost:FILE_INFORMATION_COST,unit:'work-credit',resourceBudget:d.context.resourceBudget,...(allowance?{informationAllowance:allowance}:{})}};
    }
    if(r.task.purpose==='observation-only'){
      const scopes=this.options.scopes,keys=['none',...scopes.map(s=>'inspect:'+s)],scores=Object.fromEntries(scopes.map(s=>[s,d.predictions[s]!*(1-d.predictions[s]!) ])),best=scopes.reduce((a,b)=>scores[b]>scores[a]?b:a);
      const selected=policy==='always'&&(allowance?.remaining??1)>0?'inspect:'+best:'none';
      return {nodeId:r.task.id,taskType:'file-observation-choice',chosenModel:selected,candidates:keys,policyVersion:this.policyVersion(r.task)+'/observation-choice.v1',
        predictions:Object.fromEntries(keys.map(k=>[k,k==='none'?0:d.predictions[k.slice(8)]!])),behaviorProbabilities:Object.fromEntries(keys.map(k=>[k,Number(k===selected)])),budget:{...d.budget},
        context:{parentDecisionId:d.id,purpose:r.task.purpose,predictionTarget:'inspected-revision-changed-and-config-valid',quotedCost:FILE_INFORMATION_COST,unit:'work-credit',resourceBudget:d.context.resourceBudget,
          selection:{version:'maximum-predictive-variance.v1',scores,policyBenefitClaimed:false},...(allowance?{informationAllowance:allowance}:{})}};
    }
    const rollout=this.options.informationLookahead?chooseFileLookahead({predictions:d.predictions as Record<string,number>,probabilities:d.behaviorProbabilities!,
      change:d.context.rawPredictions as Record<string,number>,acceptance:d.context.conditionalPredictions as Record<string,number>,baselineAccepted:Object.fromEntries(this.options.scopes.map(s=>[s,acceptsFileConfiguration(r.baseline[s])])),
      cost:FILE_INFORMATION_COST,mode:policy,horizon:2,...(this.options.evidenceMarginal?{evidenceMarginal:this.options.evidenceMarginal}:{}),...(this.options.evidenceIntervention?{evidenceIntervention:{...this.options.evidenceIntervention}}:{}),...(this.options.evidenceReview?{evidenceReview:this.options.evidenceReview}:{}),...(this.options.evidenceResponse?{evidenceResponse:this.options.evidenceResponse}:{}),...(this.options.evidenceTraining?{evidenceTraining:this.options.evidenceTraining}:{}),...(this.options.evidencePersistence?{evidencePersistence:{...this.options.evidencePersistence}}:{}),...(this.options.observationLearning?{observationLearning:this.options.observationLearning}:{}),...(!this.isEvidenceTraining(r.task)&&this.options.informationLearning?{informationLearning:this.options.informationLearning}:{}),...(this.options.actionSampling?{actionSampling:this.options.actionSampling}:{}),...(this.options.informationTiming?{informationTiming:this.options.informationTiming}:{}),remainingTasks:r.task.remainingTasks!,...(allowance?{informationRemaining:allowance.remaining}:{}),...(this.options.informationDiagnostics?{evidenceDiagnostics:true}:{}),...(randomization?{draw:randomization.numerator/2**48}:{})},
      r.task.remainingTasks===1||allowance?.remaining===0?()=>{throw new Error('terminal or exhausted task cannot project further acquisition');}:this.learner.informationProjector(r.task,d,r.task.windowStart+3000)):undefined;
    const exhausted=allowance?.remaining===0?{selected:'none',predictions:{none:this.options.scopes.reduce((n,s)=>n+d.predictions[s]!*d.behaviorProbabilities![s],0)},predictedGain:{none:0},probabilities:{none:1}}:undefined;
    const choice=rollout??exhausted??(this.mixture()?chooseHypothesisInformation(d.context.hypotheses as unknown as FileHypothesisPredictions,policy,FILE_INFORMATION_COST,randomization?randomization.numerator/2**48:undefined)
      :chooseFileInformation(d.predictions as Record<string,number>,policy,FILE_INFORMATION_COST,randomization?randomization.numerator/2**48:undefined,this.options.actionSampling,this.options.actionSampling?d.behaviorProbabilities!:undefined));
    return {nodeId:r.task.id,taskType:'file-information-choice',chosenModel:choice.selected,candidates:Object.keys(choice.predictions),
      policyVersion:`file-information.v1/${policy}${this.revisionFor(r.task)?`/${this.revisionFor(r.task)!.id}`:''}${this.mixture()?'/source-local-mixture.v1':''}${this.options.informationLookahead?`/${this.options.informationLookahead}`:''}${allowance?`/query-budget.${allowance.limit}`:''}${this.options.informationDiagnostics?`/${this.options.informationDiagnostics}`:''}${!this.isEvidenceTraining(r.task)&&this.options.feedbackAblation?`/${this.options.feedbackAblation}`:''}${this.options.informationTiming?`/${this.options.informationTiming}`:''}${this.options.informationEntropy?`/entropy.${this.options.informationEntropy.sourceId}`:''}${this.options.conditionalMemory?`/${this.options.conditionalMemory.version}/half-life.${this.options.conditionalMemory.halfLifeTasks}`:''}${this.options.evidenceTraining?`/${this.options.evidenceTraining}`:''}${this.options.evidencePersistence?`/${this.options.evidencePersistence.version}/lag.${this.options.evidencePersistence.maxLagMs}/minimum.${this.options.evidencePersistence.minimumPairs}`:''}${this.options.observationLearning?`/${this.options.observationLearning}`:''}${!this.isEvidenceTraining(r.task)&&this.options.informationLearning?`/${this.options.informationLearning}`:''}${this.options.actionSampling?`/${this.options.actionSampling}`:''}${this.options.actionEntropy?`/action-entropy.${this.options.actionEntropy.sourceId}`:''}`,predictions:choice.predictions,behaviorProbabilities:choice.probabilities,budget:{...d.budget},
      context:{parentDecisionId:d.id,priorPredictions:d.predictions,predictedGain:choice.predictedGain,quotedCost:FILE_INFORMATION_COST,
        unit:'work-credit',assumption:rollout?(allowance?'bounded learning rollout; fixed on-time verification and future cadence; budget-feasible myopic terminal policy; predictions are not verified returns':'bounded learning rollout; fixed on-time verification and future cadence; no-query terminal continuation; predictions are not verified returns'):this.mixture()?'independent marginal Bernoulli candidates, exact revision, equal advice mixture, one-step value only':'independent Bernoulli candidates, exact current revision, epsilon=0.1 downstream',resourceBudget:d.context.resourceBudget,...(allowance?{informationAllowance:allowance}:{}),
        ...(rollout?{learningRollout:{...rollout.plan,nextTaskAt:r.task.windowStart+3000,learningAt:r.task.windowEnd}}:{}),...(randomization?{randomization}:{})}};
  }
  private actionAfterInformationInput(r:FileChangeRecord,numerator?:number,originalActionDraw?:FileActionRandomization,originalFeedback?:FileFiniteFeedbackDraw):CounterfactualDecisionInput{
    const prior=r.priorDecision??r.decision,predictions={...prior.predictions} as Record<string,number>,o=r.information!.observation;
    if(this.mixture()){
      const n=numerator??this.savedDraw((r.decision.context.hypotheses as unknown as FileHypothesisPredictions).actionRandomization),h=prior.context.hypotheses as unknown as FileHypothesisPredictions;
      const mixed=chooseHypothesisAction(h,n,o);
      const final={...this.hypotheses!.afterInformation(h,mixed.source,o,r.information!.attempts),actionRandomization:{method:'crypto-uniform-48' as const,numerator:n},
        actionForecasts:{source:mixed.source,local:mixed.local,executed:mixed.predictions},sourceActionNetValue:this.expectedNet(mixed.source,r.information!.attempts)};
      return this.withSourceClaim({nodeId:r.task.id,taskType:prior.taskType,chosenModel:mixed.chosen,candidates:[...this.options.scopes],policyVersion:prior.policyVersion,predictions:mixed.predictions,behaviorProbabilities:mixed.probabilities,budget:{...prior.budget},
        context:{...prior.context,hypotheses:final,priorDecisionId:prior.id,informationDecisionId:r.information!.decision.id,expectedNetValue:this.expectedNet(mixed.predictions,r.information!.attempts),observedRevision:o?{scope:o.scope,digest:o.digest,at:o.at,qualifies:o.qualifies}:null}});
    }
    const finiteFeedback=this.finiteFeedbackEnabled(r.task)?this.savedFiniteFeedback(originalFeedback??r.decision.context.finiteFeedback):undefined;
    if(o)predictions[o.scope]=o.qualifies?1:0;
    const actionRandomization=this.options.actionSampling?originalActionDraw??readFileActionDraw(r.decision.context.actionRandomization,this.actionEntropyIdentity(),'action'):undefined;
    const choice=this.learner.chooseAfterInformation(predictions,!o?prior.behaviorProbabilities??undefined:undefined,actionRandomization?.numerator);
    const c=this.contract(),expectedNetValue=Object.fromEntries(this.options.scopes.map(s=>[s,c.benefit*predictions[s]-c.reasoning-1000*c.waitPerMs-c.action-c.verification-c.failedGoal*(1-predictions[s])-r.information!.attempts*FILE_INFORMATION_COST]));
    return this.withSourceClaim({nodeId:r.task.id,taskType:prior.taskType,chosenModel:choice.chosen,candidates:[...this.options.scopes],policyVersion:prior.policyVersion,
      predictions:choice.predictions,behaviorProbabilities:choice.probabilities,budget:{...prior.budget},context:{...prior.context,...(finiteFeedback?{finiteFeedback}:{}),
        ...(actionRandomization?{actionRandomization,actionDistribution:choice.actionDistribution}:{}),
        ...(this.hypotheses?{hypotheses:this.hypotheses.afterInformation(prior.context.hypotheses as unknown as FileHypothesisPredictions,choice.predictions,o,r.information!.attempts)}:{}),
        priorDecisionId:prior.id,informationDecisionId:r.information!.decision.id,expectedNetValue,
        observedRevision:o?{scope:o.scope,digest:o.digest,at:o.at,qualifies:o.qualifies}:null}});
  }
  private withSourceClaim(input:CounterfactualDecisionInput):CounterfactualDecisionInput{
    if(!this.sourceClaims)return input;
    const h=input.context.hypotheses as unknown as FileHypothesisPredictions,{familyId,alpha,bet}=this.sourceClaims.diagnostics();
    return {...input,context:{...input.context,sourceClaim:{version:this.options.sourceClaim!,familyId,alpha,bet,forecast:h.actionForecasts!.source[input.chosenModel]}}};
  }
  private reserveSourceClaim(r:FileChangeRecord,d:FileChangeRecord['decision']){
    if(!this.sourceClaims)return;
    const claim=d.context.sourceClaim as {forecast:number};
    this.sourceClaims.reserve({decisionId:d.id,operationId:r.operationId,policyVersion:d.policyVersion,forecast:claim.forecast,at:d.at,deadlineAt:r.task.deadlineAt});
  }
  /** Consume only host-verified raw evidence. This journal is independent of
   * learner application; an internal learning failure cannot erase a result. */
  private updateSourceClaim(r:FileChangeRecord){
    if(!this.sourceClaims||!r.priorDecision)return;
    if(r.closure){this.sourceClaims.excludeUnexecuted(r.decision.id,r.closure.reason);return;}
    if(!this.operations.get(r.operationId)?.attempts.length||!r.observation||!r.verdict)return;
    const missing=r.originalResult?.observation??(r.verdict.status==='result-missing'?r.observation:undefined);
    if(missing)this.sourceClaims.markMissing(r.decision.id,`${r.decision.id}/missing/${missing.at}`);
    if(typeof r.verdict.goalAchieved==='boolean')this.sourceClaims.observe({decisionId:r.decision.id,outcome:r.verdict.goalAchieved,at:r.observation.at,evidenceId:`${r.decision.id}/goal-observation/${r.observation.at}`});
  }
  async plan(task:FileChangeTask):Promise<FileChangeRecord>{
    if(this.active||this.policyCommitPending)throw new Error('file domain busy or policy persistence pending');this.validateTask(task);
    const old=this.entries.find(r=>r.task.id===task.id);if(old){if(!equal(old.task,task))throw new Error('task-identity-conflict');this.flush();return structuredClone(old);}
    if(this.entries.length>=128)throw new Error('file domain capacity reached; archive the complete run before starting a new instance');
    const now=this.now();
    this.validateSkillTask(task,now);
    if(!this.decisionTimeAllowed(now,task))throw new Error('decision must precede the observation window');
    const previous=this.entries.at(-1);
    this.validateContinuation(task,previous?.task);
    if(previous?.task.purpose==='observation-only'&&!previous.observationApplied)throw new Error('previous observation learning is pending');
    if(previous&&(!previous.applied&&!previous.closure||task.windowStart<previous.task.windowEnd||now<previous.observation!.at||now<(previous.closure?.at??0)))throw new Error('previous result not yet observed or time moved backwards');
    const before={learner:this.learner.snapshot(),hypotheses:this.hypotheses?.snapshot(),decisions:this.decisions.snapshot(),goals:this.goals.serialize()};
    let prepared=false;
    this.active=true;
    try{
      const baseline=structuredClone(previous?.observation?.files??this.initial),choice=this.choose(task,this.mixture()?randomBytes(6).readUIntBE(0,6):undefined,this.options.actionSampling?this.newActionDraw(task,'prior'):undefined);
      const goal=this.goals.generateGoalsFromInsights([{source:'user',category:'file-change',taskType:'verified-file-change',severity:1,message:task.id,suggestion:'Verify a changed file before its deadline'}])[0];
      if(!goal)throw new Error('file goal admission failed');
      const [subtask]=await this.goals.decompose(goal.id);this.goals.setAcceptance(goal.id,{criteria:[{metric:'verifiedChangedFile',min:1}]});
      if(!this.decisionTimeAllowed(this.now(),task))throw new Error('planning crossed the observation window start');
      const d=this.decisions.capture({nodeId:task.id,taskType:'verified-file-change',chosenModel:choice.chosen,candidates:[...this.options.scopes],
        policyVersion:this.policyVersion(task),context:this.decisionContext(task,baseline,choice),predictions:choice.predictions,behaviorProbabilities:choice.probabilities,
        budget:{tokens:0,cost:null,wallClockMs:task.deadlineAt-task.windowStart}});
      if(!this.decisionTimeAllowed(d.at,task))throw new Error('decision capture crossed the observation window start');
      this.capture(d);
      const r:FileChangeRecord={task:structuredClone(task),decision:d,baseline,operationId:operationId(this.identity(task)),goalId:goal.id,subtaskId:subtask.id,applied:false};
      if(this.options.information!==undefined){
        const numerator=this.informationFor(task)==='randomized'||this.options.informationTiming||task.evidencePlan&&task.phase==='eval'&&(this.options.evidenceReview||this.options.evidenceIntervention)?(this.options.informationEntropy?this.options.informationEntropy.draw(task.id):randomBytes(6).readUIntBE(0,6)):undefined;
        if(numerator!==undefined&&(!Number.isSafeInteger(numerator)||numerator!<0||numerator!>=2**48))throw new Error('invalid host information entropy');
        r.information={policy:this.informationFor(task)!,decision:this.decisions.capture(this.informationInput(r,numerator)),operationId:operationId(this.informationIdentity(task)),attempts:0};
        if(!this.decisionTimeAllowed(r.information.decision.at,task))throw new Error('information decision crossed the observation window start');
      }
      this.entries.push(r);prepared=true;this.flush();return structuredClone(r);
    }catch(error){
      // A preparation failure must not strand a goal, consume RNG state, or leave
      // an orphan receipt. After a complete record exists, retain it on disk error
      // and retry only its persistence before any tool execution.
      if(!prepared){this.learner.restore(before.learner);if(before.hypotheses)this.hypotheses!.restore(before.hypotheses);this.decisions.restore(before.decisions);this.goals.deserialize(before.goals);}
      throw error;
    }finally{this.active=false;}
  }
  private readArtifact(id:string):string|null{
    const file=this.artifactPath(id);if(!fs.existsSync(file))return null;
    const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>128*1024)throw new Error('invalid bounded artifact');
    return fs.readFileSync(file,'utf8');
  }
  private validateInformation(r:FileChangeRecord,o:FileInformationObservation){
    const info=r.information!,args=this.informationArgs(r);
    if(!o||o.version!=='file-inspection.v1'||o.taskId!==r.task.id||o.decisionId!==info.decision.id||o.operationId!==info.operationId
      ||o.scope!==args.scope||!Number.isSafeInteger(o.at)||o.at<r.task.windowEnd||o.digest!==fileDigest(o.bytes)
      ||o.qualifies!==(fileDigest(o.bytes)!==fileDigest(r.baseline[o.scope])&&acceptsFileConfiguration(o.bytes)))throw new Error('inspection evidence contradicts original decision');
  }
  /** Exact bounded local query. A durable exclusive evidence file is the query
   * result API; after an uncertain return, query it before considering execution.
   * Its absence is NOT proof that the earlier attempt had no effect. */
  async acquireInformation(id:string):Promise<void>{
    if(this.active)throw new Error('file domain busy');const r=this.find(id),info=r.information;
    if(r.closure&&!(r.task.purpose==='observation-only'&&!r.observationApplied&&info&&this.operations.get(info.operationId)))throw new Error('file task closed without execution');
    if(!info||info.decision.chosenModel==='none'||info.observation){this.flush();return;}
    // The gateway persists the entire prepared record with its operation lease
    // before reading/writing. A second unchanged checkpoint adds no guarantee.
    this.active=true;
    try{
      if(!this.operations.get(info.operationId)){
        if(this.informationAllowance()?.remaining===0)throw new Error('file information budget exhausted before query dispatch');
        if(this.now()<r.task.windowEnd||this.now()>r.task.deadlineAt)throw new Error('inspection outside verification window');
        const context=this.contexts.issue({scope:'tenant',tenantId:this.options.tenantId,principal:{kind:'host-session',id:'file-change-domain'},capabilities:[`tool:invoke:${INSPECT}`],
          budget:{tokens:0,cost:0,wallClockMs:0},audience:'file-change-domain',purpose:'inspect one bounded configuration'});
        await this.gateway.invoke({tool:INSPECT,args:this.informationArgs(r),context,generation:1,manifest:createEffectManifest(INSPECT),operation:this.informationIdentity(r.task)},()=>{
          const scope=this.informationArgs(r).scope,bytes=this.readFile(scope);
          const observation:FileInformationObservation={version:'file-inspection.v1',taskId:id,decisionId:info.decision.id,operationId:info.operationId,
            scope,at:this.now(),bytes,digest:fileDigest(bytes),qualifies:fileDigest(bytes)!==fileDigest(r.baseline[scope])&&acceptsFileConfiguration(bytes)};
          const fd=fs.openSync(this.artifactPath(info.operationId),'wx');try{fs.writeFileSync(fd,JSON.stringify(observation));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
          return {artifact:info.operationId};
        });
      }
      const raw=this.readArtifact(info.operationId);if(raw===null)throw new Error('inspection result unknown; automatic retry blocked');
      const observation=JSON.parse(raw) as FileInformationObservation;this.validateInformation(r,observation);
      this.suppressPersist=true;
      try{
        this.operations.reconcile(info.operationId,{state:'effect-confirmed',evidence:'verified durable inspection artifact',receiptId:info.decision.id});
        info.observation=observation;this.sealedRecords.delete(r.task.id);
        this.decisions.settle(info.decision.taskType,{nodeId:id,modelId:info.decision.chosenModel,success:true,quality:1,evidenceKind:'tool-completed'},info.decision.id);
      }finally{this.suppressPersist=false;}
      // Proof, raw evidence and receipt settlement commit atomically. Failed
      // persistence retains them in memory; the durable evidence file reconciles.
      this.flush();
    }finally{this.active=false;}
    if(r.closure)this.applyObservation(r);
  }
  private finalizeAction(r:FileChangeRecord){
    if(!r.information||r.priorDecision)return;
    if(r.information.decision.chosenModel!=='none'&&!r.information.observation)throw new Error('missing selected information');
    const before={learner:this.learner.snapshot(),hypotheses:this.hypotheses?.snapshot(),sourceClaims:this.sourceClaims?.snapshot(),decisions:this.decisions.snapshot()};let prepared=false;
    try{
      const input=this.actionAfterInformationInput(r,this.mixture()?randomBytes(6).readUIntBE(0,6):undefined,this.options.actionSampling?this.newActionDraw(r.task,'action'):undefined,this.finiteFeedbackEnabled(r.task)?this.newFiniteFeedbackDraw(r.task):undefined),d=this.decisions.capture(input);
      if(d.at<r.task.windowEnd||d.at>r.task.deadlineAt)throw new Error('action decision outside verification window');
      this.capture(d);this.reserveSourceClaim(r,d);r.priorDecision=r.decision;r.decision=d;prepared=true;
      this.decisions.settle(r.priorDecision.taskType,{nodeId:r.task.id,modelId:r.priorDecision.chosenModel,success:false,quality:0,evidenceKind:'not-executed'},r.priorDecision.id);
      this.flush();
    }catch(error){if(!prepared){this.learner.restore(before.learner);if(before.hypotheses)this.hypotheses!.restore(before.hypotheses);if(before.sourceClaims)this.sourceClaims!.restore(before.sourceClaims);this.decisions.restore(before.decisions);}throw error;}
  }
  /** Allows a trusted host to durably journal the final receipt before dispatch. */
  async prepareAction(id:string):Promise<FileChangeRecord>{
    if(this.active)throw new Error('file domain busy');const r=this.find(id);
    if(r.task.purpose==='observation-only')throw new Error('observation-only task cannot execute a business action');
    if(r.closure)throw new Error('file task closed without execution');
    if(this.operations.get(r.operationId)){this.flush();return structuredClone(r);}
    if(this.now()<r.task.windowEnd||this.now()>r.task.deadlineAt)throw new Error('action outside verification window');
    await this.acquireInformation(id);
    if(this.active)throw new Error('file domain busy');
    if(!this.operations.get(r.operationId))this.finalizeAction(r);
    if(this.now()>r.task.deadlineAt)throw new Error('information exhausted verification window');
    return structuredClone(r);
  }
  private async invoke(r:FileChangeRecord,explicit:boolean){
    const context=this.contexts.issue({scope:'tenant',tenantId:this.options.tenantId,principal:{kind:'host-session',id:'file-change-domain'},capabilities:[`tool:invoke:${TOOL}`],
      budget:{tokens:0,cost:0,wallClockMs:0},audience:'file-change-domain',purpose:'verify a bounded local artifact'});
    return this.gateway.invoke({tool:TOOL,args:this.args(r),context,generation:1,manifest:createEffectManifest(TOOL),...(explicit?{operation:this.identity(r.task)}:{})},()=>{
      // Only the chosen scope is read by the action. Full feedback is unavailable until settle().
      const digest=fileDigest(this.readFile(r.decision.chosenModel));
      const artifact={version:this.contract().version,taskId:r.task.id,decisionId:r.decision.id,operationId:r.operationId,scope:r.decision.chosenModel,digest};
      // Exclusive creation: never overwrite a prior effect. A partial file is an
      // unknown/invalid result to reconcile, not permission for a second write.
      const fd=fs.openSync(this.artifactPath(r.operationId),'wx');try{fs.writeFileSync(fd,JSON.stringify(artifact));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      return {artifact:r.operationId};
    });
  }
  async execute(id:string,entry:'ordinary'|'prospective'='ordinary'):Promise<void>{
    if(this.active)throw new Error('file domain busy');const r=this.find(id),known=this.operations.get(r.operationId);
    if(r.task.purpose==='observation-only')throw new Error('observation-only task cannot execute a business action');
    if(r.closure)throw new Error('file task closed without execution');
    if(known){this.flush();return;} // Unknown is blocked too; settle/query first, never blind retry.
    if(this.now()<r.task.windowEnd||this.now()>r.task.deadlineAt)throw new Error('action outside verification window');
    // A host may already have durably prepared and journaled this exact receipt.
    // Dispatch persists it again with the new operation lease before any effect.
    if(!r.priorDecision)await this.prepareAction(id);
    if(this.active)throw new Error('file domain busy');
    if(this.operations.get(r.operationId)){this.flush();return;}
    this.active=true;const start=performance.now();
    this.goals.markDispatched(r.goalId,r.subtaskId,r.decision.id);
    try{
      if(entry==='ordinary')await this.invoke(r,true);
      else{
        const cue={id:`cue-${id}`,source:'file-change-domain',type:id,tenantId:this.options.tenantId,payload:{},receivedAt:this.now()};
        this.prospective.form({objective:`verify ${id}`,tenantId:this.options.tenantId,occurrence:'ONCE',action:{kind:TOOL,parameters:this.args(r),operation:{instanceId:id,occurrence:this.identity(r.task).occurrence}},
          observation:{...cue,id:`formed-${id}`},condition:{kind:'observation',source:cue.source,type:id}});
        await this.prospective.enact(cue);
      }
      r.execution={at:this.now(),elapsedMs:performance.now()-start};
    }catch(error){r.execution={at:this.now(),elapsedMs:performance.now()-start,error:error instanceof Error?error.message:'tool error'};}
    finally{this.active=false;}
    const op=this.operations.get(r.operationId),success=!!op&&['tool-completed','effect-confirmed','goal-verified'].includes(op.state);
    this.decisions.settle(r.decision.taskType,{nodeId:id,modelId:r.decision.chosenModel,success,quality:success?1:0,evidenceKind:success?'tool-completed':'outcome-unknown',
      costs:{tokens:0,money:null,actionMs:r.execution!.elapsedMs,reasoningMs:null,waitingMs:r.task.windowEnd-r.task.windowStart}},r.decision.id);
    this.flush();
  }
  settle(id:string,options:{apply?:boolean}={}):FileChangeRecord{
    if(this.active)throw new Error('file domain busy');const r=this.find(id);
    if(!r.observation){
      if(this.now()<r.task.windowEnd)throw new Error('verification before window closes');
      const file=this.artifactPath(r.operationId),files=this.readInventory();
      let artifact:string|null=null;
      if(fs.existsSync(file)){const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>65536)throw new Error('invalid artifact file');artifact=fs.readFileSync(file,'utf8');}
      // Reading/validating bytes can itself cross the deadline. Completion time
      // determines acceptance; starting verification before it is insufficient.
      const observation={at:this.now(),files,artifact},op=this.operations.get(r.operationId);
      const candidate={...r,observation},verdict=verifyFileChange(candidate,op?.attempts.length??0,()=>this.now());
      r.observation=observation;r.verdict=verdict;
      this.updateSourceClaim(r);
      // Commit the raw independent evidence BEFORE consuming it into learning.
      this.flush();
    }
    if(options.apply!==false&&r.verdict!.goalAchieved!==null)this.apply(r);
    else this.flush();
    return structuredClone(r);
  }
  /** Explicit paid result query; never reissues the business operation. Cursor
   * retries return the retained observation. A failed/interrupted read requires
   * a new caller-supplied cursor and incurs another query fee. */
  reconcileResult(id:string,eventId:string,options:{apply?:boolean}={}):FileChangeRecord{
    if(this.active)throw new Error('file domain busy');const r=this.find(id);
    if(typeof eventId!=='string'||!/^[a-zA-Z0-9._-]{1,96}$/.test(eventId))throw new Error('invalid result query cursor');
    const prior=r.resultQueries?.find(q=>q.id===eventId);
    if(prior){
      if(prior.status!=='observed')throw new Error('result query unfinished or failed; explicit new query required');
      if(options.apply!==false&&r.verdict?.goalAchieved!=null)this.apply(r);else this.flush();return structuredClone(r);
    }
    const op=this.operations.get(r.operationId);
    if(!op||op.state==='in-flight'||r.applied||r.closure||!r.observation||r.verdict?.status!=='result-missing')throw new Error('result query requires unresolved attempted work');
    if((r.resultQueries?.length??0)>=(this.options.resultQueryLimit??0))throw new Error('result query budget exhausted or not reserved');
    const startedAt=this.now();if(startedAt<r.observation.at||startedAt<(r.resultQueries?.at(-1)?.startedAt??0))throw new Error('query clock moved backwards');
    r.originalResult??={observation:structuredClone(r.observation),verdict:structuredClone(r.verdict)};
    const query:NonNullable<FileChangeRecord['resultQueries']>[number]={id:eventId,startedAt,status:'pending'};
    (r.resultQueries??=[]).push(query);r.verdict=verifyFileChange(r,op.attempts.length);
    // Reserve/query cost and cursor are durable before reading external state.
    // A failed persistence call prevents the read; recovery leaves it pending.
    this.flush();this.active=true;
    try{
      let observation:NonNullable<FileChangeRecord['observation']>;
      try{
        const files=this.readInventory(),artifact=this.readArtifact(r.operationId);observation={at:this.now(),files,artifact};
        const verdict=verifyFileChange({...r,observation},op.attempts.length,()=>this.now());
        if(observation.at<startedAt)throw new Error('query completion clock moved backwards');
        query.status='observed';query.observation=observation;r.observation=observation;r.verdict=verdict;
      }catch(error){query.status='failed';query.error=(error instanceof Error?error.message:'result query failed').slice(0,1024);this.flush();throw error;}
      // A valid bound local artifact proves an effect even if goal verification
      // is late or the source has since changed. Cancellation cannot erase it.
      let artifact:Record<string,unknown>|undefined;try{artifact=JSON.parse(observation.artifact??'null');}catch{/* invalid artifact remains a goal failure */}
      if(artifact?.version===this.contract().version&&artifact.taskId===id&&artifact.decisionId===r.decision.id&&artifact.operationId===r.operationId
        &&artifact.scope===r.decision.chosenModel&&typeof artifact.digest==='string'&&/^[a-f0-9]{64}$/.test(artifact.digest)){
        this.suppressPersist=true;
        try{this.operations.reconcile(r.operationId,{state:'effect-confirmed',evidence:'result query found the receipt-bound durable local manifest',receiptId:r.decision.id});}
        finally{this.suppressPersist=false;}
      }
      this.updateSourceClaim(r);this.flush();
    }finally{this.active=false;}
    if(options.apply!==false&&r.verdict!.goalAchieved!==null)this.apply(r);
    return structuredClone(r);
  }
  private applyObservation(r:FileChangeRecord){
    if(r.task.purpose!=='observation-only')return;
    if(r.observationApplied){this.flush();return;}
    if(r.information?.decision.chosenModel!=='none'&&this.operations.get(r.information!.operationId)&&!r.information?.observation)return;
    const before=this.learner.snapshot();
    try{this.learner.learnObservation(r);r.observationApplied=true;this.sealedRecords.delete(r.task.id);}
    catch(error){this.learner.restore(before);delete r.observationApplied;this.sealedRecords.delete(r.task.id);try{this.flush();}catch(persistence){throw new AggregateError([error,persistence],'observation learning rolled back; query facts retained');}throw error;}
    this.flush();
  }
  private apply(r:FileChangeRecord){
    if(r.applied){this.flush();return;}
    if(!r.verdict||r.verdict.goalAchieved===null)throw new Error('cannot learn unverified goal value');
    const before={learner:this.learner.snapshot(),hypotheses:this.hypotheses?.snapshot(),finite:this.finiteEvidence?.snapshot(),goals:structuredClone(this.goals.serialize())};
    this.suppressPersist=true;
    try{
      this.learnEvidence(r,false);
      const status=this.goals.recordSubtaskOutcome(r.goalId,r.subtaskId,r.verdict.goalAchieved,r.verdict.reason,{verifiedChangedFile:r.verdict.goalAchieved?1:0});
      if(status!==(r.verdict.goalAchieved?'completed':'abandoned'))throw new Error('goal application did not reach the verified terminal state');
      if(r.verdict.goalAchieved)this.operations.reconcile(r.operationId,{state:'goal-verified',evidence:'host verified changed source bytes and bound manifest before deadline',receiptId:r.decision.id});
      r.applied=true;
    }catch(error){
      // Application is atomic across the model and goal bookkeeping. A raw
      // result or confirmed operation is a fact, never a rollback candidate.
      this.learner.restore(before.learner);if(before.hypotheses)this.hypotheses!.restore(before.hypotheses);if(before.finite)this.finiteEvidence!.rollback(before.finite);this.goals.deserialize(before.goals);
      r.applied=false;this.suppressPersist=false;
      try{this.flush();}catch(persistence){throw new AggregateError([error,persistence],'application rolled back; known facts retained but checkpoint failed');}
      throw error;
    }finally{this.suppressPersist=false;}
    // Evidence/applied cursor/world/calibrator/cost profiles/event anchors commit
    // together. On write failure retain facts; replay starts from prior evidence.
    this.flush();
  }
  /** Terminal disposition is explicit, separate from learning. Only absence of
   * any business attempt plus a missing business artifact permits this closure.
   * Query facts/unknowns stay in their own operation record and are never retried. */
  closeUnexecuted(id:string,reason:string):FileChangeRecord{
    if(this.active)throw new Error('file domain busy');const r=this.find(id);
    if(typeof reason!=='string'||!reason.trim()||reason.length>1024||/[\r\n\x00-\x1f\x7f]/.test(reason))throw new Error('invalid closure reason');
    if(r.closure){if(r.closure.reason!==reason)throw new Error('file closure identity conflict');this.flush();this.applyObservation(r);return structuredClone(r);}
    if(this.operations.get(r.operationId)||r.execution||r.applied||this.readArtifact(r.operationId)!==null)throw new Error('cannot close attempted or effected work as unexecuted');
    if(!r.observation)this.settle(id,{apply:false});
    if(r.verdict?.status!=='not-executed'||r.observation!.artifact!==null)throw new Error('non-execution requires independent verification');
    const closure={kind:'not-executed' as const,at:this.now(),reason};const verdict=verifyFileChange({...r,closure},0);
    if(!this.goals.abandonUnexecutedGoal(r.goalId,reason))throw new Error('goal has dispatch evidence; cannot close as unexecuted');
    r.closure=closure;r.verdict=verdict;
    this.updateSourceClaim(r);
    this.decisions.settle(r.decision.taskType,{nodeId:id,modelId:r.decision.chosenModel,success:false,quality:0,evidenceKind:'not-executed'},r.decision.id);
    this.flush();this.applyObservation(r);return structuredClone(r);
  }
  resumeLearning(){for(const r of this.entries){if(r.closure&&r.task.purpose==='observation-only')this.applyObservation(r);else if(r.verdict?.goalAchieved!==null&&r.verdict)this.apply(r);}}
  records(){return structuredClone(this.entries);}
  hypothesisDiagnostics(){return this.hypotheses?.diagnostics();}
  sourceClaimDiagnostics(){return this.sourceClaims?.diagnostics();}
  skillBinding(){
    const s=this.options.skill;return s?{id:s.id,digest:s.digest,sourceTenant:s.source.config.tenantId,sourceCutoff:s.source.records.at(-1)!.observation!.at,resourceBudget:{...s.executionBudget}}:undefined;
  }
  private validateSkillTask(task:FileChangeTask,at:number){
    const s=this.options.skill;if(!s)return;
    if(at<s.createdAt||at>=s.validUntil||task.windowStart>=s.validUntil||s.source.records.some(r=>r.task.id===task.id))throw new Error('skill expired, future evidence or reused source task identity');
    if(this.options.informationLookahead&&task.remainingTasks!>1&&task.windowStart+3000>=s.validUntil)throw new Error('projected continuation exceeds skill validity');
  }
  /** Research branch from completed common training only. This copies known
   * historical facts; it never reissues their operations. The host preserves the
   * parent checkpoint and gives future evaluation tasks distinct instance IDs.
   * Loading each branch replays every unchanged training receipt and observation. */
  trainingBranch(policy:{mode:FileLearningMode;information:FileInformationPolicy;informationLearning?:FileInformationLearning;feedbackAblation?:FileFeedbackAblation;evidenceReview?:'half-on-nonpositive.v1';evidenceResponse?:'fixed-query-label.v1';evidenceIntervention?:FileEvidenceIntervention}):FileChangeSnapshot{
    if(this.finiteEvidence)throw Error('finite policy training transfer is not yet supported');
    if(this.active||this.options.skill||this.policyRevisions.length||this.options.trainingInformation===undefined||!this.entries.length||this.entries.at(-1)!.task.evidencePlan||this.entries.some(r=>r.task.phase!=='train'||!(r.applied||r.task.purpose==='observation-only'&&r.observationApplied&&r.closure&&r.verdict?.goalAchieved===null))
      ||this.operations.list().some(o=>!['tool-completed','effect-confirmed','goal-verified'].includes(o.state)))throw new Error('training branch requires closed verified training');
    if(!['full','frozen','reset','shuffled','static','value-frozen','world-frozen'].includes(policy.mode)||!['none','value','always','randomized'].includes(policy.information))throw new Error('invalid evaluation branch');
    if((policy.informationLearning!==undefined||policy.feedbackAblation!==undefined)&&(!this.options.evidenceTraining||policy.informationLearning!==undefined&&(policy.informationLearning!=='action-only-feedback.v1'||policy.mode!=='full')||policy.feedbackAblation!==undefined&&(policy.feedbackAblation!=='observed-scope-permutation.v1'||policy.mode!=='shuffled')))throw Error('invalid evidence training branch control');
    if(policy.evidenceReview!==undefined&&(policy.evidenceReview!=='half-on-nonpositive.v1'||!this.options.evidenceTraining)||policy.evidenceResponse!==undefined&&(policy.evidenceResponse!=='fixed-query-label.v1'||!this.options.evidenceTraining||policy.mode!=='frozen'||policy.information!=='always'||policy.evidenceReview))throw Error('invalid review branch control');
    if(policy.evidenceIntervention!==undefined){validateFileEvidenceIntervention(policy.evidenceIntervention);if(!this.options.evidenceTraining||this.options.scopes.length!==2||policy.information!=='value'||policy.evidenceReview!==undefined||policy.evidenceResponse!==undefined||policy.informationLearning!==undefined)throw Error('incompatible factorial branch');}
    if(this.options.evidenceMarginal&&(policy.evidenceResponse!==undefined||policy.informationLearning!==undefined))throw Error('incompatible query-stage evaluation branch');
    this.flush();const s=this.snapshot();if(policy.evidenceIntervention)s.config.evidenceIntervention={...validateFileEvidenceIntervention(policy.evidenceIntervention)};s.config.mode=policy.mode;s.config.information=policy.information;if(policy.informationLearning)s.config.informationLearning=policy.informationLearning;if(policy.feedbackAblation)s.config.feedbackAblation=policy.feedbackAblation;if(policy.evidenceReview)s.config.evidenceReview=policy.evidenceReview;if(policy.evidenceResponse)s.config.evidenceResponse=policy.evidenceResponse;return s;
  }
  private checkpoint():FileChangeSnapshot{return {version:'file-change-domain.v1',config:this.config(),initial:this.initial,records:this.entries,...(this.finiteEvidence?{finiteEvidence:this.finiteEvidence.snapshot()}:{}),
    learner:this.learner.snapshot(),decisions:this.decisions.snapshot(),operations:this.operations.snapshot(),goals:this.goals.serialize(),prospective:this.prospective.serialize(),...(this.policyRevisions.length?{policyRevisions:this.policyRevisions}:{}),...(this.options.skill?{skill:this.options.skill}:{}),...(this.hypotheses?{hypotheses:this.hypotheses.snapshot()}:{}),...(this.sourceClaims?{sourceClaims:this.sourceClaims.snapshot()}:{})};}
  snapshot():FileChangeSnapshot{return structuredClone(this.checkpoint());}
  /** One isolated paired transition from a closed checkpoint. This is a model
   * diagnostic, never execution evidence, a persistence image, or policy value. */
  evidenceReplayProjector(){
    if(this.finiteEvidence)throw Error('finite policy requires its own complete model transition');
    const last=this.entries.at(-1);
    if(this.active||this.policyCommitPending||this.policyRevisions.length||this.entries.length>126||last&&(!last.applied||last.task.evidencePlan))throw Error('paired projection requires a closed, unrevised checkpoint');
    return createFileEvidenceReplayProjector({config:this.config(),checkpoint:this.learner.snapshot(),baseline:last?.observation?.files??this.initial,
      completedAt:last?.observation?.at??0,taskIds:this.entries.map(r=>r.task.id),ordinal:this.entries.filter(r=>r.task.phase==='eval'&&r.task.evidencePlan).length,
      policyVersion:this.defaultPolicyVersion()});
  }
  /** Explicit model-conditional research port. Actual execution and admission
   * continue using their registered policy; this frozen study cannot mutate it. */
  evidenceModelStudy(definition:FileFiniteWorld){
    if(this.active||this.policyCommitPending)throw Error('finite evidence study requires a stable domain');
    return createFileFiniteEvidenceStudy({config:this.config(),records:this.entries,operations:this.operations.snapshot()},definition);
  }
  private flush(){
    if(this.suppressPersist)return;
    for(const r of this.entries)if(r.information)r.information.attempts=this.operations.get(r.information.operationId)?.attempts.length??0;
    // Applied records are immutable historical evidence. Reuse their exact JSON;
    // serialize the current uncommitted record on every attempt. Operation facts
    // and cancellations are always fresh, independently of historical records.
    const records=this.entries.map(r=>{
      if(r.applied||r.closure){let text=this.sealedRecords.get(r.task.id);if(text===undefined){text=JSON.stringify(r);this.sealedRecords.set(r.task.id,text);}return text;}
      return JSON.stringify(r);
    }).join(',');
    const head={version:'file-change-domain.v1',config:this.config(),initial:this.initial,...(this.finiteEvidence?{finiteEvidence:this.finiteEvidence.snapshot()}:{}),decisions:this.decisions.snapshot(),operations:this.operations.snapshot(),goals:this.goals.serialize(),prospective:this.prospective.serialize(),...(this.policyRevisions.length?{policyRevisions:this.policyRevisions}:{}),...(this.options.skill?{skill:this.options.skill}:{}),...(this.sourceClaims?{sourceClaims:this.sourceClaims.snapshot()}:{})};
    const data=JSON.stringify(head).slice(0,-1)+',"records":['+records+'],"learner":'+this.learner.serialize()+(this.hypotheses?',"hypotheses":'+this.hypotheses.serialize():'')+'}';
    if(Buffer.byteLength(data)>24*1024*1024)throw new Error('domain checkpoint exceeds capacity');
    if(this.options.persist){this.options.persist(JSON.parse(data) as FileChangeSnapshot);return;}
    const file=path.join(this.root,'state.json'),temp=`${file}.${randomUUID()}.tmp`;
    const fd=fs.openSync(temp,'wx');try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    try{
      // Windows indexers can briefly hold the destination. Retry ONLY the same
      // atomic checkpoint replacement, never the already performed tool effect.
      for(let attempt=0;;attempt++){
        try{fs.renameSync(temp,file);break;}catch(error){
          const code=(error as NodeJS.ErrnoException).code;
          if(attempt>=5||!['EPERM','EBUSY','EACCES'].includes(code??''))throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10*2**attempt);
        }
      }
    }catch(error){fs.unlinkSync(temp);throw error;}
  }
  private restore(s:FileChangeSnapshot){
    if(s.version!=='file-change-domain.v1'||!equal(s.config,this.config())||!equal(s.skill,this.options.skill)||!!s.hypotheses!==!!this.hypotheses||!!s.sourceClaims!==!!this.sourceClaims||!Array.isArray(s.records)||s.records.length>128)throw new Error('incompatible file domain checkpoint');
    if(Object.keys(s.initial).length!==this.options.scopes.length)this.badRecovery();
    for(const scope of this.options.scopes)fileDigest(s.initial[scope]);
    if(s.policyRevisions!==undefined){
      if(this.finiteEvidence)throw Error('finite policy checkpoint cannot contain legacy revisions');
      if(this.options.information===undefined||!Array.isArray(s.policyRevisions)||!s.policyRevisions.length||s.policyRevisions.length>256)this.badRecovery();
      let previousId=this.defaultPolicyVersion(),previousAt=0,previousIndex=0;const definitions=new Map([[previousId,this.definitionHash(this.options.information!)]]);
      for(const r of s.policyRevisions){
        if(!r||Object.keys(r).sort().join(',')!=='activatedAt,definitionHash,firstRecord,id,information,previousId'||typeof r.id!=='string'||!/^[a-zA-Z0-9._/-]{1,200}$/.test(r.id)
          ||!['none','value','always','randomized'].includes(r.information)||this.options.informationTiming&&r.information==='randomized'||r.previousId!==previousId||r.id===previousId||r.definitionHash!==this.definitionHash(r.information)
          ||definitions.has(r.id)&&definitions.get(r.id)!==r.definitionHash||!Number.isSafeInteger(r.firstRecord)||r.firstRecord<previousIndex||r.firstRecord>s.records.length
          ||!Number.isSafeInteger(r.activatedAt)||r.activatedAt<previousAt)this.badRecovery();
        const prior=s.records[r.firstRecord-1],next=s.records[r.firstRecord];
        if(prior&&(!prior.applied&&!prior.closure||!prior.observation||r.activatedAt<Math.max(prior.observation.at,prior.closure?.at??0))
          ||next&&r.activatedAt>(next.priorDecision??next.decision).at)this.badRecovery();
        definitions.set(r.id,r.definitionHash);previousId=r.id;previousAt=r.activatedAt;previousIndex=r.firstRecord;
      }
      this.policyRevisions=structuredClone(s.policyRevisions);
    }
    this.decisions.restore(s.decisions);this.operations.restore(s.operations);this.goals.deserialize(s.goals);this.prospective.deserialize(s.prospective);
    if(!equal(this.operations.snapshot(),(()=>{const op=new OperationLedger();op.restore(s.operations);return op.snapshot();})()))this.badRecovery();
    const ids=new Set<string>(),decisions=new Set<string>();let baseline=s.initial,previous:FileChangeRecord|undefined;
    this.recoveryInformationSpent=0;this.recoveryRecords=[];
    for(const [index,r]of s.records.entries()){
      this.recoveryRecordIndex=index;
      if(previous?.task.purpose==='observation-only'&&!previous.observationApplied)this.badRecovery();
      this.validateTask(r.task);
      this.validateContinuation(r.task,previous?.task);
      if(ids.has(r.task.id)||decisions.has(r.decision.id)||!equal(baseline,r.baseline)||r.operationId!==operationId(this.identity(r.task))
        ||previous&&(!previous.applied&&!previous.closure||r.task.windowStart<previous.task.windowEnd||(r.priorDecision??r.decision).at<previous.observation!.at||(r.priorDecision??r.decision).at<(previous.closure?.at??0)))this.badRecovery();
      ids.add(r.task.id);decisions.add(r.decision.id);
      const d=r.priorDecision??r.decision,choice=this.choose(r.task,this.mixture()?this.savedDraw((d.context.hypotheses as unknown as FileHypothesisPredictions).randomization):undefined,this.options.actionSampling?readFileActionDraw(d.context.actionRandomization,this.actionEntropyIdentity(),'prior'):undefined);
      this.validateSkillTask(r.task,d.at);
      if(!this.decisionTimeAllowed(d.at,r.task)||d.nodeId!==r.task.id||d.taskType!=='verified-file-change'||d.policyVersion!==this.policyVersion(r.task)
        ||d.chosenModel!==choice.chosen||!equal(d.candidates,this.options.scopes)||!equal(d.predictions,choice.predictions)||!equal(d.behaviorProbabilities,choice.probabilities)
        ||!equal(d.context,this.decisionContext(r.task,r.baseline,choice)))this.badRecovery();
      this.capture(d);
      if(this.options.information!==undefined){
        const info=r.information;if(!info||info.policy!==this.informationFor(r.task)||info.operationId!==operationId(this.informationIdentity(r.task)))this.badRecovery();
        const {id:infoId,at:infoAt,...input}=info.decision;
        if(!infoId||infoAt<d.at||!this.decisionTimeAllowed(infoAt,r.task)||!equal(input,this.informationInput(r)))this.badRecovery();
        const query=this.operations.get(info.operationId);
        if(info.attempts!==(query?.attempts.length??0)||info.attempts>1||query&&query.binding!==operationBinding(INSPECT,this.informationArgs(r))
          ||info.decision.chosenModel==='none'&&(query||info.observation))this.badRecovery();
        this.recoveryInformationSpent+=info.attempts;this.informationAllowance();
        if(info.observation){this.validateInformation(r,info.observation);if(!query)this.badRecovery();}
        if(r.priorDecision){
          const {id:actionId,at,...actual}=r.decision;
          if(!actionId||actionId===d.id||at<r.task.windowEnd||at>r.task.deadlineAt||info.observation&&at<info.observation.at
            ||info.decision.chosenModel!=='none'&&!info.observation||!equal(actual,this.actionAfterInformationInput(r)))this.badRecovery();
          this.capture(r.decision);
          this.reserveSourceClaim(r,r.decision);
        }else if(this.operations.get(r.operationId))this.badRecovery();
      }else if(r.information||r.priorDecision)this.badRecovery();
      const op=this.operations.get(r.operationId),goal=this.goals.serialize().find(g=>g.id===r.goalId);
      if(op&&op.binding!==operationBinding(TOOL,this.args(r))||!goal||goal.subtasks[0]?.id!==r.subtaskId)this.badRecovery();
      if(r.resultQueries!==undefined){
        if(!Array.isArray(r.resultQueries)||r.resultQueries.length===0||r.resultQueries.length>(this.options.resultQueryLimit??0)||!r.originalResult||!op||r.closure)this.badRecovery();
        const original=r.originalResult;
        if(original.verdict.status!=='result-missing'||!equal(verifyFileChange({...r,observation:original.observation,resultQueries:undefined},op!.attempts.length),original.verdict))this.badRecovery();
        const cursors=new Set<string>();let last=original.observation,previousQueryAt=last.at;
        for(const [index,q] of r.resultQueries.entries()){
          if(!q||typeof q.id!=='string'||!/^[a-zA-Z0-9._-]{1,96}$/.test(q.id)||cursors.has(q.id)||!Number.isSafeInteger(q.startedAt)||q.startedAt<last.at||q.startedAt<previousQueryAt
            ||!['pending','observed','failed'].includes(q.status))this.badRecovery();cursors.add(q.id);
          previousQueryAt=q.startedAt;
          if(q.status==='observed'){
            if(!q.observation||q.error!==undefined||q.observation.at<q.startedAt)this.badRecovery();
            const v=verifyFileChange({...r,observation:q.observation,resultQueries:r.resultQueries.slice(0,index+1)},op!.attempts.length);
            if(index<r.resultQueries.length-1&&v.status!=='result-missing')this.badRecovery();last=q.observation;
          }else if(q.observation!==undefined||q.status==='failed'&&(typeof q.error!=='string'||q.error.length>1024)||q.status==='pending'&&q.error!==undefined)this.badRecovery();
        }
        if(!equal(r.observation,last))this.badRecovery();
      }else if(r.originalResult)this.badRecovery();
      if(r.observation){if(!equal(verifyFileChange(r,op?.attempts.length??0),r.verdict))this.badRecovery();baseline=r.observation.files;}
      else if(r.verdict||r.applied)this.badRecovery();
      if(r.closure){
        if(!r.observation||r.applied||op||r.execution||goal!.status!=='abandoned'||goal!.nonExecution?.reason!==r.closure.reason||r.verdict?.status!=='not-executed')this.badRecovery();
      }else if(goal!.nonExecution)this.badRecovery();
      if(r.observationApplied!==undefined){if(r.observationApplied!==true||r.task.purpose!=='observation-only'||!r.closure||r.information?.decision.chosenModel!=='none'&&this.operations.get(r.information!.operationId)&&!r.information?.observation)this.badRecovery();this.learner.learnObservation(r);}
      if(r.task.purpose==='observation-only'&&(op||r.execution||r.priorDecision||r.applied))this.badRecovery();
      this.updateSourceClaim(r);
      if(r.applied){
        if(r.verdict?.goalAchieved==null||goal!.status!==(r.verdict.goalAchieved?'completed':'abandoned')
          ||r.verdict.goalAchieved&&op?.state!=='goal-verified')this.badRecovery();
        this.learnEvidence(r);
      }
      previous=r;this.recoveryRecords.push(r);
    }
    // Recompute state semantics from immutable receipts and raw evidence. Matching
    // a self-supplied hash alone cannot validate posteriors, costs or calibration.
    if(!equal(this.finiteEvidence?.snapshot(),s.finiteEvidence))this.badRecovery();
    if(!equal(this.learner.snapshot(),s.learner))this.badRecovery();
    if(!equal(this.hypotheses?.snapshot(),s.hypotheses))this.badRecovery();
    if(!equal(this.sourceClaims?.snapshot(),s.sourceClaims))this.badRecovery();
    if(this.options.informationBudget!==undefined){const owned=new Set(s.records.flatMap(r=>[r.operationId,...(r.information?[r.information.operationId]:[])]));if(this.operations.list().some(o=>!owned.has(o.id)))this.badRecovery();}
    this.entries=structuredClone(s.records);this.recoveryRecordIndex=undefined;this.recoveryInformationSpent=undefined;this.recoveryRecords=undefined;
  }
  private badRecovery():never{throw new Error('file domain recovery contradicts original evidence');}
}
