import { chooseOptionalInformation, fileDispatchReceipt, observedFileChoice, FILE_SKIP_REASON, type FileDispatchPolicy } from './file-dispatch-policy.js';
import { choosePairedRead, isPairedRead, pairPosition } from './file-paired-read.js';
import { chooseFutureLabel, locksCurrentAction, isStoppingRule, isReferenceRule, usesPricedInspection, usesSingleReadPlan, choosePreviousQuietRead, chooseReservedInspection, chooseVerifiedAcquisition, type FileAcquisitionRule } from './file-acquisition-return.js';
import { chooseMultiWindowEvidence, chooseNeglectedEvidence, chooseStoppingInspection, chooseReferenceInspection, isResponsiveRead } from './file-multi-window.js';
import type {FileEvidenceMarginal,FileQueryStage} from './file-query-stage.js';
import {validateFileEvidenceIntervention,factorialEvidenceDecision,type FileEvidenceIntervention} from './file-evidence-intervention.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { GoalEngine } from '../goal-engine.js';
import { CounterfactualDecisionLedger, type CounterfactualDecisionInput, type DecisionOutcomeRecord } from './counterfactual-decision-ledger.js';
import { OperationLedger, operationBinding, operationId } from './operation-ledger.js';
import { InvocationGateway, ManifestPolicyEngine, LocalBudgetReservationPort, InMemoryIdempotencyStore, createEffectManifest } from './invocation-gateway.js';
import { ExecutionContextManager } from './execution-context.js';
import { InMemoryRedactedAuditSink } from './audit-store.js';
import { ProspectiveMemoryRuntime } from './prospective-memory-runtime.js';
import { FileChangeLearner, type FileChangeForecast, type FileFeedbackAblation, type FileInformationLearning, type FileObservationLearning } from './file-change-learner.js';
import { FILE_CHANGE_CONTRACT, FILE_INFORMATION_COST, fileChangeContract, fileDigest, acceptsFileConfiguration, verifyFileChange, type FileInformationObservation, type FileChangeObjective, type FileChangeRecord, type FileChangeTask, type FileInventory, type FileLearningMode } from './file-change-contract.js';
import type {FilePairModel,LaggedPairForecast,PreviousFileWindow} from '../scope-history-pair.js';
import type {ScopePairForecast} from '../scope-window.js';
import { chooseFileInformation, conditionFileInspection, type FileInformationPolicy } from './file-information-policy.js';
import { ADAPTIVE_SIGNAL, copyWindowTransfer, isAdaptiveWindow, forecastAdaptiveWindow, planAdaptiveRead,
  respondToAdaptiveRead, type AdaptiveWindow, type WindowTransfer } from './file-adaptive-window-budget.js';
import { AGE_GUARD, DIRECTED_QUERY, DOWNSTREAM_QUERY, type SignalAllocation, RENEWING_CHANNEL, type SignalPersistence,
  SIGNAL_GUARD, type SignalGuard, SIGNAL_TRIAL, FORECAST_RELEASE_TRIAL, isReleaseTrial, needsTrialDraw, type SignalTrial, type ReleaseTrial,
  forecastSignalWindow, planSignalRead, signalResponse, type SignalWindow, type SignalLearning } from './file-adaptive-signal.js';
import {HORIZON,COVERAGE,renewalVersions,forecastsNextGroup,renews,renewalState,planHorizon,type RenewalVersion,trainingPreference as priceTraining,type FileHorizonTraining,precommits,horizonFromSkill,horizonState,validityForecast,horizonChoice,type HorizonState} from './file-evidence-horizon.js';
import {isInvestment} from './file-evidence-investment.js';
import {chooseLockedSuccessor,conditionedPeer} from './file-locked-successor.js';
import {streams,streamFromSkill,reliabilityModel,jointAction,crossRole,marginalRole,jointFilter,contingentRead,partitionRead} from './file-evidence-horizon.js';
import {synergyRead} from './file-evidence-synergy.js';
import {createPartitionProfiler} from './file-evidence-partition.js';
import {createJointProfiler} from './file-evidence-joint-filter.js';
import {chooseFileLookahead} from './file-lookahead-policy.js';
import {validateFileChangeSkill,type FileChangeSkill} from './file-change-skill.js';
import {FileHypothesisShadow,type FileHypothesisPredictions,type FileHypothesisSnapshot} from './file-hypothesis-shadow.js';
import {chooseHypothesisAction,chooseHypothesisInformation} from './file-hypothesis-policy.js';
import {ForecastClaimMonitor,type ForecastClaimSnapshot} from './forecast-claim-monitor.js';
import type {FileTaskMemoryConfig} from './file-task-memory.js';
import {fileActionDistribution,readFileActionDraw,sampleFileAction,type FileActionSampling,type FileActionRandomization,type FileActionEntropyIdentity} from './file-action-sampling.js';
import {fileEvidenceValue,type FileEvidencePersistenceConfig} from './file-evidence-persistence.js';
import {fileEvidenceContinuation,fileAcquiredEvidencePair} from './file-evidence-transition.js';
import {createFileEvidenceReplayProjector} from './file-evidence-projection.js';
import {createFileFiniteEvidenceStudy} from './file-finite-evidence-study.js';
import {finiteDigest,validateFileFiniteBinding,type FileFiniteRunBinding} from './file-finite-binding.js';
import type {FileFiniteWorld} from './file-finite-evidence.js';
import {FileFinitePolicy,type FileFinitePolicyConfig} from './file-finite-policy.js';
import {readFileFiniteFeedbackDraw,type FileFiniteFeedbackDraw} from './file-finite-feedback.js';
import {makeFileHumanConfirmation,restoreFileHumanConfirmations,FILE_HUMAN_CONFIRMATION_LIMIT,type FileHumanConfirmationInput,type FileHumanConfirmation,type FileHumanConfirmationState} from './file-human-confirmation.js';
import {FileInspectionCache,type FileInspectionCacheConfig,type FileInspectionCacheSnapshot} from './file-inspection-cache.js';
import {isMarginRule,marginVersion,respondsToMargin} from './file-margin-goal.js';
import {isTemporalRule, temporalForecast, planTemporal, type TemporalGoal} from './file-temporal-goal.js';
import {isJointRule, jointForecast, planJoint, conditionJointGoal, type JointGoal} from './file-joint-goal.js';
import {auditVersionSuffix,chooseAudit,isAuditRule,isAuditLogger,supportedAudit} from './file-audit-timing.js';
import {isViabilityRule} from './file-reference-viability.js';
import {isSuffixRule,suffixDecision} from './file-reference-suffix.js';
import { reviewRead, reviewsRead, type ReadReview } from './file-read-review.js';
import { fileTrajectoryDigest, syncFileTrajectorySnapshot, type FileTrajectoryJournal, type FileTrajectoryJournalRecord } from './file-trajectory-journal.js';
import { fileTrajectoryEventId, fileTrajectoryEvidence } from './file-trajectory-bridge.js';
import type { FileTrajectoryPolicyLearningBridge, FileTrajectoryLearningBridgeResult } from './file-trajectory-policy-learning-bridge.js';
import { requireTrajectorySync, type FileTrajectoryGoalVerification } from './file-trajectory-policy-consumer.js';
type FileDecisionChoice=ReturnType<FileChangeLearner['choose']>&{adaptiveWindow?:AdaptiveWindow|SignalWindow;horizonTraining?:ReturnType<typeof priceTraining>;horizon?:HorizonState;suffix?:ReturnType<typeof suffixDecision>;readReview?:ReadReview;jointGoal?:JointGoal;temporalGoal?:TemporalGoal;finiteEvidence?:ReturnType<FileFinitePolicy['query']>;finiteSource?:ReturnType<FileFinitePolicy['choice']>['finiteSource'];baseForecast?:ReturnType<FileChangeLearner['choose']>;queryStageForecast?:ReturnType<FileQueryStage['forecast']>;hypotheses?:FileHypothesisPredictions;actionRandomization?:FileActionRandomization;evidenceContinuation?:{sourceTaskId:string;sourceDecisionId:string;context:string;response?:'fixed-query-label.v1';experiment?:true;queryScope:string|null;queryLabel:boolean|null;conditionalPredictions:Record<string,number>}};

export interface FileInformationEntropy {method:'host-uniform-48.v1';sourceId:string;/** Trusted host: independent uniform 48-bit value, stable per task; never conditioned on labels. */draw:(taskId:string)=>number}
export interface FileActionEntropy extends FileActionEntropyIdentity {/** Trusted host: fresh independent uniform cell per task/stage, independent of labels and acquisition draws; stable on retry. */draw:(taskId:string,stage:'prior'|'action')=>number}

export interface FileChangeDomainOptions {
  /** Learn and price optional native monitoring, including missed changes. */
  dispatchPolicy?:FileDispatchPolicy;
  /** Plan at most one early byte read using prior verified two-file windows. */
  acquisitionRule?:FileAcquisitionRule;
  /** Matched controls for the v2 learner. Absence means active learning. */
  signalLearning?:SignalLearning;
  /** Optional research assignment on non-overlapping pairs of evaluation tasks. */
  signalTrial?:SignalTrial;
  /** Local replay only. No evaluation may start until the shared training
   * checkpoint has been committed to exactly one release program. */
  pendingReleaseSelection?:true;
  /** Already committed, verified historical prior. Only used on local replay recovery. */
  windowTransfer?:WindowTransfer;
  /** Optional host barrier for paired evaluation. Publish a copy of the
   * complete prior before the host makes any assignment draw available. */
  beforeSignalDraw?:(prior:FileChangeRecord['decision'],needed:boolean)=>Promise<void>;
  /** Allocate a paired trial's paid probability between the two sources. */
  signalAllocation?:SignalAllocation;
  /** Infer source-specific reliability drift in evaluation-task time. */
  signalPersistence?:SignalPersistence;
  /** Deterministic recommendation before any optional release assignment. */
  signalGuard?:SignalGuard;
  /** Fresh-byte-checked predicate reuse; every inspection remains a paid attempt. */
  inspectionCache?:FileInspectionCacheConfig;
  /** Stable executed program identity supplied by the finite release owner. */
  finiteBinding?:FileFiniteRunBinding;
  /** Explicit finite-world execution policy; disabled unless configured. */
  finiteEvidence?:FileFinitePolicyConfig;
  /** Independent feedback resampling draw, never shared with action/query bits. */
  finiteFeedbackEntropy?:FileInformationEntropy;
  root:string; scopes:string[]; tenantId:string; seed:number; mode:FileLearningMode; now?:()=>number;
  objective?:FileChangeObjective;
  /** Forecast the joint change pattern of two native file scopes from verified windows. */
  byteChangeModel?:FilePairModel;
  /** For native byte changes use task-window forecasting and exact action sampling. */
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
  /** Optional training policy, either pair coverage or costed first/third acquisition. */
  horizonTraining?:FileHorizonTraining;
  /** Optional observation planning under an explicit model and window quota. */
  informationLookahead?:'two-task-learning.v1'|'locked-successor.v1'|typeof HORIZON|RenewalVersion;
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
  /** Embedded host storage must synchronously commit one complete snapshot. */
  persist?:(snapshot:FileChangeSnapshot)=>void;
}
export interface FileChangeSnapshot {
  version:'file-change-domain.v1'; config:{windowTransfer?:WindowTransfer;pendingReleaseSelection?:true;signalPersistence?:SignalPersistence;signalGuard?:SignalGuard;signalTrial?:SignalTrial;signalAllocation?:SignalAllocation;dispatchPolicy?:FileDispatchPolicy;acquisitionRule?:FileAcquisitionRule;signalLearning?:SignalLearning;byteChangeModel?:FilePairModel;inspectionCache?:FileInspectionCacheConfig;finiteBinding?:FileFiniteRunBinding;finiteFeedbackEntropy?:Omit<FileInformationEntropy,'draw'>;finiteEvidence?:FileFinitePolicyConfig;tenantId:string;scopes:string[];seed:number;mode:FileLearningMode;objective?:FileChangeObjective;information?:FileInformationPolicy;forecast?:FileChangeForecast;trainingInformation?:FileInformationPolicy;resultQueryLimit?:number;hypotheses?:'source-local-shadow.v1'|'source-local-mixture.v1';sourceClaim?:'serial-source-forecast.v1';horizonTraining?:FileHorizonTraining;informationLookahead?:'two-task-learning.v1'|'locked-successor.v1'|typeof HORIZON|RenewalVersion;informationBudget?:number;informationDiagnostics?:'marginal-learning.v1';feedbackAblation?:FileFeedbackAblation;informationTiming?:'budget-paced.v1';informationEntropy?:Omit<FileInformationEntropy,'draw'>;conditionalMemory?:FileTaskMemoryConfig;observationLearning?:FileObservationLearning;evidencePersistence?:FileEvidencePersistenceConfig;evidenceTraining?:'query-matched-preference.v1';evidenceReview?:'half-on-nonpositive.v1';evidenceResponse?:'fixed-query-label.v1';evidenceIntervention?:FileEvidenceIntervention;evidenceMarginal?:FileEvidenceMarginal;informationLearning?:FileInformationLearning;actionSampling?:FileActionSampling;actionEntropy?:FileActionEntropyIdentity};
  initial:FileInventory; records:FileChangeRecord[];
  learner:ReturnType<FileChangeLearner['snapshot']>; decisions:ReturnType<CounterfactualDecisionLedger['snapshot']>;
  operations:ReturnType<OperationLedger['snapshot']>; goals:ReturnType<GoalEngine['serialize']>; prospective:string;
  finiteEvidence?:ReturnType<FileFinitePolicy['snapshot']>;
  inspectionCache?:FileInspectionCacheSnapshot;
  policyRevisions?:FileInformationRevision[];
  skill?:FileChangeSkill;
  hypotheses?:FileHypothesisSnapshot;
  sourceClaims?:ForecastClaimSnapshot;
  finiteClaims?:ForecastClaimSnapshot;
  humanConfirmations?:FileHumanConfirmationState;
  /** Future-only opt-in; operational delivery is not verified goal value. */
  outcomeDelivery?:{version:'file-outcome-delivery.v1';fromSequence:number;acknowledged:Array<{sequence:number;digest:string}>};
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
  private readonly inspectionCache?:FileInspectionCache;
  readonly learner:FileChangeLearner;
  private readonly finiteEvidence?:FileFinitePolicy;
  private readonly hypotheses?:FileHypothesisShadow;
  private readonly sourceClaims?:ForecastClaimMonitor;
  private readonly finiteClaims?:ForecastClaimMonitor;
  readonly operations:OperationLedger;
  private decisions:CounterfactualDecisionLedger;
  private outcomeDelivery?:FileChangeSnapshot['outcomeDelivery'];
  private readonly goals=new GoalEngine({maxActiveGoals:1,maxSubtaskAttempts:1,dedupeEnabled:false});
  private readonly prospective:ProspectiveMemoryRuntime;
  private readonly gateway:InvocationGateway;
  private readonly contexts=new ExecutionContextManager();
  private readonly root:string;
  private initial:FileInventory;
  private entries:FileChangeRecord[]=[];
  private humanEvents:FileHumanConfirmation[]=[];
  private sealedRecords=new Map<string,string>();
  private suppressPersist=false;
  private persisting=false;
  private active=false;
  private policyRevisions:FileInformationRevision[]=[];
  private policyCommitPending=false;
  private recoveryRecordIndex:number|undefined;
  private readonly horizonProfile?:HorizonState['profile'];
  private readonly fitJoint?:ReturnType<typeof createJointProfiler>;
  private readonly fitPartition?:ReturnType<typeof createPartitionProfiler>;
  private recoveryRecords:FileChangeRecord[]|undefined;
  private recoveryInformationSpent:number|undefined;
  constructor(private readonly options:FileChangeDomainOptions){
    if(options.windowTransfer!==undefined&&(options.pendingReleaseSelection||!isReleaseTrial(options.signalTrial)
      ||options.acquisitionRule!==ADAPTIVE_SIGNAL||options.signalGuard!==SIGNAL_GUARD
      ||options.informationBudget!==10||options.mode!=='full'||!options.beforeSignalDraw
      ||options.persist!==undefined))throw Error('historical window prior requires local release recovery');
    if(options.pendingReleaseSelection!==undefined&&(options.pendingReleaseSelection!==true
      ||options.signalTrial!==FORECAST_RELEASE_TRIAL||options.informationBudget!==10
      ||!options.beforeSignalDraw||!options.actionEntropy||options.persist!==undefined||options.finiteBinding))
      throw Error('release selection requires local priced training with a host barrier and ten reads');
    if(options.beforeSignalDraw!==undefined&&(!options.signalTrial||!options.informationEntropy
      ||typeof options.beforeSignalDraw!=='function'))throw Error('signal draw barrier requires a paired host trial');
    if(options.signalAllocation!==undefined&&(options.signalAllocation!==DIRECTED_QUERY&&options.signalAllocation!==DOWNSTREAM_QUERY
      ||options.signalPersistence!==RENEWING_CHANNEL||options.signalTrial!==SIGNAL_TRIAL||options.signalGuard!==undefined))
      throw Error('directed allocation requires the renewing paired query trial');
    if(options.signalGuard!==undefined&&(options.signalGuard!==SIGNAL_GUARD&&options.signalGuard!==AGE_GUARD
      ||options.signalPersistence!==RENEWING_CHANNEL||options.signalTrial!==undefined&&!isReleaseTrial(options.signalTrial)))
      throw Error('guarded queries require source persistence and a compatible assignment');
    if(isReleaseTrial(options.signalTrial)&&options.signalGuard===undefined)
      throw Error('signal release requires a guarded recommendation');
    if(options.signalTrial===FORECAST_RELEASE_TRIAL&&options.signalGuard!==SIGNAL_GUARD)
      throw Error('two-task release pricing requires the fixed-delay model guard');
    if(options.signalPersistence!==undefined&&(options.signalPersistence!==RENEWING_CHANNEL
      ||options.acquisitionRule!==ADAPTIVE_SIGNAL||options.mode!=='full'||options.information!=='value'
      ||options.signalLearning!==undefined))
      throw Error('source persistence requires the full active v2 learner');
    if(options.signalTrial!==undefined&&(options.signalTrial!==SIGNAL_TRIAL&&!isReleaseTrial(options.signalTrial)||options.acquisitionRule!==ADAPTIVE_SIGNAL
      ||options.mode!=='full'||options.information!=='value'||options.signalLearning!==undefined
      ||options.informationEntropy&&options.informationEntropy.sourceId===options.actionEntropy?.sourceId))
      throw Error('paired queries require full active v2 and independent action and query draws');
    if(options.signalLearning!==undefined&&(options.acquisitionRule!==ADAPTIVE_SIGNAL
      ||options.mode!=='full'||options.information!=='value'||!['fixed','passive'].includes(options.signalLearning)))
      throw Error('signal controls require the full v2 acquisition learner');
    const nativeInspection = options.objective === 'change' && options.forecast === 'task-window'
      && options.actionSampling === 'epsilon-uniform-48.v1' && options.information !== undefined;
    if(!['full','frozen','reset','shuffled','static','adaptive','value-frozen','world-frozen'].includes(options.mode)||!Number.isSafeInteger(options.seed)||options.seed<0||options.seed>0xffffffff
      ||options.objective!==undefined&&!['change','valid-config'].includes(options.objective)
      ||options.information!==undefined&&(!['none','value','always','randomized'].includes(options.information)||options.objective!=='valid-config'&&!nativeInspection)
      ||options.forecast!==undefined&&(!['calendar','task-window'].includes(options.forecast)||options.forecast==='task-window'&&options.objective!=='valid-config'&&!nativeInspection)
      ||options.trainingInformation!==undefined&&(!['none','value','always','randomized'].includes(options.trainingInformation)||options.forecast!=='task-window'||options.information===undefined)
      ||options.resultQueryLimit!==undefined&&(!Number.isSafeInteger(options.resultQueryLimit)||options.resultQueryLimit<0||options.resultQueryLimit>3)
      ||options.hypotheses!==undefined&&(!['source-local-shadow.v1','source-local-mixture.v1'].includes(options.hypotheses)||!options.skill||options.hypotheses==='source-local-shadow.v1'&&options.mode!=='full'||options.trainingInformation!==undefined)
      ||options.sourceClaim!==undefined&&(options.sourceClaim!=='serial-source-forecast.v1'||!options.hypotheses)
      ||options.informationLookahead!==undefined&&(!['two-task-learning.v1','locked-successor.v1',HORIZON,...renewalVersions].includes(options.informationLookahead)||options.objective!=='valid-config'||options.forecast!=='task-window'||options.information===undefined||options.scopes?.length!==2||options.hypotheses!==undefined||options.trainingInformation!==undefined)
      ||options.informationBudget!==undefined&&(!Number.isSafeInteger(options.informationBudget)||options.informationBudget<0||options.informationBudget>128||options.information===undefined||options.hypotheses!==undefined)
      ||options.informationDiagnostics!==undefined&&(options.informationDiagnostics!=='marginal-learning.v1'||options.informationLookahead!=='two-task-learning.v1')
      ||options.feedbackAblation!==undefined&&(options.feedbackAblation!=='observed-scope-permutation.v1'||options.mode!=='shuffled'||options.objective!=='valid-config'||options.forecast!=='task-window'||options.information===undefined||options.hypotheses!==undefined)
      ||options.informationTiming!==undefined&&(options.informationTiming!=='budget-paced.v1'||options.informationLookahead!=='two-task-learning.v1'||options.informationBudget===undefined||options.information==='randomized')
      ||options.informationEntropy!==undefined&&(!options.informationEntropy||options.informationEntropy.method!=='host-uniform-48.v1'||typeof options.informationEntropy.sourceId!=='string'||!/^[a-zA-Z0-9._/-]{1,128}$/.test(options.informationEntropy.sourceId)||typeof options.informationEntropy.draw!=='function'||(options.information!=='randomized'&&!(options.signalTrial||options.informationTiming||options.evidenceTraining||options.acquisitionRule==='paired-random.v1'||options.acquisitionRule==='audit-lottery.v1'||isAuditLogger(options.acquisitionRule))))
      ||options.conditionalMemory!==undefined&&(options.objective!=='valid-config'||options.forecast!=='task-window'||options.information===undefined||options.hypotheses!==undefined||!['full','frozen','static','reset','shuffled','adaptive'].includes(options.mode)||options.mode==='shuffled'&&options.feedbackAblation!=='observed-scope-permutation.v1')
      ||options.evidencePersistence!==undefined&&(!options.observationLearning||options.informationLookahead!==undefined||options.informationTiming!==undefined||options.skill!==undefined)
      ||options.evidenceReview!==undefined&&(options.evidenceReview!=='half-on-nonpositive.v1'||!options.evidenceTraining||options.evidenceResponse!==undefined)
      ||options.evidenceResponse!==undefined&&(options.evidenceResponse!=='fixed-query-label.v1'||!options.evidenceTraining||options.mode!=='frozen'||options.information!=='always')
      ||options.evidenceTraining!==undefined&&(options.evidenceTraining!=='query-matched-preference.v1'||!options.evidencePersistence||options.trainingInformation!=='always')
      ||options.observationLearning!==undefined&&(options.observationLearning!=='verified-query-closure.v1'||options.actionSampling!=='epsilon-uniform-48.v1'||!['full','frozen','static','reset','shuffled','adaptive'].includes(options.mode))
      ||options.informationLearning!==undefined&&(options.informationLearning!=='action-only-feedback.v1'||options.mode!=='full'||options.actionSampling!=='epsilon-uniform-48.v1')
      ||options.actionSampling!==undefined&&!nativeInspection&&(options.actionSampling!=='epsilon-uniform-48.v1'||options.objective!=='valid-config'||options.forecast!=='task-window'||options.information===undefined||options.hypotheses!==undefined||options.mode==='shuffled'&&options.feedbackAblation!=='observed-scope-permutation.v1')
      ||options.actionEntropy!==undefined&&(!options.actionEntropy||!options.actionSampling||options.actionEntropy.method!=='host-uniform-48.v1'||typeof options.actionEntropy.sourceId!=='string'||!/^[a-zA-Z0-9._/-]{1,128}$/.test(options.actionEntropy.sourceId)||typeof options.actionEntropy.draw!=='function')
      ||['value-frozen','world-frozen'].includes(options.mode)&&options.objective!=='valid-config'
      ||!options.tenantId||!Array.isArray(options.scopes)||options.scopes.length<2||options.scopes.length>16||new Set(options.scopes).size!==options.scopes.length
      ||options.scopes.some(s=>!/^[a-z][a-z0-9_-]{0,31}$/.test(s)))throw new Error('invalid file domain configuration');
    if(options.horizonTraining!==undefined&&((options.horizonTraining!==COVERAGE&&!isInvestment(options.horizonTraining))||options.skill||options.mode!=='full'||
       options.scopes.length!==2||options.conditionalMemory?.version!=='coupled-task-evidence.v1'||options.information!=='none'||
       options.informationBudget!==undefined||options.informationLookahead||options.resultQueryLimit||options.hypotheses))
      throw Error('paired coverage needs an isolated action-only training run');
    if(isInvestment(options.horizonTraining)&&(options.actionSampling!=='epsilon-uniform-48.v1'||options.trainingInformation!==undefined||
       options.informationLearning||options.observationLearning||options.informationTiming||options.evidenceTraining||
       options.acquisitionRule||options.dispatchPolicy||options.byteChangeModel))
      throw Error('pair investment needs an isolated action-only training run');
    if(renews(options.informationLookahead)&&(!options.skill||options.mode!=='full'||options.resultQueryLimit||
       !options.informationBudget||options.informationBudget>42||!['none','value'].includes(options.information!)))
       throw Error('renewal needs an action-only skill and 1 to 42 three-window episodes');
    if(options.informationLookahead===HORIZON&&(!options.skill||options.mode!=='full'||options.informationBudget!==1||
       options.resultQueryLimit||options.information==='always'))throw Error('evidence horizon needs a skill and one optional inspection');
    if(precommits(options.informationLookahead)&&
      (options.conditionalMemory?.version!=='coupled-task-evidence.v1'||options.informationBudget===undefined||
       options.information==='randomized'||options.informationLearning||options.mode!=='full'&&options.information!=='none'))
      throw Error('incompatible locked successor contract');
    if(options.conditionalMemory?.version==='coupled-task-evidence.v1'&&
      (options.mode==='adaptive'||options.actionSampling!=='epsilon-uniform-48.v1'||options.acquisitionRule||
       options.observationLearning||options.informationLearning||options.trainingInformation||options.byteChangeModel||options.dispatchPolicy||
       options.inspectionCache||options.finiteEvidence||!precommits(options.informationLookahead)&&
       (options.information!=='none'||options.informationLookahead!==undefined)))
      throw Error('incompatible coupled task memory');
    if(options.evidenceMarginal!==undefined&&(!['query-stage.v1','query-goal-joint.v1'].includes(options.evidenceMarginal)||!options.evidencePersistence||!options.evidenceTraining||options.evidenceResponse!==undefined||options.informationLearning!==undefined))throw Error('incompatible query-stage contract');
    if(options.evidenceIntervention!==undefined){validateFileEvidenceIntervention(options.evidenceIntervention);if(!options.evidenceTraining||options.scopes.length!==2||options.information!=='value'||options.evidenceReview!==undefined||options.evidenceResponse!==undefined||options.informationLearning!==undefined)throw Error('incompatible factorial evidence controls');}
    if(options.byteChangeModel!==undefined&&(!['joint-pair.v1','lagged-pair.v1'].includes(options.byteChangeModel)||!nativeInspection||options.scopes.length!==2))throw Error('joint model requires two native inspection scopes');
    if(usesSingleReadPlan(options.acquisitionRule)){
      if((reviewsRead(options.acquisitionRule)||options.acquisitionRule==='responsive-audit.v1'||
          options.acquisitionRule==='responsive-lock.v1')&&options.informationLearning!==undefined)
        throw Error('read review requires verified additional feedback');
      if(isAuditRule(options.acquisitionRule)&&(options.conditionalMemory?.version!=='tracking-task-evidence.v1'||options.conditionalMemory.halfLifeTasks!==8))
        throw Error('audit timing requires tracking with half-life 8');
      if(isSuffixRule(options.acquisitionRule)&&options.conditionalMemory?.version!=='tracking-task-evidence.v1')
        throw Error('suffix policy requires tracking evidence');
      if(isReferenceRule(options.acquisitionRule)&&options.informationLearning!==undefined)throw Error('reference inspection requires all verified learning facts');
      if(usesPricedInspection(options.acquisitionRule)&&options.information!=='value'&&
         !((isJointRule(options.acquisitionRule)||isTemporalRule(options.acquisitionRule))&&options.information==='none'))throw Error('stopping requires value-based acquisition');
      if(options.objective!=='valid-config'||options.forecast!=='task-window'||options.scopes.length!==2||
         options.mode!=='full'&&!(isMarginRule(options.acquisitionRule)&&['frozen','reset','shuffled'].includes(options.mode)&&options.information==='none')||!((isJointRule(options.acquisitionRule)||isTemporalRule(options.acquisitionRule))?['none','value']:['always','value']).includes(options.information!)||options.trainingInformation!=='none'||
         options.informationBudget!==1||options.actionSampling!=='epsilon-uniform-48.v1'||
         (options.acquisitionRule==='neglected-evidence.v1'||reviewsRead(options.acquisitionRule)||isResponsiveRead(options.acquisitionRule)||(isJointRule(options.acquisitionRule)||isTemporalRule(options.acquisitionRule))
           ?options.conditionalMemory?.version!=='tracking-task-evidence.v1'
           :options.conditionalMemory?.version!=='switching-task-evidence.v1'&&
            !(isReferenceRule(options.acquisitionRule)&&options.conditionalMemory?.version==='tracking-task-evidence.v1'))||options.skill||
         options.dispatchPolicy||options.observationLearning||options.informationLookahead)
        throw Error('future-label policy requires one read, exact actions and two compatible evidence scopes');
    }else if(isAdaptiveWindow(options.acquisitionRule)){
      if(!nativeInspection||options.scopes.length!==2||options.byteChangeModel!=='joint-pair.v1'||
         options.dispatchPolicy||options.trainingInformation!=='none'||options.informationBudget===undefined||
         !['value','none'].includes(options.information!)||options.skill||options.observationLearning||
         options.informationLearning||options.resultQueryLimit||options.informationEntropy&&!options.signalTrial||
         !['full','frozen','static','reset','shuffled'].includes(options.mode))
        throw Error('adaptive window requires two native scopes, complete joint feedback and a fixed inspection quota');
    }else if(options.acquisitionRule==='forecast-reserve.v1'){
      if(options.objective!=='valid-config'||options.forecast!=='task-window'||options.scopes.length!==2||
         options.information!=='value'||options.trainingInformation!=='none'||options.informationBudget===undefined||
         options.actionSampling!=='epsilon-uniform-48.v1'||!options.conditionalMemory||options.skill||
         options.dispatchPolicy||options.observationLearning||options.informationLookahead||options.informationLearning)
        throw Error('forecast reservation requires two task-memory scopes and a finite exact-sampling budget');
    }else if(options.acquisitionRule!==undefined && ((isPairedRead(options.acquisitionRule) ? (options.dispatchPolicy!=='observed-value'||options.information!=='value'||options.trainingInformation!=='none'||options.informationBudget===undefined) : !['verified-excess-return.v1','previous-quiet-read.v1'].includes(options.acquisitionRule)) ||
      !nativeInspection || options.byteChangeModel!=='joint-pair.v1' ||
      !['full','frozen','static','reset','shuffled','adaptive'].includes(options.mode)))
      throw Error('verified acquisition requires the native two-file joint forecast and exact action sampling');
    if(options.dispatchPolicy!==undefined && (!['value','execute','skip','observed-value'].includes(options.dispatchPolicy) ||
      !nativeInspection || options.byteChangeModel!=='joint-pair.v1' || (options.acquisitionRule!==undefined&&!isPairedRead(options.acquisitionRule)) ||
      !['full','frozen','static','reset','shuffled','adaptive'].includes(options.mode)))
      throw Error('optional dispatch requires native two-file joint forecasting and exact scope sampling');
    const finiteV2=options.finiteEvidence?.version==='file-finite-policy.v2'||options.finiteEvidence?.version==='file-finite-policy.v3'||options.finiteEvidence?.version==='file-finite-policy.v4'||options.finiteEvidence?.version==='file-finite-policy.v5'||options.finiteEvidence?.version==='file-finite-policy.v6';
    if(options.finiteFeedbackEntropy&&(!finiteV2||options.mode!=='shuffled'||options.finiteFeedbackEntropy.method!=='host-uniform-48.v1'||typeof options.finiteFeedbackEntropy.sourceId!=='string'||!/^[a-zA-Z0-9._/-]{1,128}$/.test(options.finiteFeedbackEntropy.sourceId)||typeof options.finiteFeedbackEntropy.draw!=='function'))throw Error('invalid finite feedback entropy');
    if(options.finiteEvidence&&(options.information!=='value'||options.objective!=='valid-config'||options.forecast!=='task-window'||options.actionSampling!=='epsilon-uniform-48.v1'||!options.observationLearning||!options.evidencePersistence||options.informationBudget===undefined
      ||!['full','frozen','reset','static',...(finiteV2?['shuffled']:[])].includes(options.mode)||(finiteV2?options.trainingInformation!=='value':options.trainingInformation!==undefined)||options.resultQueryLimit||options.skill||options.hypotheses||options.sourceClaim||options.informationLookahead||options.informationDiagnostics||options.feedbackAblation&&!(finiteV2&&options.mode==='shuffled')||options.informationTiming||options.informationEntropy||options.evidenceMarginal||options.evidenceIntervention||options.evidenceReview||options.evidenceResponse||options.evidenceTraining||options.informationLearning
      ||!equal(options.scopes,options.finiteEvidence.world.scopes)))throw Error('incompatible finite policy configuration');
    this.options={...options,...(options.inspectionCache?{inspectionCache:structuredClone(options.inspectionCache)}:{}),...(options.finiteBinding?{finiteBinding:structuredClone(options.finiteBinding)}:{}),...(options.finiteFeedbackEntropy?{finiteFeedbackEntropy:{...options.finiteFeedbackEntropy}}:{}),...(options.finiteEvidence?{finiteEvidence:structuredClone(options.finiteEvidence)}:{}),...(options.evidenceIntervention?{evidenceIntervention:validateFileEvidenceIntervention(options.evidenceIntervention)}:{}),...(options.evidencePersistence?{evidencePersistence:{...options.evidencePersistence}}:{}),...(options.actionEntropy?{actionEntropy:{...options.actionEntropy}}:{}),...(options.conditionalMemory?{conditionalMemory:{...options.conditionalMemory}}:{}),...(options.informationEntropy?{informationEntropy:{...options.informationEntropy}}:{}),scopes:[...options.scopes],...(options.skill?{skill:structuredClone(options.skill)}:{})};
    if(options.windowTransfer!==undefined)this.options.windowTransfer=copyWindowTransfer(options.windowTransfer);
    if(this.options.finiteBinding)validateFileFiniteBinding(this.options.finiteBinding,this.config());
    if(this.options.finiteEvidence&&options.mode!=='adaptive')this.finiteEvidence=new FileFinitePolicy(this.options.finiteEvidence,options.mode as 'full'|'frozen'|'reset'|'static'|'shuffled');
    if(this.options.finiteEvidence?.processCostProfile?.tenantId!==undefined&&this.options.finiteEvidence.processCostProfile.tenantId!==options.tenantId)throw Error('process cost profile tenant mismatch');
    if(this.options.finiteEvidence?.version==='file-finite-policy.v3'||this.options.finiteEvidence?.version==='file-finite-policy.v4'||this.options.finiteEvidence?.version==='file-finite-policy.v5'||this.options.finiteEvidence?.version==='file-finite-policy.v6'){
      const guard=this.options.finiteEvidence.forecastGuard!;
      this.finiteClaims=new ForecastClaimMonitor({familyId:createHash('sha256').update(JSON.stringify(['file-finite-forecast-guard.v1',options.tenantId,this.finiteEvidence!.definitionHash,options.mode])).digest('hex'),alpha:guard.alpha,bet:guard.bet,maxEvents:64});
    }
    const skill=this.options.skill;
    const learned=skill?validateFileChangeSkill(skill):undefined;
    if(skill&&(options.objective!=='valid-config'||options.forecast!=='task-window'||options.information===undefined
      ||options.tenantId===skill.source.config.tenantId||!equal(options.scopes,skill.applicability.scopes)))throw new Error('skill outside declared schema, roles or tenant boundary');
    if(partitionRead(options.informationLookahead))this.fitPartition=createPartitionProfiler();
    else if(jointFilter(options.informationLookahead))this.fitJoint=createJointProfiler();
    if(streams(options.informationLookahead))this.horizonProfile=streamFromSkill(skill!,[],options.informationLookahead,this.fitJoint,this.fitPartition);
    else if(options.informationLookahead===HORIZON||renews(options.informationLookahead))this.horizonProfile=horizonFromSkill(skill!);
    if(options.inspectionCache){if(options.objective!=='valid-config'||options.information===undefined)throw Error('inspection cache requires explicit configuration inspection');this.inspectionCache=new FileInspectionCache(options.tenantId,this.options.scopes,this.options.inspectionCache!);}
    this.root=fs.realpathSync(options.root);
    for(const name of ['input','artifacts']){
      const dir=path.join(this.root,name);fs.mkdirSync(dir,{recursive:true});
      if(fs.lstatSync(dir).isSymbolicLink()||fs.realpathSync(dir)!==dir)throw new Error('domain directory must be local and direct');
    }
    this.learner=new FileChangeLearner(this.options.scopes,options.mode,options.seed,options.objective,options.forecast,options.feedbackAblation,options.conditionalMemory,options.actionSampling,options.informationLearning,options.observationLearning,options.evidencePersistence,this.options.evidenceIntervention,options.evidenceMarginal,options.byteChangeModel);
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
    }else{
      if(this.options.windowTransfer)throw Error('historical window prior requires a committed checkpoint');
      this.initial=this.readInventory();
    }
  }
  private finiteEntropyIdentity(){const e=this.options.finiteFeedbackEntropy;return e?{method:e.method,sourceId:e.sourceId}:undefined;}
  private finiteFeedbackEnabled(t:FileChangeTask){return !!this.finiteEvidence&&this.options.mode==='shuffled'&&t.phase==='eval';}
  private newFiniteFeedbackDraw(t:FileChangeTask):FileFiniteFeedbackDraw{return {version:'file-finite-feedback-draw.v1',...(this.finiteEntropyIdentity()??{method:'crypto-uniform-48' as const}),numerator:this.options.finiteFeedbackEntropy?this.options.finiteFeedbackEntropy.draw(t.id):randomBytes(6).readUIntBE(0,6)};}
  private savedFiniteFeedback(value:unknown){const d=readFileFiniteFeedbackDraw(value),expected=this.finiteEntropyIdentity();if(d.method!==(expected?.method??'crypto-uniform-48')||d.sourceId!==expected?.sourceId)throw Error('finite feedback entropy identity mismatch');return d;}
  private actionEntropyIdentity(){const e=this.options.actionEntropy;return e?{method:e.method,sourceId:e.sourceId}:undefined;}
  private newActionDraw(t:FileChangeTask,stage:'prior'|'action'){return readFileActionDraw({...this.actionEntropyIdentity()??{method:'crypto-uniform-48'},stage,numerator:this.options.actionEntropy?this.options.actionEntropy.draw(t.id,stage):randomBytes(6).readUIntBE(0,6)},this.actionEntropyIdentity(),stage);}
  private entropyIdentity(){const e=this.options.informationEntropy;return e?{method:e.method,sourceId:e.sourceId}:undefined;}
  private config(){return {...(this.options.signalPersistence?{signalPersistence:this.options.signalPersistence}:{}),...(this.options.signalGuard?{signalGuard:this.options.signalGuard}:{}),...(this.options.signalTrial?{signalTrial:this.options.signalTrial}:{}),...(this.options.signalAllocation?{signalAllocation:this.options.signalAllocation}:{}),...(this.options.signalLearning?{signalLearning:this.options.signalLearning}:{}),...(this.options.dispatchPolicy?{dispatchPolicy:this.options.dispatchPolicy}:{}),...(this.options.acquisitionRule?{acquisitionRule:this.options.acquisitionRule}:{}),...(this.options.byteChangeModel?{byteChangeModel:this.options.byteChangeModel}:{}),...(this.options.inspectionCache?{inspectionCache:structuredClone(this.options.inspectionCache)}:{}),...(this.options.finiteBinding?{finiteBinding:structuredClone(this.options.finiteBinding)}:{}),...(this.options.finiteFeedbackEntropy?{finiteFeedbackEntropy:this.finiteEntropyIdentity()}:{}),...(this.options.finiteEvidence?{finiteEvidence:structuredClone(this.options.finiteEvidence)}:{}),tenantId:this.options.tenantId,scopes:[...this.options.scopes],seed:this.options.seed,mode:this.options.mode,...(this.options.objective==='valid-config'||this.nativeInspection()?{objective:this.options.objective}:{}),...(this.options.information!==undefined?{information:this.options.information}:{}),
    ...(this.options.pendingReleaseSelection?{pendingReleaseSelection:true as const}:{}),
    ...(this.options.windowTransfer?{windowTransfer:copyWindowTransfer(this.options.windowTransfer)}:{}),
    ...(this.options.forecast==='task-window'?{forecast:this.options.forecast}:{}),...(this.options.trainingInformation!==undefined?{trainingInformation:this.options.trainingInformation}:{}),
    ...(this.options.resultQueryLimit?{resultQueryLimit:this.options.resultQueryLimit}:{}),...(this.options.hypotheses?{hypotheses:this.options.hypotheses}:{}),...(this.options.sourceClaim?{sourceClaim:this.options.sourceClaim}:{}),...(this.options.informationLookahead?{informationLookahead:this.options.informationLookahead}:{}),...(this.options.informationBudget!==undefined?{informationBudget:this.options.informationBudget}:{}),...(this.options.informationDiagnostics?{informationDiagnostics:this.options.informationDiagnostics}:{}),...(this.options.feedbackAblation?{feedbackAblation:this.options.feedbackAblation}:{}),...(this.options.informationTiming?{informationTiming:this.options.informationTiming}:{}),...(this.options.informationEntropy?{informationEntropy:this.entropyIdentity()}: {}),...(this.options.horizonTraining?{horizonTraining:this.options.horizonTraining}:{}),...(this.options.conditionalMemory?{conditionalMemory:{...this.options.conditionalMemory}}:{}),...(this.options.evidenceMarginal?{evidenceMarginal:this.options.evidenceMarginal}:{}),...(this.options.evidenceIntervention?{evidenceIntervention:{...this.options.evidenceIntervention}}:{}),...(this.options.evidenceReview?{evidenceReview:this.options.evidenceReview}:{}),...(this.options.evidenceResponse?{evidenceResponse:this.options.evidenceResponse}:{}),...(this.options.evidenceTraining?{evidenceTraining:this.options.evidenceTraining}:{}),...(this.options.evidencePersistence?{evidencePersistence:{...this.options.evidencePersistence}}:{}),...(this.options.observationLearning?{observationLearning:this.options.observationLearning}:{}),...(this.options.informationLearning?{informationLearning:this.options.informationLearning}:{}),...(this.options.actionSampling?{actionSampling:this.options.actionSampling}:{}),...(this.options.actionEntropy?{actionEntropy:this.actionEntropyIdentity()}:{})};}
  private isEvidenceTraining(t:FileChangeTask){return t.phase==='train'&&this.options.evidenceTraining!==undefined;}
  private modeFor(t:FileChangeTask){return t.phase==='train'&&this.options.trainingInformation!==undefined?'full':this.options.mode;}
  private revisionFor(t:FileChangeTask){
    if(t.phase==='train'&&this.options.trainingInformation!==undefined)return undefined;
    const found=this.entries.findIndex(r=>r.task.id===t.id),index=this.recoveryRecordIndex??(found<0?this.entries.length:found);
    for(let i=this.policyRevisions.length-1;i>=0;i--)if(this.policyRevisions[i].firstRecord<=index)return this.policyRevisions[i];
    return undefined;
  }
  private dispatchFor(task:FileChangeTask){
    if(!this.options.dispatchPolicy)return undefined;
    return task.phase==='train' && this.options.trainingInformation!==undefined?'execute':this.options.dispatchPolicy;
  }
  private policySkipped(r:FileChangeRecord){
    return !!this.options.dispatchPolicy && r.priorDecision!==undefined &&
      (r.decision.context.dispatch as ReturnType<typeof fileDispatchReceipt>|undefined)?.selected==='skip';
  }
  private needsWindowObservation(r:FileChangeRecord){
    return r.task.purpose==='observation-only'||!!this.options.dispatchPolicy && !!r.closure;
  }
  private informationFor(t:FileChangeTask){if(t.informationAccess==='unavailable')return 'none' as const;return t.phase==='train'&&this.options.trainingInformation!==undefined?this.options.trainingInformation:this.revisionFor(t)?.information??this.options.information;}
  private defaultPolicyVersion(mode=this.options.mode,commonTraining=false){if(this.options.finiteBinding)return this.options.finiteBinding.policyId;return `${this.contract().version}/${mode}${this.options.dispatchPolicy?'/optional-file-dispatch.v1/'+this.options.dispatchPolicy:''}${this.options.acquisitionRule?'/'+this.options.acquisitionRule:''}${!commonTraining&&this.options.signalPersistence?'/'+this.options.signalPersistence:''}${!commonTraining&&this.options.signalGuard?'/'+this.options.signalGuard:''}${!commonTraining&&this.options.signalTrial?'/'+this.options.signalTrial:''}${!commonTraining&&this.options.signalAllocation?'/'+this.options.signalAllocation:''}${!commonTraining&&this.options.signalLearning?'/signal-'+this.options.signalLearning+'.v1':''}${auditVersionSuffix(this.options.acquisitionRule)}${marginVersion(this.options.acquisitionRule)}${(isAdaptiveWindow(this.options.acquisitionRule)&&!commonTraining||isJointRule(this.options.acquisitionRule)||isTemporalRule(this.options.acquisitionRule))&&this.options.information==='none'?'/no-read.v1':''}${this.options.byteChangeModel?'/'+this.options.byteChangeModel:''}${this.options.inspectionCache?'/inspection-cache/'+finiteDigest(this.options.inspectionCache):''}${this.finiteEvidence?'/'+this.options.finiteEvidence!.version+'/'+this.finiteEvidence.definitionHash:''}${this.options.forecast==='task-window'?'/task-window.v1':''}${this.options.skill?`/skill.${this.options.skill.digest}`:''}${this.options.hypotheses?`/${this.options.hypotheses}`:''}${this.options.sourceClaim?`/${this.options.sourceClaim}`:''}${precommits(this.options.informationLookahead)?'/inspection.'+this.options.information:''}${this.options.informationLookahead?`/${this.options.informationLookahead}`:''}${this.options.informationBudget===undefined?'':`/query-budget.${this.options.informationBudget}`}${this.options.informationDiagnostics?`/${this.options.informationDiagnostics}`:''}${!commonTraining&&this.options.feedbackAblation?`/${this.options.feedbackAblation}`:''}${this.options.informationTiming?`/${this.options.informationTiming}`:''}${this.options.informationEntropy?`/entropy.${this.options.informationEntropy.sourceId}`:''}${this.options.horizonTraining?'/'+this.options.horizonTraining:''}${this.options.conditionalMemory?`/${this.options.conditionalMemory.version}/half-life.${this.options.conditionalMemory.halfLifeTasks}`:''}${this.options.evidenceMarginal?'/'+this.options.evidenceMarginal:''}${!commonTraining&&this.options.evidenceIntervention?'/factorial-evidence.v1/'+createHash('sha256').update(JSON.stringify(this.options.evidenceIntervention)).digest('hex').slice(0,16):''}${!commonTraining&&this.options.evidenceReview?`/${this.options.evidenceReview}`:''}${!commonTraining&&this.options.evidenceResponse?`/${this.options.evidenceResponse}`:''}${this.options.evidenceTraining?`/${this.options.evidenceTraining}`:''}${this.options.evidencePersistence?`/${this.options.evidencePersistence.version}/lag.${this.options.evidencePersistence.maxLagMs}/minimum.${this.options.evidencePersistence.minimumPairs}`:''}${this.options.observationLearning?`/${this.options.observationLearning}`:''}${!commonTraining&&this.options.informationLearning?`/${this.options.informationLearning}`:''}${this.options.actionSampling?`/${this.options.actionSampling}`:''}${this.options.actionEntropy?`/action-entropy.${this.options.actionEntropy.sourceId}`:''}${!commonTraining&&this.options.windowTransfer?'/'+this.options.windowTransfer.version:''}`;}
  private policyVersion(t:FileChangeTask){
    const shared=isAdaptiveWindow(this.options.acquisitionRule)&&t.phase==='train';
    const id=this.revisionFor(t)?.id??this.defaultPolicyVersion(this.modeFor(t),shared||this.isEvidenceTraining(t));
    return shared?id+'/common-training.v1':id;
  }
  private definitionHash(information:FileInformationPolicy){return createHash('sha256').update(JSON.stringify(['file-information-program.v1',this.contract(),this.options.mode,this.options.scopes,this.options.seed,this.options.forecast??'calendar',...(this.options.signalPersistence?[this.options.signalPersistence]:[]),...(this.options.signalGuard?[this.options.signalGuard]:[]),...(this.options.signalTrial?[this.options.signalTrial]:[]),...(this.options.windowTransfer?[copyWindowTransfer(this.options.windowTransfer)]:[]),...(this.options.signalAllocation?[this.options.signalAllocation]:[]),...(this.options.signalLearning?[['signal-learning.v1',this.options.signalLearning]]:[]),...(this.options.dispatchPolicy?[['optional-file-dispatch.v1',this.options.dispatchPolicy]]:[]),...(this.options.acquisitionRule?[this.options.acquisitionRule+auditVersionSuffix(this.options.acquisitionRule)+marginVersion(this.options.acquisitionRule)]:[]),...(this.options.byteChangeModel?[this.options.byteChangeModel]:[]),...(this.options.inspectionCache?[['inspectionCache',this.options.inspectionCache]]:[]),this.options.resultQueryLimit??0,information,...(this.options.skill?[this.options.skill.digest]:[]),...(this.options.hypotheses?[this.options.hypotheses]:[]),...(this.options.sourceClaim?[this.options.sourceClaim]:[]),...(this.options.informationLookahead?[this.options.informationLookahead]:[]),...(this.options.informationBudget===undefined?[]:[['query-budget.v1',this.options.informationBudget]]),...(this.options.informationDiagnostics?[this.options.informationDiagnostics]:[]),...(this.options.feedbackAblation?[this.options.feedbackAblation]:[]),...(this.options.informationTiming?[this.options.informationTiming]:[]),...(this.options.informationEntropy?[this.entropyIdentity()]:[]),...(this.options.horizonTraining?[this.options.horizonTraining]:[]),...(this.options.conditionalMemory?[this.options.conditionalMemory]:[]),...(this.options.evidenceMarginal?[this.options.evidenceMarginal]:[]),...(this.options.evidenceIntervention?[this.options.evidenceIntervention]:[]),...(this.options.evidenceReview?[this.options.evidenceReview]:[]),...(this.options.evidenceResponse?[this.options.evidenceResponse]:[]),...(this.options.evidenceTraining?[this.options.evidenceTraining]:[]),...(this.options.evidencePersistence?[this.options.evidencePersistence]:[]),...(this.options.observationLearning?[this.options.observationLearning]:[]),...(this.options.informationLearning?[this.options.informationLearning]:[]),...(this.options.actionSampling?[this.options.actionSampling]:[]),...(this.options.actionEntropy?[this.actionEntropyIdentity()]:[])])).digest('hex');}
  private blockedCoupledRevision(information:FileInformationPolicy){
    if(isAdaptiveWindow(this.options.acquisitionRule))return information!=='none'&&information!=='value';
    // Every price assumes a fixed continuation policy for this short episode.
    if(this.horizonProfile||this.options.horizonTraining)return true;
    return this.options.conditionalMemory?.version==='coupled-task-evidence.v1'&&information!=='none'&&
      (!this.options.informationLookahead||information==='randomized'||this.options.mode!=='full');
  }
  private blockedMarginRevision(information:FileInformationPolicy){
    return isMarginRule(this.options.acquisitionRule)&&this.options.mode!=='full'&&information!=='none';
  }
  describeInformationPolicy(information:FileInformationPolicy){
    if(this.blockedCoupledRevision(information))throw Error('incompatible coupled policy revision');
    if(this.blockedMarginRevision(information))throw Error('margin ablations require no paid reads');
    if(this.finiteEvidence)throw Error('finite policy activation requires a new declared run');
    if(usesPricedInspection(this.options.acquisitionRule)&&information==='always')throw Error('stopping cannot force acquisition');
    if(this.options.information===undefined||(this.options.informationTiming||usesSingleReadPlan(this.options.acquisitionRule))&&information==='randomized'||!['none','value','always','randomized'].includes(information))throw new Error('invalid file information program');
    return {information,definitionHash:this.definitionHash(information)};
  }
  // The canonical identifier contains every registered component, including
  // both entropy source IDs. A pause must be reversible even above 200 chars.
  private validRevisionId(id:unknown):id is string{
    return typeof id==='string'&&(/^[a-zA-Z0-9._/-]{1,200}$/.test(id)||id===this.defaultPolicyVersion());
  }
  currentInformationPolicy(){
    if(this.options.information===undefined)throw new Error('file information policy not enabled');
    const revision=this.policyRevisions.at(-1);
    return {id:revision?.id??this.defaultPolicyVersion(),information:revision?.information??this.options.information,
      definitionHash:revision?.definitionHash??this.options.finiteBinding?.programDigest??(this.finiteEvidence?createHash('sha256').update(JSON.stringify(['file-finite-domain-program.v1',this.config()])).digest('hex'):this.definitionHash(this.options.information)),status:this.policyCommitPending?'persistence-pending' as const:'active' as const};
  }
  /** Explicit deployment port. Admission is blocked until the complete revision
   * is durable. Old task receipts and already known operations are never changed. */
  activateInformationPolicy(input:{id:string;information:FileInformationPolicy;expectedPreviousId:string}){
    if(this.options.pendingReleaseSelection)throw Error('shared release training cannot revise its policy');
    if(this.options.windowTransfer)throw Error('historical release replay cannot revise its policy');
    if(this.finiteEvidence)throw Error('finite policy activation requires a new declared run');
    if(input&&this.blockedCoupledRevision(input.information))throw Error('incompatible coupled policy revision');
    if(input&&this.blockedMarginRevision(input.information))throw Error('margin ablations require no paid reads');
    if(this.options.informationTiming&&input?.information==='randomized')throw new Error('paced timing does not compose with the legacy randomized policy');
    if(usesPricedInspection(this.options.acquisitionRule)&&input?.information==='always')throw Error('stopping cannot force acquisition');
    if(usesSingleReadPlan(this.options.acquisitionRule)&&input?.information==='randomized')throw Error('future-label action lock does not support a randomized acquisition revision');
    if(!input||!this.validRevisionId(input.id)||!['none','value','always','randomized'].includes(input.information))throw new Error('invalid file policy revision');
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
  /** An attempted diagnostic query is spent even when its result or learning is
   * pending. Replay uses only already validated prior records, never a counter
   * restored from a later checkpoint or refunded by a model rollback. */
  finiteDiagnosticAllowance(){
    const config=this.options.finiteEvidence;if(config?.version!=='file-finite-policy.v4'&&config?.version!=='file-finite-policy.v5'&&config?.version!=='file-finite-policy.v6')return undefined;
    const d=config.diagnostic!,operationIds:string[]=[];
    for(const r of this.recoveryRecords??this.entries){
      if(!r.task.evidencePlan||(r.decision.context.finiteEvidence as ReturnType<FileFinitePolicy['query']>).diagnostic?.mode!=='diagnostic')continue;
      const op=r.information?this.operations.get(r.information.operationId):undefined;if(!op?.attempts.length)continue;
      if(op.attempts.length!==1)throw Error('diagnostic inspection has multiple attempts');operationIds.push(op.id);
    }
    const spentQueries=operationIds.length,spentCost=spentQueries*FILE_INFORMATION_COST;
    if(spentQueries>d.maxQueries||spentCost>d.maxCost+1e-12)throw Error('finite diagnostic budget exceeded');
    return {version:'finite-diagnostic-allowance.v1' as const,maxQueries:d.maxQueries,maxCost:d.maxCost,spentQueries,spentCost,
      remainingQueries:d.maxQueries-spentQueries,remainingCost:Math.max(0,d.maxCost-spentCost),operationIds};
  }
  private now(){const n=this.options.now?.()??Date.now();if(!Number.isSafeInteger(n)||n<0)throw new Error('invalid host time');return n;}
  private decisionTimeAllowed(at:number,task:FileChangeTask){return this.options.objective==='valid-config'||this.nativeInspection()?at<=task.windowStart:at===task.windowStart;}
  private identity(task:FileChangeTask){return {tenantId:this.options.tenantId,instanceId:task.id,occurrence:this.options.objective==='valid-config'?'verify-valid-config-v1':'verify-window-v1'};}
  private nativeInspection(){return this.options.objective==='change' && this.options.information!==undefined;}
  private informationIdentity(task:FileChangeTask){return {tenantId:this.options.tenantId,instanceId:task.id,occurrence:this.nativeInspection()?'inspect-byte-change-v1':'inspect-config-v1'};}
  private inspectionQualifies(bytes:string,baseline:string,cached?:boolean){
    return fileDigest(bytes)!==fileDigest(baseline) && (this.nativeInspection() || (cached??acceptsFileConfiguration(bytes)));
  }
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
    if(this.options.acquisitionRule===ADAPTIVE_SIGNAL
      ?!Number.isSafeInteger(t.dispatchDelayMs)||t.dispatchDelayMs!<=0||t.dispatchDelayMs!>t.deadlineAt-t.windowEnd
      :t.dispatchDelayMs!==undefined)throw Error('invalid observation-to-dispatch interval');
    if(t.informationAccess!==undefined&&(t.informationAccess!=='unavailable'||!this.options.observationLearning))throw new Error('invalid task information availability');
    if(t.purpose!==undefined&&(t.purpose!=='observation-only'||!this.options.observationLearning||this.options.informationLookahead||this.options.informationTiming||t.phase!=='eval'&&!this.options.evidencePersistence||!['always','none',...(this.options.evidencePersistence?['value']:[])].includes(this.informationFor(t)!)))throw new Error('invalid observation-only task contract');
    if(t.evidencePlan!==undefined){const e=t.evidencePlan,x=e?.target;if(!this.options.evidencePersistence||t.purpose!=='observation-only'||t.evidenceFrom||!e||!equal(Object.keys(e).sort(),['context','target'])||typeof e.context!=='string'||!/^[a-zA-Z0-9._/-]{1,96}$/.test(e.context)||!x||!equal(Object.keys(x).sort(),['deadlineAt','id','windowEnd','windowStart'])||typeof x.id!=='string'||!/^[a-zA-Z0-9._-]{1,96}$/.test(x.id)||x.id===t.id||[x.windowStart,x.windowEnd,x.deadlineAt].some(n=>!Number.isSafeInteger(n)||n<0)||x.windowEnd-x.windowStart!==1000||x.deadlineAt<x.windowEnd||x.deadlineAt>x.windowEnd+1000||x.windowStart<=t.windowEnd||x.windowStart-t.windowEnd>this.options.evidencePersistence.maxLagMs)throw Error('invalid evidence target plan');}
    if(t.evidenceFrom!==undefined&&(!this.options.evidencePersistence||t.purpose||t.informationAccess!=='unavailable'||!t.evidenceFrom||!equal(Object.keys(t.evidenceFrom).sort(),['context','taskId'])||typeof t.evidenceFrom.context!=='string'||!/^[a-zA-Z0-9._/-]{1,96}$/.test(t.evidenceFrom.context)||typeof t.evidenceFrom.taskId!=='string'))throw Error('invalid evidence source link');
    if(this.options.evidencePersistence&&t.purpose==='observation-only'&&!t.evidencePlan)throw Error('persistence observation requires a frozen target');
    this.finiteEvidence?.validateTask(t);
    if(isTemporalRule(this.options.acquisitionRule)&&t.phase==='eval'&&t.remainingTasks!>16)throw Error('temporal planning needs at most 16 remaining tasks');
    if(isJointRule(this.options.acquisitionRule)&&t.phase==='eval'&&t.remainingTasks!>16)throw Error('joint planning needs at most 16 remaining tasks');
    if(usesSingleReadPlan(this.options.acquisitionRule)&&t.phase==='eval'&&(!Number.isSafeInteger(t.remainingTasks)||t.remainingTasks!<1||t.remainingTasks!>128||!Number.isSafeInteger(t.windowStart+3000)))throw Error('future-label policy needs a finite evaluation quota');
    if((this.options.acquisitionRule==='forecast-reserve.v1'||isAdaptiveWindow(this.options.acquisitionRule))
      &&t.phase==='eval'&&(!Number.isSafeInteger(t.remainingTasks)||t.remainingTasks!<1||t.remainingTasks!>128))throw Error('forecast reservation requires a finite evaluation quota');
    if(this.options.horizonTraining&&t.phase!=='train')throw Error('paired coverage only applies to training');
    if(this.options.informationLookahead===HORIZON&&t.remainingTasks!>4)throw Error('evidence horizon covers at most four aligned tasks');
    if(this.options.informationLookahead&&(t.phase!=='eval'||!Number.isSafeInteger(t.remainingTasks)||t.remainingTasks!<1||t.remainingTasks!>128||!Number.isSafeInteger(t.windowStart+3000)))throw new Error('learning rollout requires a finite evaluation quota');
  }
  private validateContinuation(t:FileChangeTask,previous?:FileChangeTask){
    if(this.options.pendingReleaseSelection&&(t.phase!=='train'||t.dispatchDelayMs!==500
      ||(this.recoveryRecordIndex??this.entries.length)>=10))
      throw Error('select the release program after ten shared training tasks');
    if(previous&&this.options.signalGuard!==AGE_GUARD&&previous.dispatchDelayMs!==t.dispatchDelayMs)
      throw Error('measurement interval changed within a run');
    if(isAdaptiveWindow(this.options.acquisitionRule)&&t.phase==='eval'&&
      (this.recoveryRecordIndex??this.entries.length)+t.remainingTasks!>128)
      throw Error('adaptive horizon exceeds remaining domain capacity');
    if(!previous&&renews(this.options.informationLookahead)&&t.remainingTasks!==3*this.options.informationBudget!)
      throw Error('renewal requires the declared number of complete episodes');
    if(this.options.horizonTraining&&previous&&t.windowStart!==previous.windowStart+3000)throw Error('paired coverage cadence changed');
    if(previous?.evidencePlan){const e=previous.evidencePlan,{id,windowStart,windowEnd,deadlineAt}=t;if(!equal({id,windowStart,windowEnd,deadlineAt},e.target)||!equal(t.evidenceFrom,{context:e.context,taskId:previous.id})||t.phase!==previous.phase)throw Error('continuation contradicts original evidence target');}
    else if(t.evidenceFrom)throw Error('evidence source must be the immediately previous task');
    if(usesSingleReadPlan(this.options.acquisitionRule)&&previous?.phase==='eval'&&(t.phase!=='eval'||t.remainingTasks!==previous.remainingTasks!-1||t.windowStart!==previous.windowStart+3000))throw Error('future-label quota or cadence changed');
    if((this.options.acquisitionRule==='forecast-reserve.v1'||isAdaptiveWindow(this.options.acquisitionRule))
      &&previous?.phase==='eval'&&(t.phase!=='eval'||t.remainingTasks!==previous.remainingTasks!-1))throw Error('forecast reservation quota changed');
    if(this.options.informationLookahead&&previous&&(t.remainingTasks!==previous.remainingTasks!-1||t.windowStart!==previous.windowStart+3000))throw new Error('learning rollout quota or task cadence changed');
  }
  private mixture(){return this.options.hypotheses==='source-local-mixture.v1';}
  private savedDraw(value:unknown){
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='method,numerator'||(value as {method:unknown}).method!=='crypto-uniform-48')throw new Error('missing original hypothesis draw');
    const n=(value as {numerator:number}).numerator;if(!Number.isSafeInteger(n)||n<0||n>=2**48)throw new Error('invalid original hypothesis draw');return n;
  }
  private previousFileWindow():PreviousFileWindow|null|undefined{
    if(this.options.byteChangeModel!=='lagged-pair.v1')return undefined;
    const previous=(this.recoveryRecords??this.entries).at(-1);
    if(!previous?.applied||!previous.observation||typeof previous.verdict?.goalAchieved!=='boolean')return null;
    return {taskId:previous.task.id,decisionId:previous.decision.id,observedAt:previous.observation.at,
      active:this.options.scopes.some(scope=>previous.verdict!.changed[scope])};
  }
  private choose(t:FileChangeTask,numerator?:number,originalActionDraw?:FileActionRandomization):FileDecisionChoice{
    const continuation=this.finiteEvidence?undefined:this.evidenceContinuation(t),queryStageForecast=this.options.evidenceMarginal&&t.evidencePlan?this.learner.queryStageForecast(t.evidencePlan.context,t.phase):undefined,queryConditional=queryStageForecast?Object.fromEntries(this.options.scopes.map(scope=>[scope,queryStageForecast.scopes[scope].probability])):undefined;
    const trainingPreference=(t.phase==='train'&&this.options.evidenceTraining||continuation?.experiment)?continuation?.queryScope??undefined:undefined;
    const forecast=this.learner.choose(t.windowStart,t.phase,originalActionDraw?.numerator,queryConditional??continuation?.conditionalPredictions,trainingPreference,continuation?.experiment,this.previousFileWindow());
    const horizonTraining=this.options.horizonTraining?priceTraining(this.options.horizonTraining,this.options.scopes,
      this.recoveryRecords??this.entries,forecast.expectedNetValue!):undefined;
    const choice={...forecast,...(horizonTraining?{horizonTraining}:{}),...(queryStageForecast?{queryStageForecast}:{}),...(continuation?{evidenceContinuation:continuation}:{}),...(originalActionDraw?{actionRandomization:originalActionDraw}:{})},hypotheses=this.hypotheses?.predict(t,choice);
    if(horizonTraining?.preferred)return {...choice,...sampleFileAction(this.options.scopes,horizonTraining.preferred,originalActionDraw!.numerator)};
    if(this.horizonProfile){
      const scopes=this.options.scopes;
      const version=this.options.informationLookahead,prefix=this.recoveryRecords??this.entries;
      const live=streams(version)&&version!=='evidence-stream-source.v1'&&version!=='evidence-reliability-source.v1'&&
        version!=='evidence-joint-action-source.v1'&&version!=='evidence-cross-role-source.v1'&&version!=='evidence-marginal-source.v1'&&
        version!=='evidence-joint-filter-source.v1'&&version!=='evidence-contingent-source.v1'&&
        version!=='evidence-contingent-sparse-source.v1'&&version!=='evidence-partition-source.v1';
      const profile=live?streamFromSkill(this.options.skill!,prefix,version,this.fitJoint,this.fitPartition):this.horizonProfile;
      const horizon=renews(version)?renewalState(scopes,profile,prefix,version,this.options.informationBudget!)
        :horizonState(scopes,this.horizonProfile,prefix);
      const renewal=horizon.renewal;
      if(renewal&&jointAction(version)){
        horizon.experiment=planHorizon({...horizon,scopes,changes:this.horizonHistory(),remaining:3-horizon.tick,
          reads:renewal.reads,disableReads:this.informationFor(t)==='none'}).experiment;
      }else if(renewal&&forecastsNextGroup(renewal)&&horizon.tick===2&&this.informationFor(t)==='value'){
        horizon.experiment=planHorizon({...horizon,scopes,changes:this.horizonHistory(),remaining:1,reads:renewal.reads}).experiment;
      }
      const conditionalPredictions=validityForecast(scopes,horizon);
      const predictions=Object.fromEntries(scopes.map(s=>[s,choice.rawPredictions[s]*conditionalPredictions[s]]));
      const expectedNetValue=this.expectedNet(predictions,0);
      const best=horizon.experiment?.preferred??scopes.reduce((a,b)=>expectedNetValue[b]>expectedNetValue[a]?b:a);
      return {...choice,horizon,conditionalPredictions,predictions,expectedNetValue,
        ...sampleFileAction(scopes,best,originalActionDraw!.numerator)};
    }
    if(this.finiteEvidence){
      const source=t.evidenceFrom?this.evidenceSource(t):undefined,receipt=source?source.decision.context.finiteEvidence as ReturnType<FileFinitePolicy['query']>:this.finiteEvidence.query(t,this.informationAllowance()!.remaining,this.finiteClaims?.diagnostics(),this.finiteDiagnosticAllowance());
      const finite=this.finiteEvidence.choice(t,receipt,originalActionDraw!.numerator,source);
      return {...choice,...finite,baseForecast:choice,rawPredictions:Object.fromEntries(this.options.scopes.map(s=>[s,1])),conditionalPredictions:finite.predictions,expectedNetValue:this.expectedNet(finite.predictions,0)};
    }
    const acquisition=this.options.acquisitionRule;
    if(isAdaptiveWindow(acquisition)&&t.phase==='eval'){
      // choose() above has already applied the reset/freeze contract. Read
      // the same world prefix on recovery, before admitting the next label.
      const scopes=this.options.scopes;
      const input={
        scopes,mode:this.modeFor(t),before:t.windowStart,staticArm:choice.actionDistribution!.preferred,
        records:this.learner.windowHistory(),
        ...(this.options.windowTransfer?{windowTransfer:this.options.windowTransfer}:{}),
        remainingTasks:t.remainingTasks!,remainingReads:this.informationAllowance()!.remaining,
      };
      const adaptiveWindow=acquisition===ADAPTIVE_SIGNAL
        ?forecastSignalWindow(input,this.recoveryRecords??this.entries,this.options.signalLearning,t.dispatchDelayMs!,
          this.options.signalPersistence,this.options.signalGuard,this.options.signalAllocation,this.options.signalTrial)
        :forecastAdaptiveWindow(input);
      const predictions=adaptiveWindow.predictions;
      return {...choice,adaptiveWindow,predictions,rawPredictions:predictions,expectedNetValue:this.expectedNet(predictions,0,t.dispatchDelayMs),
        ...sampleFileAction(scopes,adaptiveWindow.preferred,originalActionDraw!.numerator)};
    }
    if(isTemporalRule(acquisition)&&t.phase==='eval'){
      const {predictions,temporalGoal}=temporalForecast(this.options.scopes,this.recoveryRecords??this.entries,
        acquisition,!!this.options.informationLearning,this.options.mode);
      return {...choice,temporalGoal,predictions,expectedNetValue:this.expectedNet(predictions,0),
        ...sampleFileAction(this.options.scopes,temporalGoal.preferred,originalActionDraw!.numerator)};
    }
    if(isJointRule(acquisition)&&t.phase==='eval'){
      const {predictions,jointGoal}=jointForecast(this.options.scopes,this.recoveryRecords??this.entries,
        acquisition,!!this.options.informationLearning);
      return {...choice,jointGoal,predictions,expectedNetValue:this.expectedNet(predictions,0),
        ...sampleFileAction(this.options.scopes,jointGoal.preferred,originalActionDraw!.numerator)};
    }
    if(isSuffixRule(acquisition)&&t.phase==='eval'){
      const scopes=this.options.scopes;
      const predictionsFor=(updates:Record<string,number>)=>Object.fromEntries(scopes.map(s=>
        [s,choice.rawPredictions[s]*(updates[s]??choice.conditionalPredictions![s])]));
      const suffix=suffixDecision(acquisition,scopes,this.recoveryRecords??this.entries,t.remainingTasks!,
        choice.conditionalEvidence!,choice.actionDistribution!.preferred,updates=>{
          const values=this.expectedNet(predictionsFor(updates),0);
          return scopes.reduce((a,b)=>values[b]>values[a]?b:a);
        });
      if(!suffix)return choice;
      const preferred=suffix.applied?suffix.extraPreferred:suffix.protectedPreferred??suffix.referencePreferred;
      const updates=suffix.applied?{[suffix.scope]:suffix.conditional}:{};
      const predictions=predictionsFor(updates);
      return {...choice,suffix,predictions,expectedNetValue:this.expectedNet(predictions,0),
        conditionalPredictions:{...choice.conditionalPredictions,...updates},
        ...sampleFileAction(scopes,preferred,originalActionDraw!.numerator)};
    }
    const rule=acquisition==='responsive-audit.v1'||acquisition==='responsive-lock.v1'?'audited-read.v1':acquisition;
    if(reviewsRead(rule)&&t.phase==='eval'){
      const scopes=this.options.scopes;
      const previous=(this.recoveryRecords??this.entries).at(-1);
      const readReview=reviewRead(rule,previous,choice.conditionalEvidence!,choice.actionDistribution!.preferred,
        (scope,p)=>{
          const values=this.expectedNet({...choice.predictions,[scope]:choice.rawPredictions[scope]*p},0);
          return scopes.reduce((a,b)=>values[b]>values[a]?b:a);
        });
      if(!readReview)return choice;
      if(readReview.reason==='use')return {...choice,readReview};
      // Reuse the original grid cell. Never draw again when changing the
      // decision forecast. Keep the factual posterior for future audits.
      const {scope,shadowP,shadowPreferred}=readReview;
      const predictions={...choice.predictions,[scope]:choice.rawPredictions[scope]*shadowP};
      return {...choice,readReview,predictions,expectedNetValue:this.expectedNet(predictions,0),
        conditionalPredictions:{...choice.conditionalPredictions,[scope]:shadowP},
        ...sampleFileAction(scopes,shadowPreferred,originalActionDraw!.numerator)};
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
  private expectedNet(predictions:Record<string,number>,attempts:number,delay=0){const c=this.contract();return Object.fromEntries(this.options.scopes.map(s=>[s,c.benefit*predictions[s]-c.reasoning-(1000+delay)*c.waitPerMs-c.action-c.verification-c.failedGoal*(1-predictions[s])-attempts*FILE_INFORMATION_COST]));}
  private capture(d:Parameters<FileChangeLearner['capture']>[0]){this.learner.capture(this.mixture()?this.hypotheses!.modelReceipt(d,'source'):d);this.hypotheses?.capture(d);}
  private learnEvidence(r:FileChangeRecord,atomic=true){
    // Single and dual-model updates share the same atomic model boundary.
    // Raw verification and operation facts were committed before this call.
    const source=atomic?this.learner.snapshot():undefined,local=atomic?this.hypotheses?.snapshot():undefined,finite=atomic?this.finiteEvidence?.snapshot():undefined;
    try{this.learner.learn(this.mixture()?this.hypotheses!.sourceRecord(r):r);this.hypotheses?.learn(r);this.learnEvidencePair(r);if(this.finiteEvidence)this.finiteEvidence.observe({config:this.config(),records:[this.evidenceSource(r.task),r],operations:this.operations.snapshot()});}
    catch(error){if(source)this.learner.restore(source);if(local)this.hypotheses!.restore(local);if(finite)this.finiteEvidence!.rollback(finite);throw error;}
  }
  private decisionContext(t:FileChangeTask,baseline:FileInventory,choice:FileDecisionChoice,legacyAdaptive=false,lockedDraw?:FileActionRandomization){
    const contract=this.contract(),allowance=this.informationAllowance(),available=t.informationAccess!=='unavailable'&&this.options.information!==undefined&&(allowance?.remaining??1)>0;
    return {...(this.options.inspectionCache?{inspectionCache:structuredClone(this.options.inspectionCache)}:{}),metric:contract.version,predictionTarget:choice.queryStageForecast||choice.finiteEvidence&&t.evidencePlan?'inspected-revision-changed-and-config-valid':contract.predictionTarget,phase:t.phase,mode:this.modeFor(t),
      ...(t.evidencePlan?{evidencePlan:structuredClone(t.evidencePlan)}:{}),...(t.evidenceFrom?{evidenceFrom:{...t.evidenceFrom}}:{}),...(choice.evidenceContinuation?{evidenceContinuation:structuredClone(choice.evidenceContinuation)}:{}),...(choice.queryStageForecast?{queryStageForecast:structuredClone(choice.queryStageForecast)}:{}),
      ...(choice.finiteEvidence?{finiteEvidence:structuredClone(choice.finiteEvidence),...(choice.finiteSource?{finiteSource:choice.finiteSource}:{})}:{}),
      ...(t.purpose?{purpose:t.purpose,measurementOnly:true}:{}),...(t.informationAccess?{informationAccess:t.informationAccess}:{}),
      windowStart:t.windowStart,windowEnd:t.windowEnd,deadlineAt:t.deadlineAt,
      ...(t.dispatchDelayMs===undefined?{}:{dispatchDelayMs:t.dispatchDelayMs}),
      baselineDigests:Object.fromEntries(this.options.scopes.map(s=>[s,fileDigest(baseline[s])])),
      ...(choice.finiteEvidence?{predictionComposition:'finite-world-direct.v1',baseForecast:choice.baseForecast,rawPredictions:choice.rawPredictions,conditionalPredictions:choice.conditionalPredictions,expectedNetValue:choice.expectedNetValue}:this.mixture()?{predictionComposition:'equal-source-local-advice.v1',expectedNetValue:choice.expectedNetValue}:{rawPredictions:choice.rawPredictions,
        ...(choice.conditionalPredictions?{conditionalPredictions:choice.conditionalPredictions,expectedNetValue:choice.expectedNetValue}:{}),
        ...(choice.windowForecast?{worldForecastTarget:'baseline-change-given-file-task',windowForecast:choice.windowForecast,parameterAt:choice.parameterAt}:{})}),
      ...(this.dispatchFor(t)?{dispatchPolicy:this.dispatchFor(t),opportunityMetric:'missed-file-change.v1'}:{}),
      ...(this.informationFor(t)!==undefined?{informationPolicy:this.informationFor(t)}:{}),
      ...(usesSingleReadPlan(this.options.acquisitionRule)&&t.phase==='eval'?{acquisitionRule:this.options.acquisitionRule,remainingTasks:t.remainingTasks!,nextTaskAt:t.remainingTasks!>1?t.windowStart+3000:null}:{}),
      ...(this.options.acquisitionRule==='forecast-reserve.v1'&&t.phase==='eval'?{acquisitionRule:this.options.acquisitionRule,remainingTasks:t.remainingTasks!}:{}),
      ...(choice.adaptiveWindow?{adaptiveWindow:choice.adaptiveWindow,predictionComposition:choice.adaptiveWindow.version,
        acquisitionRule:choice.adaptiveWindow.version,remainingTasks:t.remainingTasks!,expectedNetValue:choice.expectedNetValue}:{}),
      ...(choice.adaptiveWindow&&this.options.signalTrial?{signalTrial:this.options.signalTrial}:{}),
      ...(choice.adaptiveWindow&&this.options.signalAllocation?{signalAllocation:this.options.signalAllocation}:{}),
      ...(precommits(this.options.informationLookahead)?{lockedActionDraw:readFileActionDraw(lockedDraw,this.actionEntropyIdentity(),'action')}:{}),
      ...(choice.horizonTraining?{horizonTraining:choice.horizonTraining}:{}),
      ...(choice.horizon?{horizon:structuredClone(choice.horizon),predictionComposition:choice.horizon.renewal?'renewed-episode-marginal.v1':'fitted-episode-marginal.v1'}:{}),
      ...(this.options.informationLookahead?{informationLookahead:this.options.informationLookahead,remainingTasks:t.remainingTasks!,nextTaskAt:t.windowStart+3000}:{}),
      ...(allowance?{informationAllowance:allowance}:{}),
      ...(this.options.informationDiagnostics?{informationDiagnostics:this.options.informationDiagnostics}:{}),
      ...(!this.isEvidenceTraining(t)&&this.options.feedbackAblation?{feedbackAblation:this.options.feedbackAblation}:{}),
      ...(this.options.informationTiming?{informationTiming:this.options.informationTiming}:{}),
      ...(this.options.informationEntropy?{informationEntropy:this.entropyIdentity()}:{}),
      ...(this.options.finiteBinding?{finiteBinding:structuredClone(this.options.finiteBinding),policyDefinitionHash:this.options.finiteBinding.programDigest}:{}),
      ...(this.revisionFor(t)?{policyDefinitionHash:this.revisionFor(t)!.definitionHash}:{}),
      ...(this.options.skill?{skill:this.skillBinding()}:{}),
      ...(this.options.conditionalMemory?{conditionalMemory:{...this.options.conditionalMemory},
        ...(choice.horizon?{}:{conditionalEvidence:choice.conditionalEvidence})}:{}),
      ...(choice.adaptiveRegime?{adaptiveRegime:structuredClone(choice.adaptiveRegime)}:{}),
      ...(this.options.mode==='adaptive'&&this.options.objective==='valid-config'&&!legacyAdaptive
        ? {adaptiveConditionalUpdate:'verified-change.v1'} : {}),
      ...(choice.temporalGoal?{predictionComposition:'temporal-goal-direct.v1',temporalGoal:choice.temporalGoal}:{}),
      ...(choice.jointGoal?{predictionComposition:'joint-goal-direct.v1',jointGoal:choice.jointGoal}:{}),
      ...(choice.readReview?{readReview:choice.readReview}:{}),
      ...(choice.suffix?{suffix:choice.suffix}:{}),
      ...(this.options.evidenceMarginal?{evidenceMarginal:this.options.evidenceMarginal}:{}),...(!this.isEvidenceTraining(t)&&this.options.evidenceIntervention?{evidenceIntervention:{...this.options.evidenceIntervention}}:{}),...(!this.isEvidenceTraining(t)&&this.options.evidenceReview?{evidenceReview:this.options.evidenceReview}:{}),...(!this.isEvidenceTraining(t)&&this.options.evidenceResponse?{evidenceResponse:this.options.evidenceResponse}:{}),...(this.options.evidenceTraining?{evidenceTraining:this.options.evidenceTraining}:{}),...(this.options.evidencePersistence?{evidencePersistence:{...this.options.evidencePersistence}}:{}),...(this.options.observationLearning?{observationLearning:this.options.observationLearning}:{}),...(!this.isEvidenceTraining(t)&&this.options.informationLearning?{informationLearning:this.options.informationLearning}:{}),
      ...(this.options.actionSampling?{actionSampling:this.options.actionSampling,actionDistribution:choice.actionDistribution,actionRandomization:choice.actionRandomization,...(this.options.actionEntropy?{actionEntropy:this.actionEntropyIdentity()}:{})}:{}),
      ...(choice.hypotheses?{hypotheses:choice.hypotheses}:{}),
      resourceBudget:{unit:FILE_CHANGE_CONTRACT.unit,total:(t.purpose==='observation-only'?0.7:FILE_CHANGE_CONTRACT.maxTaskCredits)+(t.dispatchDelayMs??0)*FILE_CHANGE_CONTRACT.waitPerMs+(available?FILE_INFORMATION_COST:0)+(this.options.resultQueryLimit??0)*FILE_CHANGE_CONTRACT.verification,modelTokens:0,actionAttempts:t.purpose==='observation-only'?0:1,
        ...(this.options.information!==undefined?{informationAttempts:available?1:0}:{}),...(this.options.resultQueryLimit?{resultQueries:this.options.resultQueryLimit}:{})}};
  }
  private pairForecast(prior:FileChangeRecord['decision']){
    if(!this.options.byteChangeModel)return undefined;
    const forecast=prior.context.windowForecast as {joint?:ScopePairForecast|LaggedPairForecast}|undefined;
    if(forecast?.joint?.version!==this.options.byteChangeModel)throw Error('missing original joint prediction');
    return forecast.joint;
  }
  private prefixBefore(r:FileChangeRecord){
    const history=this.recoveryRecords??this.entries;
    const i=history.findIndex(item=>item.task.id===r.task.id);
    return i<0?history:history.slice(0,i);
  }
  private pairPosition(prefix:readonly FileChangeRecord[]){
    return pairPosition(prefix,r=>!!r.information&&!!this.operations.get(r.information.operationId)?.attempts.length);
  }
  private signalTrialIndex(r:FileChangeRecord){
    return this.prefixBefore(r).filter(row=>row.task.phase==='eval').length;
  }
  private needsInformationDraw(r:FileChangeRecord){
    const task=r.task, policy=this.informationFor(task);
    if(policy==='randomized'||this.options.informationTiming||task.evidencePlan&&task.phase==='eval'&&(this.options.evidenceReview||this.options.evidenceIntervention))return true;
    if(task.phase!=='eval'||policy!=='value')return false;
    if(this.options.signalTrial){
      const prior=r.priorDecision??r.decision;
      return needsTrialDraw(this.options.signalTrial,this.signalTrialIndex(r),prior.context.adaptiveWindow as SignalWindow);
    }
    if(this.options.acquisitionRule==='audit-lottery.v1'||isAuditLogger(this.options.acquisitionRule)){
      const prior=r.priorDecision??r.decision;
      const allowance=prior.context.informationAllowance as ReturnType<FileChangeDomain['informationAllowance']>;
      return !!allowance&&allowance.remaining>0&&supportedAudit(this.prefixBefore(r),task.remainingTasks!,this.options.acquisitionRule);
    }
    if(this.options.acquisitionRule!=='paired-random.v1')return false;
    const prior=r.priorDecision??r.decision;
    const allowance=prior.context.informationAllowance as ReturnType<FileChangeDomain['informationAllowance']>;
    return !!allowance && allowance.remaining>0 && this.pairPosition(this.prefixBefore(r)).slot===1;
  }
  private informationDraw(r:FileChangeRecord,numerator?:number){
    if(!this.needsInformationDraw(r))return undefined;
    // Recovery always consumes the original receipt, even with a host RNG.
    const identity=this.entropyIdentity();
    const saved=numerator===undefined?r.information?.decision.context.randomization:
      {...(identity??{method:'crypto-uniform-48'}),numerator};
    if(!saved||typeof saved!=='object'||Array.isArray(saved)||Object.keys(saved).sort().join(',')!==(identity?'method,numerator,sourceId':'method,numerator')
      ||(saved as Record<string,unknown>).method!==(identity?.method??'crypto-uniform-48')||identity&&(saved as Record<string,unknown>).sourceId!==identity.sourceId||!Number.isSafeInteger((saved as Record<string,unknown>).numerator)
      ||Number((saved as Record<string,unknown>).numerator)<0||Number((saved as Record<string,unknown>).numerator)>=2**48)throw new Error('invalid original information randomization');
    return saved as {method:'crypto-uniform-48'|'host-uniform-48.v1';numerator:number;sourceId?:string};
  }
  private informationInput(r:FileChangeRecord,numerator?:number,freshTrialDraw?:()=>number):CounterfactualDecisionInput{
    const policy=this.informationFor(r.task)!,d=r.priorDecision??r.decision,allowance=d.context.informationAllowance as ReturnType<FileChangeDomain['informationAllowance']>;
    let randomization=freshTrialDraw?undefined:this.informationDraw(r,numerator);
    if(isAdaptiveWindow(this.options.acquisitionRule)&&r.task.phase==='eval'){
      const window=d.context.adaptiveWindow as AdaptiveWindow|SignalWindow;
      if(!allowance||window.version!==this.options.acquisitionRule||window.remainingReads!==allowance.remaining||window.remainingTasks!==r.task.remainingTasks)
        throw Error('adaptive read quota differs from its parent decision');
      const trial=this.options.signalTrial?{version:this.options.signalTrial,index:this.signalTrialIndex(r),draw:freshTrialDraw?()=>{
        if(randomization)throw Error('duplicate query trial draw');
        randomization=this.informationDraw(r,freshTrialDraw());
        if(!randomization)throw Error('unexpected query trial draw');
        return randomization.numerator;
      }:randomization?.numerator}:undefined;
      const plan=window.version===ADAPTIVE_SIGNAL?planSignalRead(this.options.scopes,window,policy==='value',d.id,trial)
        :planAdaptiveRead(this.options.scopes,window,policy==='value',d.id);
      return {
        nodeId:r.task.id,taskType:'file-information-choice',chosenModel:plan.selected,candidates:plan.candidates,
        policyVersion:'file-byte-change-information.v1/'+policy+'/joint-pair.v1/'+window.version+'/'+d.policyVersion,
        predictions:plan.predictions,behaviorProbabilities:plan.probabilities,budget:{...d.budget},
        context:{parentDecisionId:d.id,priorPredictions:d.predictions,windowPlan:plan.windowPlan,
          ...(randomization?{randomization}:{}),
          metric:FILE_CHANGE_CONTRACT.version,observationTarget:'byte-difference-from-frozen-baseline',
          predictedGain:plan.predictedGain,quotedCost:FILE_INFORMATION_COST,unit:FILE_CHANGE_CONTRACT.unit,
          resourceBudget:d.context.resourceBudget,informationAllowance:allowance,
          assumption:window.version===ADAPTIVE_SIGNAL&&window.hull?.decision
            ?'two fixed-delay tasks, shared successor rules, verified terminal feedback, regret over skip and approved reads under renewal and transition forecasts'
            :window.version===ADAPTIVE_SIGNAL&&window.pairedSource
            ?'two fixed-delay tasks with timely verified outcomes, shared successor rules, minimum worst regret across two current forecasts'
            :window.version===ADAPTIVE_SIGNAL&&window.releaseVersion===FORECAST_RELEASE_TRIAL
            ?'two fixed-delay tasks, verified complete feedback, successor re-solves model guard, paid timing mixture, no tail credit'
            :window.version===ADAPTIVE_SIGNAL&&window.guard?.version===AGE_GUARD
            ?'stable agreement per source and scheduled delay bucket, frozen terminal forecast and reserve, charged scheduled audits'
            :window.version===ADAPTIVE_SIGNAL&&window.guard
            ?'fixed independent source hazards, shared posterior-mean continuation, two branching tasks then fixed dates, timely full feedback'
            :window.version===ADAPTIVE_SIGNAL
            ?'independent source signals conditional on terminal change, timely full feedback, two branching tasks then fixed dates without further labels'
            :'stable bytes through verification, timely full feedback, four branching tasks then fixed dates without further labels'},
      };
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
    const rollout=this.horizonProfile
      ?horizonChoice(d,this.horizonHistory(),allowance!.remaining,policy)
      :this.options.informationLookahead==='locked-successor.v1'
      ?chooseLockedSuccessor(d,this.learner.windowHistory(),r.task.remainingTasks!,allowance!.remaining,policy)
      :this.options.informationLookahead?chooseFileLookahead({predictions:d.predictions as Record<string,number>,probabilities:d.behaviorProbabilities!,
      change:d.context.rawPredictions as Record<string,number>,acceptance:d.context.conditionalPredictions as Record<string,number>,baselineAccepted:Object.fromEntries(this.options.scopes.map(s=>[s,acceptsFileConfiguration(r.baseline[s])])),
      cost:FILE_INFORMATION_COST,mode:policy,horizon:2,...(this.options.evidenceMarginal?{evidenceMarginal:this.options.evidenceMarginal}:{}),...(this.options.evidenceIntervention?{evidenceIntervention:{...this.options.evidenceIntervention}}:{}),...(this.options.evidenceReview?{evidenceReview:this.options.evidenceReview}:{}),...(this.options.evidenceResponse?{evidenceResponse:this.options.evidenceResponse}:{}),...(this.options.evidenceTraining?{evidenceTraining:this.options.evidenceTraining}:{}),...(this.options.evidencePersistence?{evidencePersistence:{...this.options.evidencePersistence}}:{}),...(this.options.observationLearning?{observationLearning:this.options.observationLearning}:{}),...(!this.isEvidenceTraining(r.task)&&this.options.informationLearning?{informationLearning:this.options.informationLearning}:{}),...(this.options.actionSampling?{actionSampling:this.options.actionSampling}:{}),...(this.options.informationTiming?{informationTiming:this.options.informationTiming}:{}),remainingTasks:r.task.remainingTasks!,...(allowance?{informationRemaining:allowance.remaining}:{}),...(this.options.informationDiagnostics?{evidenceDiagnostics:true}:{}),...(randomization?{draw:randomization.numerator/2**48}:{})},
      r.task.remainingTasks===1||allowance?.remaining===0?()=>{throw new Error('terminal or exhausted task cannot project further acquisition');}:this.learner.informationProjector(r.task,d,r.task.windowStart+3000)):undefined;
    const disabled=usesSingleReadPlan(this.options.acquisitionRule)&&r.task.phase==='eval'&&policy==='none';
    const exhausted=allowance?.remaining===0||disabled?{selected:'none',predictions:{none:this.options.scopes.reduce((n,s)=>n+d.predictions[s]!*d.behaviorProbabilities![s],0)},predictedGain:{none:0},probabilities:{none:1}}:undefined;
    const dispatchPolicy=this.dispatchFor(r.task);
    const optional=dispatchPolicy?chooseOptionalInformation(d.predictions as Record<string,number>,d.behaviorProbabilities!,
      this.pairForecast(d) as ScopePairForecast,dispatchPolicy,policy,randomization?randomization.numerator/2**48:undefined,!!exhausted):undefined;
    const delayed=locksCurrentAction(this.options.acquisitionRule)&&r.task.phase==='eval'&&!exhausted&&(policy==='value'||policy==='always')
      ?this.options.acquisitionRule==='neglected-evidence.v1'||reviewsRead(this.options.acquisitionRule)
        ?chooseNeglectedEvidence(d,this.learner.windowHistory(),r.task.remainingTasks!,policy,this.prefixBefore(r))
      :this.options.acquisitionRule==='four-successor-evidence.v1'
        ?chooseMultiWindowEvidence(d,this.learner.windowHistory(),r.task.remainingTasks!,policy)
        :chooseFutureLabel({predictions:d.predictions as Record<string,number>,probabilities:d.behaviorProbabilities!,
         change:d.context.rawPredictions as Record<string,number>,acceptance:d.context.conditionalPredictions as Record<string,number>,
         baselineAccepted:Object.fromEntries(this.options.scopes.map(s=>[s,acceptsFileConfiguration(r.baseline[s])])),
         remainingTasks:r.task.remainingTasks!,mode:policy},
         this.learner.informationProjector(r.task,d,r.task.windowStart+3000,'full-label-learning')):undefined;
    const temporal=isTemporalRule(this.options.acquisitionRule)&&r.task.phase==='eval'&&!exhausted&&policy==='value'
      ?planTemporal(d,r.task.remainingTasks!,this.options.acquisitionRule,!!this.options.informationLearning):undefined;
    const joint=isJointRule(this.options.acquisitionRule)&&r.task.phase==='eval'&&!exhausted&&policy==='value'
      ?planJoint(d,r.task.remainingTasks!,this.options.acquisitionRule,!!this.options.informationLearning):undefined;
    const stopping=isStoppingRule(this.options.acquisitionRule)&&r.task.phase==='eval'&&!exhausted&&policy==='value'
      ?chooseStoppingInspection(d,this.learner.windowHistory(),r.task.remainingTasks!,this.options.acquisitionRule)
      :undefined;
    const audit=isAuditRule(this.options.acquisitionRule)&&r.task.phase==='eval'&&!exhausted&&policy==='value'
      ?chooseAudit(d,this.prefixBefore(r),r.task.remainingTasks!,this.options.acquisitionRule,randomization?.numerator):undefined;
    const reference=!audit&&isReferenceRule(this.options.acquisitionRule)&&r.task.phase==='eval'&&!exhausted&&policy==='value'
      ?chooseReferenceInspection(d,this.learner.windowHistory(),r.task.remainingTasks!,this.options.acquisitionRule,
        this.prefixBefore(r).find(x=>x.applied&&x.verdict?.conditionalEligible&&x.verdict.status==='goal-not-achieved'&&x.verdict.goalAchieved===false)?.decision.id??null)
      :undefined;
    const choice=temporal??joint??audit??reference??stopping??delayed??optional??rollout??exhausted??(this.mixture()?chooseHypothesisInformation(d.context.hypotheses as unknown as FileHypothesisPredictions,policy,FILE_INFORMATION_COST,randomization?randomization.numerator/2**48:undefined)
      :chooseFileInformation(d.predictions as Record<string,number>,policy,FILE_INFORMATION_COST,randomization?randomization.numerator/2**48:undefined,this.options.actionSampling,this.options.actionSampling?d.behaviorProbabilities!:undefined,this.pairForecast(d)));
    let selection:ReturnType<typeof chooseVerifiedAcquisition | typeof choosePreviousQuietRead>|undefined;
    let reserved:ReturnType<typeof chooseReservedInspection>|undefined;
    let paired:ReturnType<typeof choosePairedRead>|undefined;
    const rule=this.options.acquisitionRule;
    if(rule==='forecast-reserve.v1'){
      if(r.task.phase==='eval'&&policy==='value'&&!exhausted)
        reserved=chooseReservedInspection(this.prefixBefore(r),r.task.remainingTasks!,allowance!.remaining,choice.predictedGain,this.modeFor(r.task));
    }else if(isPairedRead(rule)&&r.task.phase==='eval'&&policy!=='none'&&!exhausted){
      const prefix=this.prefixBefore(r),position=this.pairPosition(prefix);
      if(policy==='value'){
        paired=choosePairedRead(rule,this.pairForecast(d) as ScopePairForecast,prefix,this.modeFor(r.task),position,d.at,randomization?.numerator);
      }else if(position.alreadySpent){
        paired={rule,...position,reservationValue:null,selected:'none'};
      }
    }else if(rule&&!usesSingleReadPlan(rule)&&!isPairedRead(rule)&&policy==='value'&&!exhausted){
      const prefix=this.prefixBefore(r);
      selection=rule==='previous-quiet-read.v1'
        ?choosePreviousQuietRead(this.options.scopes,prefix.at(-1),d.at)
        :chooseVerifiedAcquisition(this.options.scopes,prefix,d.at,this.modeFor(r.task));
    }
    const selected=reserved?.selected??paired?.selected??selection?.selected??choice.selected;
    const probabilities=paired?.randomRead?Object.fromEntries(Object.keys(choice.predictions).map(key=>[key,key==='none'||key===paired.randomRead?0.5:0])):(paired||selection||reserved)?Object.fromEntries(Object.keys(choice.predictions).map(key=>[key,Number(key===selected)])):choice.probabilities;
    return {nodeId:r.task.id,taskType:'file-information-choice',chosenModel:selected,candidates:Object.keys(choice.predictions),
      policyVersion:`${this.nativeInspection()?'file-byte-change-information.v1':'file-information.v1'}/${policy}${dispatchPolicy?'/optional-file-dispatch.v1/'+dispatchPolicy:''}${this.options.byteChangeModel?'/'+this.options.byteChangeModel:''}${this.options.acquisitionRule?'/'+this.options.acquisitionRule:''}${auditVersionSuffix(this.options.acquisitionRule)}${marginVersion(this.options.acquisitionRule)}${this.revisionFor(r.task)?`/${this.revisionFor(r.task)!.id}`:''}${this.mixture()?'/source-local-mixture.v1':''}${this.options.informationLookahead?`/${this.options.informationLookahead}`:''}${allowance?`/query-budget.${allowance.limit}`:''}${this.options.informationDiagnostics?`/${this.options.informationDiagnostics}`:''}${!this.isEvidenceTraining(r.task)&&this.options.feedbackAblation?`/${this.options.feedbackAblation}`:''}${this.options.informationTiming?`/${this.options.informationTiming}`:''}${this.options.informationEntropy?`/entropy.${this.options.informationEntropy.sourceId}`:''}${this.options.horizonTraining?'/'+this.options.horizonTraining:''}${this.options.conditionalMemory?`/${this.options.conditionalMemory.version}/half-life.${this.options.conditionalMemory.halfLifeTasks}`:''}${this.options.evidenceTraining?`/${this.options.evidenceTraining}`:''}${this.options.evidencePersistence?`/${this.options.evidencePersistence.version}/lag.${this.options.evidencePersistence.maxLagMs}/minimum.${this.options.evidencePersistence.minimumPairs}`:''}${this.options.observationLearning?`/${this.options.observationLearning}`:''}${!this.isEvidenceTraining(r.task)&&this.options.informationLearning?`/${this.options.informationLearning}`:''}${this.options.actionSampling?`/${this.options.actionSampling}`:''}${this.options.actionEntropy?`/action-entropy.${this.options.actionEntropy.sourceId}`:''}`,predictions:choice.predictions,behaviorProbabilities:probabilities,budget:{...d.budget},
      context:{...(dispatchPolicy?{dispatchPolicy,opportunityMetric:'missed-file-change.v1'}:{}),...(selection?{verifiedAcquisition:selection}:{}),...(paired?{pairedRead:paired}:{}),...(this.nativeInspection()?{metric:FILE_CHANGE_CONTRACT.version,observationTarget:'byte-difference-from-frozen-baseline'}:{}),parentDecisionId:d.id,priorPredictions:d.predictions,predictedGain:choice.predictedGain,quotedCost:FILE_INFORMATION_COST,
        unit:'work-credit',assumption:delayed?'locked action law, independent file outcomes, timely verification, same informed next-task forecasts for both policies':this.options.byteChangeModel?'two-scope joint posterior from complete past windows; exact current revision; one-step value':rollout?(allowance?'bounded learning rollout; fixed on-time verification and future cadence; budget-feasible myopic terminal policy; predictions are not verified returns':'bounded learning rollout; fixed on-time verification and future cadence; no-query terminal continuation; predictions are not verified returns'):this.mixture()?'independent marginal Bernoulli candidates, exact revision, equal advice mixture, one-step value only':'independent Bernoulli candidates, exact current revision, epsilon=0.1 downstream',resourceBudget:d.context.resourceBudget,...(allowance?{informationAllowance:allowance}:{}),
        ...(temporal?{temporalPlan:temporal.plan,assumption:respondsToMargin(rule)
          ?'responsive action, independent latent classes, stable measurements, greedy continuation, one read'
          :isMarginRule(rule)
          ?'locked action, independent latent classes, stable verified measurements, no further reads'
          :'archive' in temporal.plan
          ?'archived paired replay, fixed current action, exogenous revisions, complete labels, no further reads'
          :'fixed current action, per-file successor model, stable timely labels, one successor only'}:
          d.context.temporalGoal?{assumption:'temporal forecasts, no read available under this policy or allowance'}:{}),
        ...(joint?{jointPlan:joint.plan,assumption:'stationary paired goals, timely verification and stable revisions, shared decision quote, one read'}:
          d.context.jointGoal?{assumption:'stationary paired goals, no read available under this policy or allowance'}:{}),
        ...(stopping?isResponsiveRead(rule)?{
          stopping:{...stopping.plan,consumer:this.options.informationLearning??stopping.plan.consumer},
          assumption:'common audited policy quote, independent tracking forecasts, stable revisions, timely verification, no further reads after purchase'
        }:{stopping:stopping.plan,assumption:'one inspection, responsive action, independent switching scopes, rolling change rates and timely verification'}:{}),
        ...(audit?{auditOffer:audit.plan,assumption:isAuditLogger(rule)?'single stopping time, frozen target, shared action draws, stable revisions, timely verification'
          :rule==='audit-lottery.v1'?'single read, pre-action audit hazard, stable revisions, shared action draw, timely verification'
          :'verified paired redirect gain, independent future offers sampled from training cells, no return bound'}:{}),
        ...(reference?{referencePlan:reference.plan,assumption:isViabilityRule(rule)
          ?'reference-only quote; last four decisions after a verified rescue, timely exogenous revisions and shared action draws'
          :isSuffixRule(rule)
          ?'reference-only quote; extra feedback restricted to last two decisions after a verified rescue'
          :this.options.conditionalMemory?.version==='tracking-task-evidence.v1'
          ?'preferred scope only, stable timely revisions, action-coupled feedback and independent tracking forecasts'
          :'preferred scope only, stable timely revisions, action-coupled feedback and independent switching scopes'}:{}),
        ...(delayed?{futureLabel:delayed.plan}:{}),
        ...(delayed?.plan.version==='neglected-evidence.v1'?{assumption:'locked current law, independent tracking forecasts, timely verification, compare buying now with one conditional opportunity at the next task'}:{}),
        ...(delayed?.plan.version==='four-successor-evidence.v1'?{assumption:'locked current law, independent switching scopes, rolling change rates, timely verification, no further reads in either continuation'}:{}),
        ...(this.horizonProfile?{assumption:synergyRead(this.options.informationLookahead)
          ?'delayed parity, complementary targets, fresh timely future windows, one peer read per group'
          :this.options.informationLookahead==='evidence-partition-reserve.v1'
          ?'signed partition, up to 1/2 inspection dropout in planning, fee and grant lost on dropout, locked action, one peer read per group'
          :partitionRead(this.options.informationLookahead)
          ?'signed partition, 1/16 copy error, locked action draw, one optional peer read per three windows'
          :contingentRead(this.options.informationLookahead)
          ?'joint filter, locked action draw, inspect only the other role before outcomes, one read per three windows'
          :jointFilter(this.options.informationLookahead)
          ?'joint posterior for two signed relations across groups, independent 0.05 resets, latent revision validity, three-window action and read'
          :marginalRole(this.options.informationLookahead)
          ?'lagged role evidence, latent validity even without change, joint three-window marginalization, optional read'
          :crossRole(this.options.informationLookahead)
          ?'lagged role evidence, hidden parents neutral, conditionally independent current labels, joint action and optional read'
          :jointAction(this.options.informationLookahead)
          ?'joint preference and optional read, locked before observation, three tasks, persistent reliability'
          :reliabilityModel(this.options.informationLookahead)
          ?'independent roles, persistent reliability in 0.65/0.8/0.95, signed pair reset 0.05, one read per three tasks'
          :this.options.informationLookahead==='evidence-stream-joint.v1'
          ?'independent roles, fixed reliability 0.95, signed pair reset 0.05, one read per three tasks'
          :streams(this.options.informationLookahead)
          ?'three-window groups, at most one read, one independent or signed pair model per role, 0.05 reset between fitted groups'
          :this.options.informationLookahead==='evidence-renewal-duration.v1'
          ?'three-window groups, one read per group, independent roles, verified revisions, persistent switch rate per role with uniform prior over 0.01, 0.05, 0.25'
          :renews(this.options.informationLookahead)?'three-window groups, one read per group, independent roles, verified revisions, total switching probability 0.05 unless frozen':'four-window training episodes, independent roles and change indicators, timely verified revisions, one optional inspection, locked current action'}:{}),
        ...(this.options.informationLookahead==='locked-successor.v1'?{assumption:'precommitted current action, independent byte changes, joint validity, timely matching revisions, next action only, no continuation inspection'}:{}),
        ...(reserved?{inspectionReserve:reserved}:{}),...(rollout?{learningRollout:{...rollout.plan,nextTaskAt:r.task.windowStart+3000,learningAt:r.task.windowEnd}}:{}),...(randomization?{randomization}:{})}};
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
    let responseLaw:Record<string,number>|undefined;
    if(o&&prior.context.adaptiveWindow){
      const query=r.information!.decision,plan=query.context.windowPlan as ReturnType<typeof planAdaptiveRead|typeof planSignalRead>['windowPlan'];
      if(query.chosenModel!==plan.selected||plan.version!==this.options.acquisitionRule)throw Error('adaptive read selection mismatch');
      Object.assign(predictions,plan.version===ADAPTIVE_SIGNAL
        ?signalResponse(plan,o.scope,o.qualifies):respondToAdaptiveRead(plan,o.scope,o.qualifies));
      if(plan.version===ADAPTIVE_SIGNAL&&this.options.signalPersistence){
        const branch=plan.options.find(row=>row.probe===o.scope)!.responses[Number(o.qualifies)];
        responseLaw=fileActionDistribution(this.options.scopes,branch.action).probabilities;
      }
    }else if(o&&prior.context.jointGoal)Object.assign(predictions,conditionJointGoal(this.options.scopes,prior.context.jointGoal as JointGoal,o.scope,o.qualifies));
    else if(o)Object.assign(predictions,conditionFileInspection(predictions,o.scope,o.qualifies,this.pairForecast(prior)));
    if(o&&jointFilter(this.options.informationLookahead)&&o.bytes!==r.baseline[o.scope]){
      // An unchanged file reveals no latent validity. When a new revision is
      // inspected, use the frozen joint law for the peer's action forecast.
      // The original forecast, locked action and future evidence stay separate.
      const renewal=(prior.context.horizon as HorizonState).renewal!;
      const peer=this.options.scopes.find(s=>s!==o.scope)!;
      const p=renewal.source[o.scope],both=renewal.both!;
      const conditional=o.qualifies?both/p:(renewal.source[peer]-both)/(1-p);
      predictions[peer]=(prior.context.rawPredictions as Record<string,number>)[peer]*conditional;
    }
    if(o&&this.options.informationLookahead==='locked-successor.v1'&&fileDigest(o.bytes)!==fileDigest(r.baseline[o.scope]))
      Object.assign(predictions,conditionedPeer(prior,o.scope,o.qualifies));
    const actionRandomization=precommits(this.options.informationLookahead)
      ?readFileActionDraw(prior.context.lockedActionDraw,this.actionEntropyIdentity(),'action')
      :this.options.actionSampling?originalActionDraw??readFileActionDraw(r.decision.context.actionRandomization,this.actionEntropyIdentity(),'action'):undefined;
    const observedChoice=!!o && this.dispatchFor(r.task)==='observed-value';
    const guard=(prior.context.adaptiveWindow as SignalWindow|undefined)?.guard;
    const audit=!!o&&guard?.version===AGE_GUARD&&guard.reason==='scheduled-audit';
    const locked=audit||(precommits(this.options.informationLookahead)||isTemporalRule(this.options.acquisitionRule)&&!respondsToMargin(this.options.acquisitionRule)||locksCurrentAction(this.options.acquisitionRule)||this.options.acquisitionRule==='responsive-lock.v1'||this.options.acquisitionRule==='joint-lock.v1')&&r.task.phase==='eval';
    if(locked&&!prior.behaviorProbabilities)throw Error('future-label action law unavailable');
    const choice=observedChoice?observedFileChoice(this.options.scopes,predictions):
      this.learner.chooseAfterInformation(predictions,!o||locked?prior.behaviorProbabilities??undefined:responseLaw,actionRandomization?.numerator);
    // The provisional choice used a different random draw. Replay the frozen
    // prior law on the action draw before writing the final decision.
    let response;
    if(o&&(isAdaptiveWindow(this.options.acquisitionRule)||isTemporalRule(this.options.acquisitionRule)||isResponsiveRead(this.options.acquisitionRule)||isJointRule(this.options.acquisitionRule))){
      if(!prior.behaviorProbabilities||!actionRandomization)throw Error('missing responsive action reference');
      const ref=sampleFileAction(this.options.scopes,o.scope,actionRandomization.numerator,prior.behaviorProbabilities);
      response={version:'same-draw-response.v1',priorId:prior.id,reference:ref.chosen,
        redirected:ref.chosen!==choice.chosen,inspected:o.scope};
    }
    let referenceAction;
    if(o&&isReferenceRule(this.options.acquisitionRule)){
      const law=prior.behaviorProbabilities;
      if(!law||!actionRandomization)throw Error('missing reference action evidence');
      const ref=sampleFileAction(this.options.scopes,o.scope,actionRandomization.numerator,law);
      if(ref.actionDistribution.preferred!==o.scope||
         (choice.chosen!==ref.chosen&&(o.scope!==ref.chosen||o.qualifies)))
        throw Error('inspection cannot certify the reference action');
      referenceAction={version:'coupled-action.v1',priorId:prior.id,scope:ref.chosen,rule:this.options.acquisitionRule};
    }
    const expectedNetValue=this.expectedNet(predictions,r.information!.attempts,r.task.dispatchDelayMs);
    return this.withSourceClaim({nodeId:r.task.id,taskType:prior.taskType,chosenModel:choice.chosen,candidates:[...this.options.scopes],policyVersion:prior.policyVersion,
      predictions:choice.predictions,behaviorProbabilities:choice.probabilities,budget:{...prior.budget},context:{...prior.context,
        ...(this.dispatchFor(r.task)?{dispatch:fileDispatchReceipt(this.dispatchFor(r.task)!,choice.predictions,choice.probabilities,choice.chosen)}:{}),...(finiteFeedback?{finiteFeedback}:{}),
        ...(actionRandomization?{actionRandomization,actionDistribution:choice.actionDistribution}:{}),
        ...(observedChoice?{actionSampling:'observed-best-48.v1'}:{}),
        ...(locked?{actionLawSource:prior.id}:{}),...(referenceAction?{referenceAction}:{}),
        ...(response?{response}:{}),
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
    // The final selected action forecast is frozen before dispatch. Query
    // closures and provisional forecasts are never enrolled as goal evidence.
    if(this.finiteClaims){
      const forecast=d.predictions[d.chosenModel];if(typeof forecast!=='number')throw Error('finite claim requires an original selected forecast');
      this.finiteClaims.reserve({decisionId:d.id,operationId:r.operationId,policyVersion:d.policyVersion,forecast,at:d.at,deadlineAt:r.task.deadlineAt});
    }
    if(!this.sourceClaims)return;
    const claim=d.context.sourceClaim as {forecast:number};
    this.sourceClaims.reserve({decisionId:d.id,operationId:r.operationId,policyVersion:d.policyVersion,forecast:claim.forecast,at:d.at,deadlineAt:r.task.deadlineAt});
  }
  /** Consume only host-verified raw evidence. This journal is independent of
   * learner application; an internal learning failure cannot erase a result. */
  private updateSourceClaim(r:FileChangeRecord){
    if(!r.priorDecision)return;
    for(const claims of [this.sourceClaims,this.finiteClaims]){
    if(!claims)continue;
    if(r.closure){claims.excludeUnexecuted(r.decision.id,r.closure.reason);continue;}
    if(!this.operations.get(r.operationId)?.attempts.length||!r.observation||!r.verdict)return;
    const missing=r.originalResult?.observation??(r.verdict.status==='result-missing'?r.observation:undefined);
    if(missing)claims.markMissing(r.decision.id,`${r.decision.id}/missing/${missing.at}`);
    if(typeof r.verdict.goalAchieved==='boolean')claims.observe({decisionId:r.decision.id,outcome:r.verdict.goalAchieved,at:r.observation.at,evidenceId:`${r.decision.id}/goal-observation/${r.observation.at}`});
    }
  }
  async plan(task:FileChangeTask):Promise<FileChangeRecord>{
    if(this.active||this.policyCommitPending)throw new Error('file domain busy or policy persistence pending');this.validateTask(task);
    const old=this.entries.find(r=>r.task.id===task.id);if(old){if(!equal(old.task,task))throw new Error('task-identity-conflict');this.flush();return structuredClone(old);}
    if(this.options.finiteBinding&&this.now()>this.options.finiteBinding.validUntil)throw Error('finite program expired for new tasks');
    if(isInvestment(this.options.horizonTraining)&&this.entries.length>=32)throw Error('investment training complete');
    if(this.entries.length>=128)throw new Error('file domain capacity reached; archive the complete run before starting a new instance');
    const now=this.now();
    const processCosts=this.options.finiteEvidence?.processCostProfile;
    if(processCosts&&(now<processCosts.fittedAt||now>processCosts.validUntil))throw Error('process cost profile invalid for new decision time');
    this.validateSkillTask(task,now);
    if(!this.decisionTimeAllowed(now,task))throw new Error('decision must precede the observation window');
    const previous=this.entries.at(-1);
    this.validateContinuation(task,previous?.task);
    if(previous&&this.needsWindowObservation(previous)&&!previous.observationApplied)throw new Error('previous observation learning is pending');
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
        policyVersion:this.policyVersion(task),context:this.decisionContext(task,baseline,choice,false,precommits(this.options.informationLookahead)?this.newActionDraw(task,'action'):undefined),predictions:choice.predictions,behaviorProbabilities:choice.probabilities,
        budget:{tokens:0,cost:null,wallClockMs:task.deadlineAt-task.windowStart}});
      if(!this.decisionTimeAllowed(d.at,task))throw new Error('decision capture crossed the observation window start');
      this.capture(d);
      const r:FileChangeRecord={task:structuredClone(task),decision:d,baseline,operationId:operationId(this.identity(task)),goalId:goal.id,subtaskId:subtask.id,applied:false};
      if(this.options.information!==undefined){
        const draw=()=>{
          const n=this.options.informationEntropy?this.options.informationEntropy.draw(task.id):randomBytes(6).readUIntBE(0,6);
          if(!Number.isSafeInteger(n)||n<0||n>=2**48)throw new Error('invalid host information entropy');
          return n;
        };
        const needed=this.needsInformationDraw(r);
        if(this.options.beforeSignalDraw&&r.task.phase==='eval'){
          await this.options.beforeSignalDraw(structuredClone(d),needed);
          if(!this.decisionTimeAllowed(this.now(),r.task)||!equal(task,r.task))
            throw Error('signal declaration missed its decision window or task changed');
        }
        const freshTrialDraw=needed&&this.options.signalTrial?draw:undefined;
        const input=this.informationInput(r,needed&&!freshTrialDraw?draw():undefined,freshTrialDraw);
        r.information={policy:this.informationFor(task)!,decision:this.decisions.capture(input),operationId:operationId(this.informationIdentity(task)),attempts:0};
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
  private cacheInput(r:FileChangeRecord,o:Pick<FileInformationObservation,'scope'|'at'|'bytes'>){return {taskId:r.task.id,decisionId:r.information!.decision.id,operationId:r.information!.operationId,scope:o.scope,at:o.at,bytes:o.bytes};}
  private validateInformation(r:FileChangeRecord,o:FileInformationObservation){
    const info=r.information!,args=this.informationArgs(r);
    if(this.inspectionCache){if(!o?.cache)throw Error('missing original inspection cache receipt');this.inspectionCache.validate(this.cacheInput(r,o),o.cache);}
    else if(o?.cache)throw Error('unexpected inspection cache receipt');
    if(!o||o.version!==(this.nativeInspection()?'file-byte-change-inspection.v1':'file-inspection.v1')||o.taskId!==r.task.id||o.decisionId!==info.decision.id||o.operationId!==info.operationId
      ||o.scope!==args.scope||!Number.isSafeInteger(o.at)||o.at<r.task.windowEnd||o.digest!==fileDigest(o.bytes)
      ||o.qualifies!==this.inspectionQualifies(o.bytes,r.baseline[o.scope],o.cache?.accepted))throw new Error('inspection evidence contradicts original decision');
  }
  private requireUnverifiedWindow(r:FileChangeRecord){
    // Settlement exposes every scope. A new decision or effect after that
    // point would use a task whose independent outcome is already recorded.
    if(r.observation)throw new Error('file window already verified');
  }
  private requireEarlyStage(task:FileChangeTask,at:number){
    if(task.dispatchDelayMs!==undefined&&at>=task.windowEnd+task.dispatchDelayMs)
      throw Error('early observation stage has closed');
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
        this.requireUnverifiedWindow(r);
        if(this.informationAllowance()?.remaining===0)throw new Error('file information budget exhausted before query dispatch');
        if(renews(this.options.informationLookahead)){
          const history=this.prefixBefore(r),offset=history.length-history.length%3;
          if(history.slice(offset).some(row=>row.information&&this.operations.get(row.information.operationId)?.attempts.length))
            throw Error('renewal episode inspection already spent');
        }
        if(isPairedRead(this.options.acquisitionRule)&&r.task.phase==='eval'&&this.pairPosition(this.prefixBefore(r)).alreadySpent)
          throw new Error('pair read budget exhausted before query dispatch');
        if((r.decision.context.finiteEvidence as ReturnType<FileFinitePolicy['query']>|undefined)?.diagnostic?.mode==='diagnostic'){
          const a=this.finiteDiagnosticAllowance()!;if(a.remainingQueries===0||a.remainingCost+1e-12<FILE_INFORMATION_COST)throw Error('finite diagnostic budget exhausted before query dispatch');
        }
        if(this.now()<r.task.windowEnd||this.now()>r.task.deadlineAt)throw new Error('inspection outside verification window');
        if(r.task.dispatchDelayMs!==undefined)this.requireEarlyStage(r.task,this.now());
        const context=this.contexts.issue({scope:'tenant',tenantId:this.options.tenantId,principal:{kind:'host-session',id:'file-change-domain'},capabilities:[`tool:invoke:${INSPECT}`],
          budget:{tokens:0,cost:0,wallClockMs:0},audience:'file-change-domain',purpose:this.nativeInspection()?'compare one bounded file with its original baseline':'inspect one bounded configuration'});
        await this.gateway.invoke({tool:INSPECT,args:this.informationArgs(r),context,generation:1,manifest:createEffectManifest(INSPECT),operation:this.informationIdentity(r.task)},()=>{
          if(r.task.dispatchDelayMs!==undefined)this.requireEarlyStage(r.task,this.now());
          const scope=this.informationArgs(r).scope,bytes=this.readFile(scope),at=this.now(),cache=this.inspectionCache?.prepare(this.cacheInput(r,{scope,at,bytes}));
          const observation:FileInformationObservation={version:this.nativeInspection()?'file-byte-change-inspection.v1':'file-inspection.v1',taskId:id,decisionId:info.decision.id,operationId:info.operationId,
            scope,at,bytes,digest:fileDigest(bytes),qualifies:this.inspectionQualifies(bytes,r.baseline[scope],cache?.accepted),...(cache?{cache}:{})};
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
        if(this.inspectionCache)this.inspectionCache.commit(this.cacheInput(r,observation),observation.cache!);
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
    if(r.task.dispatchDelayMs!==undefined)this.requireEarlyStage(r.task,this.now());
    if(r.information.decision.chosenModel!=='none'&&!r.information.observation)throw new Error('missing selected information');
    const before={learner:this.learner.snapshot(),hypotheses:this.hypotheses?.snapshot(),sourceClaims:this.sourceClaims?.snapshot(),finiteClaims:this.finiteClaims?.snapshot(),decisions:this.decisions.snapshot()};let prepared=false;
    try{
      const input=this.actionAfterInformationInput(r,this.mixture()?randomBytes(6).readUIntBE(0,6):undefined,this.options.actionSampling&&!precommits(this.options.informationLookahead)?this.newActionDraw(r.task,'action'):undefined,this.finiteFeedbackEnabled(r.task)?this.newFiniteFeedbackDraw(r.task):undefined),d=this.decisions.capture(input);
      if(d.at<r.task.windowEnd||d.at>r.task.deadlineAt)throw new Error('action decision outside verification window');
      this.requireEarlyStage(r.task,d.at);
      this.capture(d);this.reserveSourceClaim(r,d);r.priorDecision=r.decision;r.decision=d;prepared=true;
      this.decisions.settle(r.priorDecision.taskType,{nodeId:r.task.id,modelId:r.priorDecision.chosenModel,success:false,quality:0,evidenceKind:'not-executed'},r.priorDecision.id);
      this.flush();
    }catch(error){if(!prepared){this.learner.restore(before.learner);if(before.hypotheses)this.hypotheses!.restore(before.hypotheses);if(before.sourceClaims)this.sourceClaims!.restore(before.sourceClaims);if(before.finiteClaims)this.finiteClaims!.restore(before.finiteClaims);this.decisions.restore(before.decisions);}throw error;}
  }
  /** Allows a trusted host to durably journal the final receipt before dispatch. */
  async prepareAction(id:string):Promise<FileChangeRecord>{
    if(this.active)throw new Error('file domain busy');const r=this.find(id);
    if(r.task.purpose==='observation-only')throw new Error('observation-only task cannot execute a business action');
    if(r.closure)throw new Error('file task closed without execution');
    if(this.operations.get(r.operationId)){this.flush();return structuredClone(r);}
    this.requireUnverifiedWindow(r);
    if(this.now()<r.task.windowEnd||this.now()>r.task.deadlineAt)throw new Error('action outside verification window');
    await this.acquireInformation(id);
    if(this.active)throw new Error('file domain busy');
    if(!this.operations.get(r.operationId)){
      this.requireUnverifiedWindow(r);
      this.finalizeAction(r);
    }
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
    if(r.closure?.reason===FILE_SKIP_REASON&&this.policySkipped(r)){this.closeUnexecuted(id,FILE_SKIP_REASON);return;}
    if(r.task.purpose==='observation-only')throw new Error('observation-only task cannot execute a business action');
    if(r.closure)throw new Error('file task closed without execution');
    if(known){this.flush();return;} // Unknown is blocked too; settle/query first, never blind retry.
    if(this.now()<r.task.windowEnd||this.now()>r.task.deadlineAt)throw new Error('action outside verification window');
    // A host may already have durably prepared and journaled this exact receipt.
    // Dispatch persists it again with the new operation lease before any effect.
    if(!r.priorDecision)await this.prepareAction(id);
    if(this.active)throw new Error('file domain busy');
    if(this.operations.get(r.operationId)){this.flush();return;}
    if(this.policySkipped(r)){this.closeUnexecuted(id,FILE_SKIP_REASON);return;}
    this.requireUnverifiedWindow(r);
    if(r.task.dispatchDelayMs!==undefined&&this.now()<r.task.windowEnd+r.task.dispatchDelayMs)
      throw Error('dispatch precedes frozen observation interval');
    if(this.now()<r.task.windowEnd||this.now()>r.task.deadlineAt)throw new Error('action outside verification window');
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
      costs:this.executionCosts(r)},r.decision.id);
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
      this.confirmManifest(r);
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
      this.confirmManifest(r);
      this.updateSourceClaim(r);this.flush();
    }finally{this.active=false;}
    this.settleKnownOperationalResult(r);
    if(options.apply!==false&&r.verdict!.goalAchieved!==null)this.apply(r);
    return structuredClone(r);
  }
  private learnClosedWindow(r:FileChangeRecord){
    if(this.options.dispatchPolicy)this.learner.learnSkippedWindow(r);
    else this.learner.learnObservation(r);
  }
  private confirmManifest(r:FileChangeRecord){
    const op=this.operations.get(r.operationId);
    if(!op?.attempts.length||op.state==='goal-verified'||op.state==='effect-confirmed'
      ||op.state==='tool-completed'&&!r.resultQueries?.length)return;
    let a:Record<string,unknown>|undefined;
    try{a=JSON.parse(r.observation?.artifact??'null');}catch{return;}
    if(a?.version!==this.contract().version||a.taskId!==r.task.id||a.decisionId!==r.decision.id
      ||a.operationId!==r.operationId||a.scope!==r.decision.chosenModel
      ||typeof a.digest!=='string'||!/^[a-f0-9]{64}$/.test(a.digest))return;
    const suppressed=this.suppressPersist;
    this.suppressPersist=true;
    try{this.operations.reconcile(r.operationId,{state:'effect-confirmed',
      evidence:'host read the receipt-bound durable local manifest',receiptId:r.decision.id});}
    finally{this.suppressPersist=suppressed;}
  }
  private applyObservation(r:FileChangeRecord){
    if(!this.needsWindowObservation(r))return;
    if(r.observationApplied){this.flush();return;}
    if(r.information?.decision.chosenModel!=='none'&&this.operations.get(r.information!.operationId)&&!r.information?.observation)return;
    const before=this.learner.snapshot();
    try{this.learnClosedWindow(r);r.observationApplied=true;this.sealedRecords.delete(r.task.id);}
    catch(error){this.learner.restore(before);delete r.observationApplied;this.sealedRecords.delete(r.task.id);try{this.flush();}catch(persistence){throw new AggregateError([error,persistence],'observation learning rolled back; query facts retained');}throw error;}
    this.flush();
  }
  private apply(r:FileChangeRecord){
    if(r.applied){this.flush();return;}
    if(!r.verdict||r.verdict.goalAchieved===null)throw new Error('cannot learn unverified goal value');
    const before={learner:this.learner.snapshot(),hypotheses:this.hypotheses?.snapshot(),finite:this.finiteEvidence?.snapshot(),goals:structuredClone(this.goals.serialize())};
    this.suppressPersist=true;
    try{
      // Receipt evidence is independent of delivery subscriptions and survives
      // a learner rollback. A lost tool reply cannot manufacture an elapsed time.
      this.confirmManifest(r);
      if(!this.knownExecution(r))throw new Error('goal learning requires confirmed execution or a bound effect');
      this.settleKnownOperationalResult(r);
      const latest=this.decisions.latestOutcome(r.decision.id);
      const fact={nodeId:r.task.id,modelId:r.decision.chosenModel,success:r.verdict.goalAchieved,
        quality:Number(r.verdict.goalAchieved),evidenceKind:'goal-verified' as const};
      if(latest?.evidenceKind==='tool-completed'||latest?.evidenceKind==='goal-verified'){
        this.decisions.upgrade(r.decision.taskType,fact,r.decision.id);
      }else if(this.decisions.isPending(r.decision.id)){
        // Recovery can independently verify the manifest with no tool receipt.
        // Record only the verifier's verdict, never a fictional tool completion.
        this.decisions.settle(r.decision.taskType,{...fact,costs:this.executionCosts(r)},r.decision.id);
      }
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
    if(reason===FILE_SKIP_REASON&&!this.policySkipped(r))throw Error('skip requires a frozen dispatch decision');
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
  resumeLearning(){for(const r of this.entries){if(r.closure&&this.needsWindowObservation(r))this.applyObservation(r);else if(r.verdict?.goalAchieved!==null&&r.verdict)this.apply(r);}}
  records(){return structuredClone(this.entries);}
  /** All registered evaluation tasks, including skipped and unresolved ones.
   * This estimates the last action on logged histories only. The acquisition
   * policy is not identified by support for the final file selection. */
  private evaluationCohort(){
    return this.entries.filter(r=>r.task.phase==='eval').map(r=>r.decision.id);
  }
  goalOpeStatus(){
    const cohort=this.evaluationCohort(),status=this.decisions.status(cohort);
    const remaining=this.entries.filter(r=>r.task.phase==='eval').at(-1)?.task.remainingTasks;
    if(remaining!==undefined&&remaining!==1)
      return {...status,dataReady:false,reason:'incomplete-registered-horizon',registeredTasks:cohort.length};
    if(status.dataReady&&this.entries.some(r=>r.task.phase==='eval'&&(!r.applied||r.verdict?.netValue==null
      ||!this.knownExecution(r)||this.decisions.latestOutcome(r.decision.id)?.outcome!==Number(r.verdict.goalAchieved))))
      return {...status,dataReady:false,reason:'incomplete-independent-verification',registeredTasks:cohort.length};
    return {...status,registeredTasks:cohort.length};
  }
  goalOpeDataset(){
    if(!this.goalOpeStatus().dataReady)return undefined;
    const data=this.decisions.dataset(this.evaluationCohort())!;
    const rows=this.entries.filter(r=>r.task.phase==='eval');
    return {...data,estimand:'one-step-final-action-on-logged-histories' as const,
      costs:rows.map(r=>structuredClone(r.verdict!.costs)),
      netEpisodes:data.episodes.map((e,i)=>({...e,rewards:[rows[i].verdict!.netValue!]})),
      netUnit:FILE_CHANGE_CONTRACT.unit};
  }
  private executionCosts(r:FileChangeRecord){
    return {tokens:0,money:null,actionMs:r.execution?.elapsedMs??null,reasoningMs:null,
      waitingMs:r.task.windowEnd-r.task.windowStart+(r.task.dispatchDelayMs??0)};
  }
  private knownExecution(r:FileChangeRecord){
    const op=this.operations.get(r.operationId);
    return !!op?.attempts.length&&['tool-completed','effect-confirmed','goal-verified'].includes(op.state);
  }
  private settleKnownOperationalResult(r:FileChangeRecord){
    if(!r.execution||r.execution.error!==undefined||!this.decisions.isPending(r.decision.id)||!this.knownExecution(r))return;
    this.decisions.settle(r.decision.taskType,{nodeId:r.task.id,modelId:r.decision.chosenModel,success:true,quality:1,evidenceKind:'tool-completed',
      costs:this.executionCosts(r)},r.decision.id);this.flush();
  }
  /** Begin durable operational delivery at the current event cursor. Old audit
   * tails cannot reconstruct trimmed events and are never backfilled as facts. */
  enableOutcomeDelivery(){
    if(this.active)throw Error('file domain busy');
    if(!this.outcomeDelivery){
      const saved=this.decisions.snapshot();
      if(saved.policyOutbox?.length)throw Error('unowned policy delivery queue');
      this.outcomeDelivery={version:'file-outcome-delivery.v1',fromSequence:saved.sequence,acknowledged:[]};
      this.decisions=new CounterfactualDecisionLedger({clock:()=>this.now(),maxEntries:10,deliveryEnabled:false,policyDeliveryEnabled:true});this.decisions.restore(saved);
    }
    this.flush();return structuredClone(this.outcomeDelivery);
  }
  pendingOutcomeDeliveries(limit=256):DecisionOutcomeRecord[]{
    if(this.active)throw Error('file domain busy');
    if(!Number.isSafeInteger(limit)||limit<1)throw Error('invalid delivery limit');
    if(!this.outcomeDelivery)throw Error('operational outcome delivery is not enabled');
    for(const r of this.entries)this.settleKnownOperationalResult(r);
    // A consumer must never observe a result that the host has not committed.
    this.flush();return this.decisions.snapshot().policyOutbox!.sort((a,b)=>a.sequence-b.sequence).slice(0,limit);
  }
  /** Call only after a synchronous idempotent consumer has durably accepted the
   * original event. A crash between consumer and acknowledgement replays it. */
  acknowledgeOutcomeDelivery(record:DecisionOutcomeRecord){
    this.acknowledgeOutcomeDeliveries([record]);
  }
  /** One atomic aggregate checkpoint for a contiguous batch (at most 256).
   * A retry may start with exact previously acknowledged events. The new suffix
   * must be the pending prefix; validate the entire batch before changing state.
   * Consumers must already have durably accepted every original event. */
  acknowledgeOutcomeDeliveries(records:readonly DecisionOutcomeRecord[]):number {
    if(this.active||!this.outcomeDelivery)throw Error('outcome delivery unavailable');
    if(!Array.isArray(records)||records.length>256)throw Error('invalid acknowledgement batch limit');
    if(!records.length)return 0;
    const state=this.outcomeDelivery,known=new Map(state.acknowledged.map(a=>[a.sequence,a.digest])),pending=this.decisions.snapshot().policyOutbox!.sort((a,b)=>a.sequence-b.sequence);
    const accepted:Array<{sequence:number;digest:string}>=[];let previous:number|undefined;
    for(const record of records){
      if(!record||!Number.isSafeInteger(record.sequence)||record.sequence<1||previous!==undefined&&record.sequence!==previous+1)throw Error('invalid acknowledgement batch sequence');
      previous=record.sequence;const digest=finiteDigest(record),old=known.get(record.sequence);
      if(old!==undefined){if(old!==digest)throw Error('outcome acknowledgement identity conflict');continue;}
      const next=pending[accepted.length];
      if(!next||!equal(next,record))throw Error('acknowledgement does not match first pending original outcome batch prefix');
      accepted.push({sequence:record.sequence,digest});
    }
    if(!accepted.length){this.flush();return 0;}
    const length=state.acknowledged.length;this.active=true;
    try{state.acknowledged.push(...accepted);return this.decisions.acknowledgePolicyBatch(pending.slice(0,accepted.length),()=>this.flush());}
    catch(error){state.acknowledged.length=length;throw error;}finally{this.active=false;}
  }
  private validateOutcomeDelivery(s:FileChangeSnapshot){
    const originals=new Map(s.records.flatMap(r=>[r.decision,r.priorDecision,r.information?.decision]
      .flatMap(d=>d?[[d.id,d] as const]:[])));
    const all=[...s.decisions.records,...(s.decisions.retained??[]),...(s.decisions.policyOutbox??[])];
    for(const d of s.decisions.pending)if(!equal(originals.get(d.id),d))this.badRecovery();
    for(const id of s.decisions.consumed)if(!originals.has(id))this.badRecovery();
    const count=s.records.reduce((n,r)=>n+1+Number(!!r.priorDecision)+Number(!!r.information),0);
    if(originals.size!==count||s.decisions.pending.length+s.decisions.consumed.length!==count||s.decisions.outbox?.length)this.badRecovery();
    for(const event of all)this.validateResultEvent(s,event);
    const delivery=s.outcomeDelivery,queue=s.decisions.policyOutbox??[];
    if(!delivery){if(queue.length)this.badRecovery();return;}
    if(Object.keys(delivery).sort().join(',')!=='acknowledged,fromSequence,version'||delivery.version!=='file-outcome-delivery.v1'||!Number.isSafeInteger(delivery.fromSequence)||delivery.fromSequence<0||delivery.fromSequence>s.decisions.sequence||!Array.isArray(delivery.acknowledged))this.badRecovery();
    const seen=new Map<number,string>();let last=delivery.fromSequence;
    for(const a of delivery.acknowledged){if(!a||Object.keys(a).sort().join(',')!=='digest,sequence'||!Number.isSafeInteger(a.sequence)||a.sequence<=last||a.sequence>s.decisions.sequence||!/^[a-f0-9]{64}$/.test(a.digest))this.badRecovery();seen.set(a.sequence,a.digest);last=a.sequence;}
    for(const event of queue){
      if(event.sequence<=last||seen.has(event.sequence)||!event.decision)this.badRecovery();seen.set(event.sequence,finiteDigest(event));
      last=event.sequence;
    }
    if(seen.size!==s.decisions.sequence-delivery.fromSequence)this.badRecovery();
    for(let n=delivery.fromSequence+1;n<=s.decisions.sequence;n++)if(!seen.has(n))this.badRecovery();
    for(const event of all)if(event.sequence>delivery.fromSequence&&seen.get(event.sequence)!==finiteDigest(event))this.badRecovery();
  }
  private validateResultEvent(s:FileChangeSnapshot,event:DecisionOutcomeRecord){
      const r=s.records.find(r=>r.task.id===event.nodeId),d=event.decision;
      if(!d)this.badRecovery();
      if(!r||event.at<d.at||event.failureMode!==undefined||![r.decision,r.priorDecision,r.information?.decision].some(original=>equal(original,d)))this.badRecovery();
      const business=d.id===r!.decision.id&&event.evidenceKind!=='not-executed';
      const expectedCosts=business?this.executionCosts(r):undefined;
      // Earlier receipts did not include the scheduled wait. Preserve their
      // exact cost on upgrade, but do not admit this encoding on the new guard.
      const legacy=business&&s.config.signalGuard!==AGE_GUARD&&r.execution&&r.task.dispatchDelayMs
        &&equal(event.costs,{...expectedCosts,waitingMs:r.task.windowEnd-r.task.windowStart});
      if(!legacy&&!equal(event.costs,expectedCosts)||business&&r.execution&&event.at<r.execution.at)this.badRecovery();
      if(event.evidenceKind==='tool-completed'){
        const query=d.id===r!.information?.decision.id,op=s.operations.records.find(o=>o.id===(query?r!.information!.operationId:r!.operationId));
        if(event.outcome!==1||event.quality!==1||!op||!['tool-completed','effect-confirmed','goal-verified'].includes(op.state)||query&&(!r!.information!.observation||event.at<r!.information!.observation.at)||!query&&(d.id!==r!.decision.id||!r!.execution))this.badRecovery();
      }else if(event.evidenceKind==='goal-verified'){
        const op=s.operations.records.find(o=>o.id===r!.operationId);
        const goal=r!.verdict?.goalAchieved;
        if(typeof goal!=='boolean'||event.outcome!==Number(goal)||event.quality!==Number(goal)||!op?.attempts.length
          ||!['tool-completed','effect-confirmed','goal-verified'].includes(op.state)||d.id!==r.decision.id
          ||!r.observation||event.at<r.observation.at)this.badRecovery();
      }else if(event.evidenceKind==='not-executed'){if(event.outcome!==null||event.quality!==0||d.id!==r!.priorDecision?.id&&(!r!.closure||d.id!==r!.decision.id))this.badRecovery();}
      else if(event.evidenceKind==='outcome-unknown'){if(event.outcome!==null||event.quality!==0||d.id!==r!.decision.id||!r!.execution)this.badRecovery();}
      else this.badRecovery();
  }
  /** Record an authenticated human's assertion, without settling execution,
   * goal verification, learning or policy value. Retry the same event identity
   * after a storage failure; the received fact is retained in memory. */
  recordHumanConfirmation(taskId:string,input:FileHumanConfirmationInput):FileHumanConfirmation {
    if(this.active)throw Error('file domain busy');
    const record=this.find(taskId),existing=this.humanEvents.find(e=>e.id===input?.id);
    const event=makeFileHumanConfirmation(input,record,this.options.tenantId,this.contract().version,
      existing?.at??this.now(),existing?.sequence??this.humanEvents.length+1);
    if(existing){if(!equal(existing,event))throw Error('human confirmation identity conflict');this.flush();return structuredClone(existing);}
    if(this.humanEvents.length>=FILE_HUMAN_CONFIRMATION_LIMIT)throw Error('human confirmation capacity reached');
    if(event.at<(this.humanEvents.at(-1)?.at??0))throw Error('human confirmation clock moved backwards');
    this.humanEvents.push(event);this.flush();return structuredClone(event);
  }
  humanConfirmationsAfter(cursor:number,limit=256){
    if(!Number.isSafeInteger(cursor)||cursor<0||!Number.isSafeInteger(limit)||limit<1)throw Error('invalid human confirmation cursor');
    return {gap:false,events:structuredClone(this.humanEvents.filter(e=>e.sequence>cursor).slice(0,limit)),latest:this.humanEvents.length};
  }
  private humanConfirmationState():FileHumanConfirmationState|undefined {
    return this.humanEvents.length?{version:'file-human-confirmations.v1',sequence:this.humanEvents.length,events:this.humanEvents}:undefined;
  }
  hypothesisDiagnostics(){return this.hypotheses?.diagnostics();}
  sourceClaimDiagnostics(){return this.sourceClaims?.diagnostics();}
  finiteClaimDiagnostics(){return this.finiteClaims?.diagnostics();}
  skillBinding(){
    const s=this.options.skill;return s?{id:s.id,digest:s.digest,sourceTenant:s.source.config.tenantId,sourceCutoff:s.source.records.at(-1)!.observation!.at,resourceBudget:{...s.executionBudget}}:undefined;
  }
  private horizonHistory(){
    const rows=this.learner.windowHistory();
    return Object.fromEntries(this.options.scopes.map(s=>[s,rows.filter(r=>r.context==='file-task/1000'&&r.windowEnd-r.windowStart===1000)
      .sort((a,b)=>a.windowEnd-b.windowEnd).slice(-32).map(r=>r.changes[s])]));
  }
  private validateSkillTask(task:FileChangeTask,at:number){
    const s=this.options.skill;if(!s)return;
    if(at<s.createdAt||at>=s.validUntil||task.windowStart>=s.validUntil||s.source.records.some(r=>r.task.id===task.id))throw new Error('skill expired, future evidence or reused source task identity');
    if(this.horizonProfile&&(!Number.isSafeInteger(task.windowStart+3000*(task.remainingTasks!-1))||
      task.windowStart+3000*(task.remainingTasks!-1)>=s.validUntil))throw Error('evidence horizon exceeds skill validity');
    if(this.options.informationLookahead&&task.remainingTasks!>1&&task.windowStart+3000>=s.validUntil)throw new Error('projected continuation exceeds skill validity');
  }
  private requireClosedTraining(){
    if(this.active||this.options.skill||this.policyRevisions.length||this.options.trainingInformation===undefined||!this.entries.length||this.entries.at(-1)!.task.evidencePlan||this.entries.some(r=>r.task.phase!=='train'||!(r.applied||r.task.purpose==='observation-only'&&r.observationApplied&&r.closure&&r.verdict?.goalAchieved===null))
      ||this.operations.list().some(o=>!['tool-completed','effect-confirmed','goal-verified'].includes(o.state)))throw new Error('training branch requires closed verified training');
  }
  /** Single-owner historical replay. Common training receipts carry no release
   * version. Commit only the evaluation configuration, keeping the same sealed
   * records, learner, operation ledger, barrier and host entropy sources. */
  selectReleaseTrial(version:ReleaseTrial,transfer?:WindowTransfer){
    if(!this.options.pendingReleaseSelection||!isReleaseTrial(version)||this.policyCommitPending
      ||this.suppressPersist||this.persisting)throw Error('release program selection is not pending');
    this.requireClosedTraining();
    if(this.entries.length!==10||this.operations.list().length!==10||this.entries.some(r=>
      !r.applied||!r.priorDecision||!r.observation||r.verdict?.goalAchieved==null||!this.knownExecution(r)
      ||this.operations.get(r.operationId)?.attempts.length!==1||r.information?.policy!=='none'
      ||r.information.decision.chosenModel!=='none'||r.information.attempts!==0||r.information.observation))
      throw Error('release selection requires ten verified training tasks without inspection');
    // Do not replace a missing, damaged or externally changed training prefix.
    // Compare the persisted JSON representation, including the operation ledger.
    const file=path.join(this.root,'state.json'),stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.size>24*1024*1024
      ||!equal(JSON.parse(fs.readFileSync(file,'utf8')),JSON.parse(JSON.stringify(this.checkpoint()))))
      throw Error('release training checkpoint does not match the settled prefix');
    // Even selecting v2 consumes the pending marker. The local atomic rename
    // is the commit point. A failed write leaves the training state usable.
    if(transfer!==undefined)this.options.windowTransfer=copyWindowTransfer(transfer);
    this.options.signalTrial=version;
    delete this.options.pendingReleaseSelection;
    try{this.flush();}
    catch(error){
      this.options.signalTrial=FORECAST_RELEASE_TRIAL;
      delete this.options.windowTransfer;
      this.options.pendingReleaseSelection=true;
      throw error;
    }
    return version;
  }
  /** Research branch from completed common training only. This copies known
   * historical facts; it never reissues their operations. The host preserves the
   * parent checkpoint and gives future evaluation tasks distinct instance IDs.
   * Loading each branch replays every unchanged training receipt and observation. */
  trainingBranch(policy:{mode:FileLearningMode;information:FileInformationPolicy;informationLearning?:FileInformationLearning;feedbackAblation?:FileFeedbackAblation;evidenceReview?:'half-on-nonpositive.v1';evidenceResponse?:'fixed-query-label.v1';evidenceIntervention?:FileEvidenceIntervention}):FileChangeSnapshot{
    if(this.finiteEvidence)throw Error('finite policy training transfer is not yet supported');
    if((this.options.signalLearning||this.options.signalTrial||this.options.signalPersistence||this.options.signalGuard||this.options.signalAllocation)
      &&(policy.mode!=='full'||policy.information!=='value'))
      throw Error('signal controls cannot change the learning or information mode');
    if(isAdaptiveWindow(this.options.acquisitionRule)&&
       (!['full','frozen','reset','shuffled','static'].includes(policy.mode)||!['value','none'].includes(policy.information)))
      throw Error('incompatible adaptive window branch');
    if(this.options.pendingReleaseSelection)throw Error('pending release training has a single owner');
    this.requireClosedTraining();
    if(!['full','frozen','reset','shuffled','static','adaptive','value-frozen','world-frozen'].includes(policy.mode)||!['none','value','always','randomized'].includes(policy.information))throw new Error('invalid evaluation branch');
    if((policy.informationLearning!==undefined||policy.feedbackAblation!==undefined)&&(!this.options.evidenceTraining||policy.informationLearning!==undefined&&(policy.informationLearning!=='action-only-feedback.v1'||policy.mode!=='full')||policy.feedbackAblation!==undefined&&(policy.feedbackAblation!=='observed-scope-permutation.v1'||policy.mode!=='shuffled')))throw Error('invalid evidence training branch control');
    if(policy.evidenceReview!==undefined&&(policy.evidenceReview!=='half-on-nonpositive.v1'||!this.options.evidenceTraining)||policy.evidenceResponse!==undefined&&(policy.evidenceResponse!=='fixed-query-label.v1'||!this.options.evidenceTraining||policy.mode!=='frozen'||policy.information!=='always'||policy.evidenceReview))throw Error('invalid review branch control');
    if(policy.evidenceIntervention!==undefined){validateFileEvidenceIntervention(policy.evidenceIntervention);if(!this.options.evidenceTraining||this.options.scopes.length!==2||policy.information!=='value'||policy.evidenceReview!==undefined||policy.evidenceResponse!==undefined||policy.informationLearning!==undefined)throw Error('incompatible factorial branch');}
    if(this.options.evidenceMarginal&&(policy.evidenceResponse!==undefined||policy.informationLearning!==undefined))throw Error('incompatible query-stage evaluation branch');
    this.flush();const s=this.snapshot();if(policy.evidenceIntervention)s.config.evidenceIntervention={...validateFileEvidenceIntervention(policy.evidenceIntervention)};s.config.mode=policy.mode;s.config.information=policy.information;if(policy.informationLearning)s.config.informationLearning=policy.informationLearning;if(policy.feedbackAblation)s.config.feedbackAblation=policy.feedbackAblation;if(policy.evidenceReview)s.config.evidenceReview=policy.evidenceReview;if(policy.evidenceResponse)s.config.evidenceResponse=policy.evidenceResponse;return s;
  }
  private checkpoint():FileChangeSnapshot{return {version:'file-change-domain.v1',config:this.config(),...(this.inspectionCache?{inspectionCache:this.inspectionCache.snapshot()}:{}),initial:this.initial,...(this.outcomeDelivery?{outcomeDelivery:this.outcomeDelivery}:{}),records:this.entries,...(this.finiteClaims?{finiteClaims:this.finiteClaims.snapshot()}:{}),...(this.humanEvents.length?{humanConfirmations:this.humanConfirmationState()}:{}),...(this.finiteEvidence?{finiteEvidence:this.finiteEvidence.snapshot()}:{}),
    learner:this.learner.snapshot(),decisions:this.decisions.snapshot(),operations:this.operations.snapshot(),goals:this.goals.serialize(),prospective:this.prospective.serialize(),...(this.policyRevisions.length?{policyRevisions:this.policyRevisions}:{}),...(this.options.skill?{skill:this.options.skill}:{}),...(this.hypotheses?{hypotheses:this.hypotheses.snapshot()}:{}),...(this.sourceClaims?{sourceClaims:this.sourceClaims.snapshot()}:{})};}
  snapshot():FileChangeSnapshot{return structuredClone(this.checkpoint());}
  /** Synchronous verifier for the durable binary feedback consumer. Bind to
   * host-held bytes, the completed operation and the exact execution receipt.
   * A later human note can change the journal category but cannot supply a label. */
  verifyTrajectoryGoal(record:FileTrajectoryJournalRecord):FileTrajectoryGoalVerification|null{
    if(this.active||this.policyCommitPending||this.persisting||this.suppressPersist)return null;
    const event=record.event;
    if(event.tenantId!==this.options.tenantId||event.stage!=='settlement')return null;
    const r=this.entries.find(row=>row.task.id===event.taskId);
    if(!r?.applied||!r.observation||!this.knownExecution(r))return null;
    const op=this.operations.get(r.operationId)!;
    if(r.operationId!==operationId(this.identity(r.task))||op.binding!==operationBinding(TOOL,this.args(r))
      ||!equal(event.attemptIds,op.attempts.map(a=>a.id))||event.operationId!==op.id
      ||!equal(event.receipt,r.decision)||event.decisionId!==r.decision.id||event.policyVersion!==r.decision.policyVersion
      ||this.decisions.latestOutcome(r.decision.id)?.evidenceKind!=='goal-verified')return null;
    const verdict=verifyFileChange(r,op.attempts.length);
    if(typeof verdict.goalAchieved!=='boolean'||!equal(verdict,r.verdict)
      ||verdict.goalAchieved&&op.state!=='goal-verified')return null;
    const query=r.information&&this.operations.get(r.information.operationId);
    const evidence=fileTrajectoryEvidence(r,{operations:{version:1,records:query?[query]:[]}});
    if(fileTrajectoryEventId(event.tenantId,r)!==record.sourceEventId||!equal(evidence,event.evidence)
      ||!equal(r.priorDecision,event.originalReceipt)||!equal(r.information?.decision,event.queryReceipt))return null;
    return {independentConfirmation:true,goalAchieved:verdict.goalAchieved,evidenceId:record.sourceEventId,
      evidenceDigest:fileTrajectoryDigest([event.tenantId,event.operationId,event.decisionId,event.policyVersion,
        event.attemptIds,event.evidence]),source:'host-file-change-verifier.v1'};
  }
  /**
   * Explicit live-entry adapter. The domain remains the source of truth for
   * decisions, operation receipts and raw outcomes. A caller opts into a
   * durable journal only after settlement, so no learning consumer can observe
   * a mutable half-record.
   */
  syncTrajectory(journal: FileTrajectoryJournal): FileTrajectoryJournalRecord[] {
    if (!journal || typeof journal.appendLatest !== 'function') throw new Error('file domain requires trajectory journal');
    if (this.active || this.policyCommitPending || this.persisting || this.suppressPersist ||
        this.entries.some(row => !row.observation || !row.verdict))
      throw new Error('file trajectory sync requires a settled domain');
    // A previous flush may have failed after recording a real effect. Persist
    // the source facts before advancing the independent consumer's cursor.
    this.flush();
    return syncFileTrajectorySnapshot(journal, this.snapshot());
  }

  /** Sync the settled domain into the journal and consume it through the
   * independent-goal learning bridge. The bridge owns the commit point for its
   * cursor and learner state.
   */
  syncTrajectoryAndLearn<T>(
    journal: FileTrajectoryJournal,
    bridge: FileTrajectoryPolicyLearningBridge<T>,
    limit = 256,
  ): FileTrajectoryLearningBridgeResult<T> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw Error('invalid trajectory consumption limit');
    this.syncTrajectory(journal);
    return bridge.consume(journal, limit);
  }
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
    if(this.persisting)throw Error('file domain checkpoint in progress');
    for(const r of this.entries)if(r.information)r.information.attempts=this.operations.get(r.information.operationId)?.attempts.length??0;
    // Applied records are immutable historical evidence. Reuse their exact JSON;
    // serialize the current uncommitted record on every attempt. Operation facts
    // and cancellations are always fresh, independently of historical records.
    const records=this.entries.map(r=>{
      if(r.applied||r.closure){let text=this.sealedRecords.get(r.task.id);if(text===undefined){text=JSON.stringify(r);this.sealedRecords.set(r.task.id,text);}return text;}
      return JSON.stringify(r);
    }).join(',');
    const head={version:'file-change-domain.v1',config:this.config(),...(this.inspectionCache?{inspectionCache:this.inspectionCache.snapshot()}:{}),initial:this.initial,...(this.outcomeDelivery?{outcomeDelivery:this.outcomeDelivery}:{}),...(this.finiteClaims?{finiteClaims:this.finiteClaims.snapshot()}:{}),...(this.humanEvents.length?{humanConfirmations:this.humanConfirmationState()}:{}),...(this.finiteEvidence?{finiteEvidence:this.finiteEvidence.snapshot()}:{}),decisions:this.decisions.snapshot(),operations:this.operations.snapshot(),goals:this.goals.serialize(),prospective:this.prospective.serialize(),...(this.policyRevisions.length?{policyRevisions:this.policyRevisions}:{}),...(this.options.skill?{skill:this.options.skill}:{}),...(this.sourceClaims?{sourceClaims:this.sourceClaims.snapshot()}:{})};
    const data=JSON.stringify(head).slice(0,-1)+',"records":['+records+'],"learner":'+this.learner.serialize()+(this.hypotheses?',"hypotheses":'+this.hypotheses.serialize():'')+'}';
    if(Buffer.byteLength(data)>24*1024*1024)throw new Error('domain checkpoint exceeds capacity');
    if(this.options.persist){
      const busy=this.active;
      this.active=true;
      this.persisting=true;
      try{requireTrajectorySync(this.options.persist(JSON.parse(data) as FileChangeSnapshot),'domain persistence');}
      finally{this.persisting=false;this.active=busy;}
      return;
    }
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
    }catch(error){
      try{fs.unlinkSync(temp);}catch(cleanup){if((cleanup as NodeJS.ErrnoException).code!=='ENOENT')throw new AggregateError([error,cleanup],'checkpoint write and temporary cleanup failed');}
      throw error;
    }
  }
  private restore(s:FileChangeSnapshot){
    if(s.version!=='file-change-domain.v1'||!equal(s.config,this.config())||!equal(s.skill,this.options.skill)||!!s.hypotheses!==!!this.hypotheses||!!s.sourceClaims!==!!this.sourceClaims||!Array.isArray(s.records)||s.records.length>128)throw new Error('incompatible file domain checkpoint');
    if(Object.keys(s.initial).length!==this.options.scopes.length)this.badRecovery();
    for(const scope of this.options.scopes)fileDigest(s.initial[scope]);
    if(s.policyRevisions!==undefined){
      if(this.options.pendingReleaseSelection||this.options.windowTransfer)this.badRecovery();
      if(this.finiteEvidence)throw Error('finite policy checkpoint cannot contain legacy revisions');
      if(this.options.information===undefined||!Array.isArray(s.policyRevisions)||!s.policyRevisions.length||s.policyRevisions.length>256)this.badRecovery();
      let previousId=this.defaultPolicyVersion(),previousAt=0,previousIndex=0;const definitions=new Map([[previousId,this.definitionHash(this.options.information!)]]);
      for(const r of s.policyRevisions){
        if(!r||Object.keys(r).sort().join(',')!=='activatedAt,definitionHash,firstRecord,id,information,previousId'||!this.validRevisionId(r.id)
          ||!['none','value','always','randomized'].includes(r.information)||this.blockedCoupledRevision(r.information)||this.blockedMarginRevision(r.information)||usesPricedInspection(this.options.acquisitionRule)&&r.information==='always'||(this.options.informationTiming||usesSingleReadPlan(this.options.acquisitionRule))&&r.information==='randomized'||r.previousId!==previousId||r.id===previousId||r.definitionHash!==this.definitionHash(r.information)
          ||definitions.has(r.id)&&definitions.get(r.id)!==r.definitionHash||!Number.isSafeInteger(r.firstRecord)||r.firstRecord<previousIndex||r.firstRecord>s.records.length
          ||!Number.isSafeInteger(r.activatedAt)||r.activatedAt<previousAt)this.badRecovery();
        const prior=s.records[r.firstRecord-1],next=s.records[r.firstRecord];
        if(prior&&(!prior.applied&&!prior.closure||!prior.observation||r.activatedAt<Math.max(prior.observation.at,prior.closure?.at??0))
          ||next&&r.activatedAt>(next.priorDecision??next.decision).at)this.badRecovery();
        definitions.set(r.id,r.definitionHash);previousId=r.id;previousAt=r.activatedAt;previousIndex=r.firstRecord;
      }
      this.policyRevisions=structuredClone(s.policyRevisions);
    }
    if(s.outcomeDelivery)this.decisions=new CounterfactualDecisionLedger({clock:()=>this.now(),maxEntries:10,deliveryEnabled:false,policyDeliveryEnabled:true});
    // A prospective checkpoint can also restore the shared operation ledger.
    // A conflicting copy must never replace known effects during recovery.
    // Older snapshots without a nested ledger retain the outer one.
    const legacyProspective=JSON.parse(s.prospective)?.version===1;
    this.decisions.restore(s.decisions);this.goals.deserialize(s.goals);this.prospective.deserialize(s.prospective);
    if(legacyProspective)this.operations.restore(s.operations);
    else{
      // Normalize interrupted attempts to unknown on both sides before comparing.
      const outer=new OperationLedger();outer.restore(s.operations);
      if(!equal(this.operations.snapshot(),outer.snapshot()))this.badRecovery();
    }
    const ids=new Set<string>(),decisions=new Set<string>();let baseline=s.initial,previous:FileChangeRecord|undefined;
    this.recoveryInformationSpent=0;this.recoveryRecords=[];
    // A migrated checkpoint can have a legacy prefix only. Once the corrected
    // update is recorded, no following receipt can opt back into the old rule.
    let legacyAdaptive=this.options.mode==='adaptive'&&this.options.objective==='valid-config';
    for(const [index,r]of s.records.entries()){
      this.recoveryRecordIndex=index;
      if(previous&&this.needsWindowObservation(previous)&&!previous.observationApplied)this.badRecovery();
      this.validateTask(r.task);
      this.validateContinuation(r.task,previous?.task);
      if(ids.has(r.task.id)||decisions.has(r.decision.id)||!equal(baseline,r.baseline)||r.operationId!==operationId(this.identity(r.task))
        ||previous&&(!previous.applied&&!previous.closure||r.task.windowStart<previous.task.windowEnd||(r.priorDecision??r.decision).at<previous.observation!.at||(r.priorDecision??r.decision).at<(previous.closure?.at??0)))this.badRecovery();
      ids.add(r.task.id);decisions.add(r.decision.id);
      const d=r.priorDecision??r.decision,choice=this.choose(r.task,this.mixture()?this.savedDraw((d.context.hypotheses as unknown as FileHypothesisPredictions).randomization):undefined,this.options.actionSampling?readFileActionDraw(d.context.actionRandomization,this.actionEntropyIdentity(),'prior'):undefined);
      this.validateSkillTask(r.task,d.at);
      if(d.context.adaptiveConditionalUpdate!==undefined)legacyAdaptive=false;
      if(!this.decisionTimeAllowed(d.at,r.task)||d.nodeId!==r.task.id||d.taskType!=='verified-file-change'||d.policyVersion!==this.policyVersion(r.task)
        ||d.chosenModel!==choice.chosen||!equal(d.candidates,this.options.scopes)||!equal(d.predictions,choice.predictions)||!equal(d.behaviorProbabilities,choice.probabilities)
        ||!equal(d.context,this.decisionContext(r.task,r.baseline,choice,legacyAdaptive,d.context.lockedActionDraw as FileActionRandomization)))this.badRecovery();
      this.capture(d);
      if(this.options.information!==undefined){
        const info=r.information;if(!info||info.policy!==this.informationFor(r.task)||info.operationId!==operationId(this.informationIdentity(r.task)))this.badRecovery();
        const {id:infoId,at:infoAt,...input}=info.decision;
        if(!infoId||infoAt<d.at||!this.decisionTimeAllowed(infoAt,r.task)||!equal(input,this.informationInput(r)))this.badRecovery();
        const query=this.operations.get(info.operationId);
        if(info.attempts!==(query?.attempts.length??0)||info.attempts>1||query&&query.binding!==operationBinding(INSPECT,this.informationArgs(r))
          ||info.decision.chosenModel==='none'&&(query||info.observation))this.badRecovery();
        this.recoveryInformationSpent+=info.attempts;this.informationAllowance();
        if(info.observation){this.validateInformation(r,info.observation);if(!query)this.badRecovery();if(this.inspectionCache)this.inspectionCache.commit(this.cacheInput(r,info.observation),info.observation.cache!);}
        if(r.priorDecision){
          const {id:actionId,at,...actual}=r.decision;
          if(r.task.dispatchDelayMs!==undefined&&at>=r.task.windowEnd+r.task.dispatchDelayMs)this.badRecovery();
          if(!actionId||actionId===d.id||at<r.task.windowEnd||at>r.task.deadlineAt||info.observation&&at<info.observation.at
            ||info.decision.chosenModel!=='none'&&!info.observation||!equal(actual,this.actionAfterInformationInput(r)))this.badRecovery();
          this.capture(r.decision);
          this.reserveSourceClaim(r,r.decision);
        }else if(this.operations.get(r.operationId))this.badRecovery();
      }else if(r.information||r.priorDecision)this.badRecovery();
      const op=this.operations.get(r.operationId),goal=this.goals.serialize().find(g=>g.id===r.goalId);
      if(r.task.dispatchDelayMs!==undefined&&op?.attempts.some(a=>a.startedAt<r.task.windowEnd+r.task.dispatchDelayMs!))this.badRecovery();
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
      if(this.policySkipped(r)&&(op||r.execution||r.applied))this.badRecovery();
      if(r.closure){
        if(r.closure.reason===FILE_SKIP_REASON&&!this.policySkipped(r))this.badRecovery();
        if(!r.observation||r.applied||op||r.execution||goal!.status!=='abandoned'||goal!.nonExecution?.reason!==r.closure.reason||r.verdict?.status!=='not-executed')this.badRecovery();
      }else if(goal!.nonExecution)this.badRecovery();
      if(r.observationApplied!==undefined){if(r.observationApplied!==true||!this.needsWindowObservation(r)||!r.closure||r.information?.decision.chosenModel!=='none'&&this.operations.get(r.information!.operationId)&&!r.information?.observation)this.badRecovery();this.learnClosedWindow(r);}
      if(r.task.purpose==='observation-only'&&(op||r.execution||r.priorDecision||r.applied))this.badRecovery();
      this.updateSourceClaim(r);
      if(r.applied){
        if(r.verdict?.goalAchieved==null||goal!.status!==(r.verdict.goalAchieved?'completed':'abandoned')
          ||r.verdict.goalAchieved&&op?.state!=='goal-verified')this.badRecovery();
        if(s.config.signalGuard===AGE_GUARD&&(!this.knownExecution(r)
          ||this.decisions.latestOutcome(r.decision.id)?.evidenceKind!=='goal-verified'))this.badRecovery();
        this.learnEvidence(r);
      }
      previous=r;this.recoveryRecords.push(r);
    }
    // Recompute state semantics from immutable receipts and raw evidence. Matching
    // a self-supplied hash alone cannot validate posteriors, costs or calibration.
    if(!equal(this.finiteEvidence?.snapshot(),s.finiteEvidence))this.badRecovery();
    if(!equal(this.inspectionCache?.snapshot(),s.inspectionCache))this.badRecovery();
    if(!this.learner.matchesReplay(s.learner))this.badRecovery();
    if(this.hypotheses&&!this.hypotheses.matchesReplay(s.hypotheses!))this.badRecovery();
    if(!equal(this.sourceClaims?.snapshot(),s.sourceClaims))this.badRecovery();
    if(!equal(this.finiteClaims?.snapshot(),s.finiteClaims))this.badRecovery();
    if(this.options.informationBudget!==undefined){const owned=new Set(s.records.flatMap(r=>[r.operationId,...(r.information?[r.information.operationId]:[])]));if(this.operations.list().some(o=>!owned.has(o.id)))this.badRecovery();}
    this.validateOutcomeDelivery(s);this.outcomeDelivery=structuredClone(s.outcomeDelivery);
    this.humanEvents=restoreFileHumanConfirmations(s.humanConfirmations,s.records,this.options.tenantId,this.contract().version);
    this.entries=structuredClone(s.records);this.recoveryRecordIndex=undefined;this.recoveryInformationSpent=undefined;this.recoveryRecords=undefined;
  }
  private badRecovery():never{throw new Error('file domain recovery contradicts original evidence');}
}
