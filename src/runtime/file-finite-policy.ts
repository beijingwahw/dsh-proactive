import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {FileFiniteEvidence,type FileFiniteWorld} from './file-finite-evidence.js';
import {readFileFiniteEvidenceEvents} from './file-finite-evidence-study.js';
import {sampleFileAction} from './file-action-sampling.js';
import {FILE_INFORMATION_COST,fileDigest,acceptsFileConfiguration,type FileChangeTask,type FileChangeRecord} from './file-change-contract.js';
import type {FileChangeSnapshot} from './file-change-domain.js';
import type {FileFiniteFeedbackDraw} from './file-finite-feedback.js';
import type {ForecastClaimMonitor} from './forecast-claim-monitor.js';
import {validateFileFiniteProcessCostProfile,fileFiniteProcessCosts,type FileFiniteProcessCostProfile} from './file-finite-process-cost.js';

export interface FileFinitePolicyConfig {
  version:'file-finite-policy.v1'|'file-finite-policy.v2'|'file-finite-policy.v3'|'file-finite-policy.v4'|'file-finite-policy.v5'|'file-finite-policy.v6';world:FileFiniteWorld;
  /** v6: explicit revision-bound host estimates, frozen in original receipts. */
  processCostProfile?:FileFiniteProcessCostProfile;
  /** v2 evaluation-only acquisition ablation; training always uses value. */
  queryControl?:'value'|'none';
  /** v3+: one persisted, predeclared conditional goal-forecast test. */
  forecastGuard?:{version:'conditional-goal-claim.v1';alpha:number;bet:number};
  /** v4+. Sub-budget of the existing query/total budget, never a reward.
   * v5 keeps diagnostic model advice out of the downstream business policy. */
  diagnostic?:{version:'bounded-value-probe.v1';maxQueries:number;maxCost:number};
  /** Host-declared order, contexts and windows; contains no hidden outcomes. */
  pairs:Array<{query:FileChangeTask;goal:FileChangeTask}>;horizon:1|2;
  /** Fixed domain tariff only. CPU/elapsed costs require separate host metering. */
  tariffBudget:number;maxNodes:number;
}
export interface FileFiniteDiagnosticAllowance {
  version:'finite-diagnostic-allowance.v1';maxQueries:number;maxCost:number;
  spentQueries:number;spentCost:number;remainingQueries:number;remainingCost:number;operationIds:string[];
}
type Mode='full'|'frozen'|'reset'|'static'|'shuffled';
type Completed={sourceDecisionId:string;targetDecisionId:string;tariff:number;modelEventId:string|null;exclusion:string|null};
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const insist=(v:unknown,m:string)=>{if(!v)throw Error('finite policy: '+m);};

/** Explicit, bounded opt-in controller. Observed facts and model assumptions are
 * separate: excluding a pair never edits its verified business result. */
export class FileFinitePolicy {
  readonly config:FileFinitePolicyConfig;readonly definitionHash:string;
  private readonly model:FileFiniteEvidence;private completed:Completed[]=[];
  private unavailable:string|null=null;
  constructor(config:FileFinitePolicyConfig,private readonly mode:Mode){
    const v6=config?.version==='file-finite-policy.v6',v4=v6||config?.version==='file-finite-policy.v5'||config?.version==='file-finite-policy.v4',v3=v4||config?.version==='file-finite-policy.v3',v2=v3||config?.version==='file-finite-policy.v2';
    insist(config&&equal(Object.keys(config).sort(),[...(v4?['diagnostic']:[]),...(v3?['forecastGuard']:[]),'horizon','maxNodes','pairs',...(v6?['processCostProfile']:[]),...(v2?['queryControl']:[]),'tariffBudget','version','world'])
      &&(v2?['value','none'].includes(config.queryControl!):config.version==='file-finite-policy.v1'&&mode!=='shuffled'),'invalid definition');
    if(v3){const g=config.forecastGuard;insist(g&&equal(Object.keys(g).sort(),['alpha','bet','version'])&&g.version==='conditional-goal-claim.v1'
      &&Number.isFinite(g.alpha)&&g.alpha>0&&g.alpha<1&&Number.isFinite(g.bet)&&g.bet>0&&g.bet<1,'invalid forecast guard');}
    if(v4){const d=config.diagnostic;insist(d&&equal(Object.keys(d).sort(),['maxCost','maxQueries','version'])&&d.version==='bounded-value-probe.v1'
      &&Number.isSafeInteger(d.maxQueries)&&d.maxQueries>=0&&d.maxQueries<=64&&Number.isFinite(d.maxCost)&&d.maxCost>=0&&d.maxCost<=64*FILE_INFORMATION_COST,'invalid diagnostic budget');}
    this.model=new FileFiniteEvidence(config.world,mode);
    if(v6)validateFileFiniteProcessCostProfile(config.processCostProfile!,config.world.scopes);
    insist([1,2].includes(config.horizon)&&Number.isSafeInteger(config.maxNodes)&&config.maxNodes>0&&config.maxNodes<=50000
      &&Number.isFinite(config.tariffBudget)&&config.tariffBudget>=0&&config.tariffBudget<=1000,'invalid horizon or budget');
    insist(Array.isArray(config.pairs)&&config.pairs.length>0&&config.pairs.length<=64,'invalid finite schedule');
    const ids=new Set<string>();let previousEnd=-1,evaluating=false;
    for(const p of config.pairs){
      const q=p?.query,g=p?.goal;
      insist(p&&equal(Object.keys(p).sort(),['goal','query'])&&q?.purpose==='observation-only'&&!q.evidenceFrom&&q.informationAccess===undefined&&q.evidencePlan
        &&!g?.purpose&&g?.informationAccess==='unavailable'&&!g.evidencePlan&&q.phase===g.phase&&['train','eval'].includes(q.phase)
        &&(v2?!(evaluating&&q.phase==='train'):q.phase==='eval'),'only ordered complete train/eval pairs supported');
      evaluating||=q.phase==='eval';
      if(v6){const c=config.processCostProfile!;insist(c.fittedAt<=q.windowStart&&g.deadlineAt<=c.validUntil&&Object.hasOwn(c.contexts,q.evidencePlan!.context),'process cost profile outside task validity or context');}
      insist(equal(q.evidencePlan!.target,{id:g.id,windowStart:g.windowStart,windowEnd:g.windowEnd,deadlineAt:g.deadlineAt})
        &&equal(g.evidenceFrom,{context:q.evidencePlan!.context,taskId:q.id}),'unbound scheduled continuation');
      for(const t of [q,g]){insist(typeof t.id==='string'&&/^[a-zA-Z0-9._-]{1,96}$/.test(t.id)&&!ids.has(t.id)
        &&[t.windowStart,t.windowEnd,t.deadlineAt].every(n=>Number.isSafeInteger(n)&&n>=0)&&t.windowEnd-t.windowStart===1000
        &&t.deadlineAt>=t.windowEnd&&t.deadlineAt<=t.windowEnd+1000&&t.windowStart>previousEnd,'invalid scheduled identity or window');ids.add(t.id);previousEnd=t.windowEnd;}
    }
    this.config=structuredClone(config);this.definitionHash=hash(this.config);
  }
  validateTask(t:FileChangeTask){const p=this.config.pairs.find(p=>p.query.id===t.id||p.goal.id===t.id);insist(p&&equal(t,t.purpose?p.query:p.goal),'task contradicts frozen future schedule');}
  private index(t:FileChangeTask){this.validateTask(t);const i=this.config.pairs.findIndex(p=>p.query.id===t.id||p.goal.id===t.id);insist(i===this.completed.length,'schedule cursor mismatch');return i;}
  private tariffSpent(){return this.completed.reduce((n,x)=>n+x.tariff,0);}
  private businessAuthorization(status:string,phase:FileChangeTask['phase']){
    const conditional=status==='model-conditional',fixed=this.mode==='static'&&phase==='eval';
    return {version:'finite-business-authorization.v1' as const,scope:'downstream-business-action' as const,
      rule:conditional&&!fixed?'model-epsilon.v1' as const:'fixed-first-scope-epsilon.v1' as const,
      reason:status==='diagnostic-model-conditional'?'diagnostic-observation-only' as const:!conditional?'model-not-authorized' as const:fixed?'static-control' as const:'unrejected-model-conditional' as const,
      predictionBasis:conditional?'original-frozen-model' as const:'unvalidated-half-placeholder' as const,candidateActivated:false as const};
  }
  query(t:FileChangeTask,queryRemaining:number,guard?:ReturnType<ForecastClaimMonitor['diagnostics']>,allowance?:FileFiniteDiagnosticAllowance){
    const v6=this.config.version==='file-finite-policy.v6',v5=v6||this.config.version==='file-finite-policy.v5',v4=v5||this.config.version==='file-finite-policy.v4',v3=v4||this.config.version==='file-finite-policy.v3';
    insist(v3?guard&&guard.alpha===this.config.forecastGuard!.alpha&&guard.bet===this.config.forecastGuard!.bet:guard===undefined,'missing or foreign forecast guard');
    if(v4){const d=this.config.diagnostic!;insist(allowance&&equal(Object.keys(allowance).sort(),['maxCost','maxQueries','operationIds','remainingCost','remainingQueries','spentCost','spentQueries','version'])
      &&allowance.version==='finite-diagnostic-allowance.v1'&&allowance.maxQueries===d.maxQueries&&allowance.maxCost===d.maxCost
      &&Number.isSafeInteger(allowance.spentQueries)&&allowance.spentQueries>=0&&allowance.spentQueries<=d.maxQueries
      &&allowance.spentCost===allowance.spentQueries*FILE_INFORMATION_COST&&allowance.spentCost<=d.maxCost+1e-12
      &&allowance.remainingQueries===d.maxQueries-allowance.spentQueries&&allowance.remainingCost===Math.max(0,d.maxCost-allowance.spentCost)
      &&Array.isArray(allowance.operationIds)&&allowance.operationIds.length===allowance.spentQueries&&new Set(allowance.operationIds).size===allowance.spentQueries
      &&allowance.operationIds.every(id=>/^op1\.[a-f0-9]{64}$/.test(id)),'invalid diagnostic attempt allowance');
    }else insist(allowance===undefined,'unexpected diagnostic allowance');
    const index=this.index(t),future=this.config.pairs.slice(index,index+this.config.horizon).filter(p=>p.query.phase===t.phase),context=t.evidencePlan!.context,remaining=this.config.tariffBudget-this.tariffSpent();
    // Reserve the current pair's worst tariff before either operation begins.
    insist(remaining+1e-12>=2.9,'current pair exceeds remaining tariff budget');
    const queryControl=t.phase==='eval'?this.config.queryControl??'value':'value';
    const rejected=guard?.status==='rejected',diagnosticCapacity=v4&&rejected?Math.min(allowance!.remainingQueries,Math.floor((allowance!.remainingCost+1e-12)/FILE_INFORMATION_COST)):Infinity;
    const model=this.model.snapshot(),planInput={contexts:future.map(p=>p.query.evidencePlan!.context),queryBudget:queryControl==='none'?0:Math.min(queryRemaining,future.length,diagnosticCapacity),creditBudget:Math.max(0,remaining),additionalCostPerPair:0,maxNodes:this.config.maxNodes,
      ...(v6?{processCosts:fileFiniteProcessCosts(this.config.processCostProfile!,future.map(p=>p.query.evidencePlan!.context))}:{})};
    const plan=this.model.plan(planInput,t.phase),goalUnconditional=this.model.forecast(context,undefined,t.phase),conditionals=Object.fromEntries(this.config.world.scopes.map(scope=>[scope,
      {false:this.model.forecast(context,{scope,label:false},t.phase),true:this.model.forecast(context,{scope,label:true},t.phase)}]));
    const diagnosticQuery=!!(v4&&rejected&&guard!.pending===0&&guard!.missing===0&&!this.unavailable&&plan.status==='model-conditional'&&plan.selected&&plan.selected!=='none'&&plan.choices?.[plan.selected].increment!>0);
    const blocked=guard&&guard.status!=='not-rejected'&&!diagnosticQuery;
    const status=diagnosticQuery?'diagnostic-model-conditional' as const:blocked?`forecast-claim-${guard.status}` as const:this.unavailable?'unavailable':plan.status;
    const selected=blocked||this.unavailable?'none':plan.selected??'none';
    const diagnostic=v4?{version:v5?'finite-diagnostic-receipt.v2' as const:'finite-diagnostic-receipt.v1' as const,allowance:structuredClone(allowance!),
      mode:diagnosticQuery?'diagnostic' as const:rejected?'blocked' as const:'inactive' as const,
      reason:diagnosticQuery?'positive-conditional-value-with-bounded-exposure' as const:!rejected?'original-family-not-rejected' as const:queryControl==='none'?'query-control-none' as const:diagnosticCapacity===0?'diagnostic-budget-exhausted' as const:'no-admissible-positive-model-plan' as const,
      authorization:'predeclared-low-risk-inspection-sub-budget' as const,forecastClaimRestored:false as const,policyPromoted:false as const,
      conditionalValue:diagnosticQuery?plan.choices![selected].increment:null,policyValueIdentifiable:false as const,
      // The planner still ranks a hypothetical model-controlled continuation.
      // v5 never spends that value as a guarantee for its fixed business law.
      // The query cannot alter the target; with the same action law its only
      // immediate effect on net value is the declared inspection charge.
      ...(v5?{valuation:{role:'unactivated-model-continuation' as const,costScope:'declared-inspection-tariff-only' as const,
        conditionalOn:'same-on-time-target-and-baseline-action-law' as const,immediateBaselineNetIncrement:diagnosticQuery?-FILE_INFORMATION_COST:null,
        futureLearningBenefit:null,executedPolicyNetAdvantage:null}}:{})}:undefined;
    // A failed horizon calculation cannot authorize a query. The fallback has
    // explicit 0.5 forecasts and the fixed first-scope epsilon business law.
    return {version:v6?'file-finite-policy-receipt.v6' as const:v5?'file-finite-policy-receipt.v5' as const:v4?'file-finite-policy-receipt.v4' as const:v3?'file-finite-policy-receipt.v3' as const:this.config.version==='file-finite-policy.v1'?'file-finite-policy-receipt.v1' as const:'file-finite-policy-receipt.v2' as const,definitionHash:this.definitionHash,status,unavailable:this.unavailable,
      ...(v6?{processCostProfile:structuredClone(this.config.processCostProfile!)}:{}),
      ...(this.config.version!=='file-finite-policy.v1'?{phase:t.phase,queryControl,feedbackControl:this.mode==='shuffled'&&t.phase==='eval'?'past-observed-goal-resample.v1':'factual-feedback'}:{}),
      ...(guard?{forecastGuard:structuredClone(guard)}:{}),
      ...(diagnostic?{diagnostic}:{}),
      ...(v5?{businessAuthorization:this.businessAuthorization(status,t.phase)}:{}),
      modelCursor:{events:model.events.length,prefixHash:hash(model.events),weights:model.weights,status:model.status},
      futureTasks:future,planInput,plan,goalUnconditional,conditionals,selected,
      fallback:'fixed-first-scope-epsilon-with-half-forecasts.v1' as const,tariff:{limit:this.config.tariffBudget,spent:this.tariffSpent(),remaining},
      policyValueIdentifiable:false as const,actualProcessCostsIncluded:false as const};
  }
  choice(t:FileChangeTask,receipt:ReturnType<FileFinitePolicy['query']>,numerator:number,source?:FileChangeRecord){
    this.index(t);const scopes=this.config.world.scopes,isQuery=!!t.evidencePlan,o=source?.information?.observation,v6=this.config.version==='file-finite-policy.v6',v5=v6||this.config.version==='file-finite-policy.v5';
    if(v5){insist(receipt.version===(v6?'file-finite-policy-receipt.v6':'file-finite-policy-receipt.v5')&&receipt.definitionHash===this.definitionHash
      &&equal(receipt.businessAuthorization,this.businessAuthorization(receipt.status,t.phase)),'foreign or inconsistent business authorization');
      insist(receipt.status!=='model-conditional'||receipt.forecastGuard?.status==='not-rejected','rejected forecast cannot authorize business policy');}
    if(v6)insist(equal(receipt.processCostProfile,this.config.processCostProfile),'foreign process cost profile');
    const admissible=!source||!!(source.observation&&source.observation.at<=source.task.deadlineAt
      &&scopes.every(s=>fileDigest(source.baseline[s])!==fileDigest(source.observation!.files[s]))
      &&(source.information!.decision.chosenModel==='none'?source.information!.attempts===0&&!o:o&&o.at>=source.task.windowEnd&&o.at<=source.observation.at
        &&o.bytes===source.observation.files[o.scope]&&o.digest===fileDigest(o.bytes)&&o.qualifies===acceptsFileConfiguration(o.bytes)));
    const forecast=isQuery?receipt.goalUnconditional:o?receipt.conditionals[o.scope]?.[o.qualifies?'true':'false']:receipt.goalUnconditional;
    const conditional=receipt.status==='model-conditional'||receipt.status==='diagnostic-model-conditional'&&(!v5||isQuery);
    const predictions=admissible&&conditional&&forecast?.status==='model-conditional'?(isQuery?forecast.query!:forecast.goal!):Object.fromEntries(scopes.map(s=>[s,.5]));
    const preferred=this.mode==='static'&&t.phase==='eval'||!admissible||!conditional||forecast?.status!=='model-conditional'?scopes[0]:scopes.reduce((a,b)=>predictions[b]>predictions[a]?b:a);
    return {predictions:{...predictions},...sampleFileAction(scopes,preferred,numerator),finiteEvidence:receipt,
      finiteSource:source?{sourceDecisionId:source.information!.decision.id,queryScope:o?.scope??null,queryLabel:o?.qualifies??null,forecastStatus:admissible?v5&&!conditional?'not-authorized-for-business':forecast?.status??'missing-original-forecast':'outside-query-assumptions'}:undefined};
  }
  observe(input:Pick<FileChangeSnapshot,'config'|'records'|'operations'>){
    const [q,g]=input.records;this.index(g.task);insist(input.records.length===2&&equal(q.task,this.config.pairs[this.completed.length].query),'foreign original pair');
    const tariff=q.verdict!.costs.total+g.verdict!.costs.total;insist(Number.isFinite(tariff)&&tariff>=0&&this.tariffSpent()+tariff<=this.config.tariffBudget+1e-12,'actual tariff exceeds reserved budget');
    let eventId:string|null=null,exclusion:string|null=null;
    try{
      const events=readFileFiniteEvidenceEvents(input,this.config.world,g.decision.id);insist(events.length===1,'one actual pair required');
      this.model.observe(events[0],g.decision.context.finiteFeedback as FileFiniteFeedbackDraw|undefined);eventId=events[0].id;
    }catch(error){exclusion=error instanceof Error?error.message:String(error);this.unavailable??=exclusion;}
    this.completed.push({sourceDecisionId:q.information!.decision.id,targetDecisionId:g.decision.id,tariff,modelEventId:eventId,exclusion});
  }
  snapshot(){return {version:'file-finite-policy-state.v1' as const,definitionHash:this.definitionHash,model:this.model.snapshot(),completed:structuredClone(this.completed),tariffSpent:this.tariffSpent(),unavailable:this.unavailable};}
  /** Only for rolling back this owner's uncommitted model transaction. Durable
   * recovery is independently rebuilt by FileChangeDomain from original bytes. */
  rollback(snapshot:ReturnType<FileFinitePolicy['snapshot']>){
    insist(snapshot.version==='file-finite-policy-state.v1'&&snapshot.definitionHash===this.definitionHash,'rollback definition mismatch');
    this.model.restore(snapshot.model);this.completed=structuredClone(snapshot.completed);this.unavailable=snapshot.unavailable;
    insist(equal(this.snapshot(),snapshot),'rollback snapshot mismatch');
  }
}
