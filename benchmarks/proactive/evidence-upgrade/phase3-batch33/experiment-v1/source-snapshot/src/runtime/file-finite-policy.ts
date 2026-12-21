import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {FileFiniteEvidence,type FileFiniteWorld} from './file-finite-evidence.js';
import {readFileFiniteEvidenceEvents} from './file-finite-evidence-study.js';
import {sampleFileAction} from './file-action-sampling.js';
import {fileDigest,acceptsFileConfiguration,type FileChangeTask,type FileChangeRecord} from './file-change-contract.js';
import type {FileChangeSnapshot} from './file-change-domain.js';
import type {FileFiniteFeedbackDraw} from './file-finite-feedback.js';

export interface FileFinitePolicyConfig {
  version:'file-finite-policy.v1'|'file-finite-policy.v2';world:FileFiniteWorld;
  /** v2 evaluation-only acquisition ablation; training always uses value. */
  queryControl?:'value'|'none';
  /** Host-declared order, contexts and windows; contains no hidden outcomes. */
  pairs:Array<{query:FileChangeTask;goal:FileChangeTask}>;horizon:1|2;
  /** Fixed domain tariff only. CPU/elapsed costs require separate host metering. */
  tariffBudget:number;maxNodes:number;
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
    const v2=config?.version==='file-finite-policy.v2';
    insist(config&&equal(Object.keys(config).sort(),['horizon','maxNodes','pairs',...(v2?['queryControl']:[]),'tariffBudget','version','world'])
      &&(v2?['value','none'].includes(config.queryControl!):config.version==='file-finite-policy.v1'&&mode!=='shuffled'),'invalid definition');
    this.model=new FileFiniteEvidence(config.world,mode);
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
  query(t:FileChangeTask,queryRemaining:number){
    const index=this.index(t),future=this.config.pairs.slice(index,index+this.config.horizon).filter(p=>p.query.phase===t.phase),context=t.evidencePlan!.context,remaining=this.config.tariffBudget-this.tariffSpent();
    // Reserve the current pair's worst tariff before either operation begins.
    insist(remaining+1e-12>=2.9,'current pair exceeds remaining tariff budget');
    const queryControl=t.phase==='eval'?this.config.queryControl??'value':'value';
    const model=this.model.snapshot(),planInput={contexts:future.map(p=>p.query.evidencePlan!.context),queryBudget:queryControl==='none'?0:Math.min(queryRemaining,future.length),creditBudget:Math.max(0,remaining),additionalCostPerPair:0,maxNodes:this.config.maxNodes};
    const plan=this.model.plan(planInput,t.phase),goalUnconditional=this.model.forecast(context,undefined,t.phase),conditionals=Object.fromEntries(this.config.world.scopes.map(scope=>[scope,
      {false:this.model.forecast(context,{scope,label:false},t.phase),true:this.model.forecast(context,{scope,label:true},t.phase)}]));
    const status=this.unavailable?'unavailable':plan.status;
    const selected=this.unavailable?'none':plan.selected??'none';
    // A failed horizon calculation cannot authorize a query. The fallback has
    // explicit 0.5 forecasts and the fixed first-scope epsilon business law.
    return {version:this.config.version==='file-finite-policy.v1'?'file-finite-policy-receipt.v1' as const:'file-finite-policy-receipt.v2' as const,definitionHash:this.definitionHash,status,unavailable:this.unavailable,
      ...(this.config.version==='file-finite-policy.v2'?{phase:t.phase,queryControl,feedbackControl:this.mode==='shuffled'&&t.phase==='eval'?'past-observed-goal-resample.v1':'factual-feedback'}:{}),
      modelCursor:{events:model.events.length,prefixHash:hash(model.events),weights:model.weights,status:model.status},
      futureTasks:future,planInput,plan,goalUnconditional,conditionals,selected,
      fallback:'fixed-first-scope-epsilon-with-half-forecasts.v1' as const,tariff:{limit:this.config.tariffBudget,spent:this.tariffSpent(),remaining},
      policyValueIdentifiable:false as const,actualProcessCostsIncluded:false as const};
  }
  choice(t:FileChangeTask,receipt:ReturnType<FileFinitePolicy['query']>,numerator:number,source?:FileChangeRecord){
    this.index(t);const scopes=this.config.world.scopes,isQuery=!!t.evidencePlan,o=source?.information?.observation;
    const admissible=!source||!!(source.observation&&source.observation.at<=source.task.deadlineAt
      &&scopes.every(s=>fileDigest(source.baseline[s])!==fileDigest(source.observation!.files[s]))
      &&(source.information!.decision.chosenModel==='none'?source.information!.attempts===0&&!o:o&&o.at>=source.task.windowEnd&&o.at<=source.observation.at
        &&o.bytes===source.observation.files[o.scope]&&o.digest===fileDigest(o.bytes)&&o.qualifies===acceptsFileConfiguration(o.bytes)));
    const forecast=isQuery?receipt.goalUnconditional:o?receipt.conditionals[o.scope]?.[o.qualifies?'true':'false']:receipt.goalUnconditional;
    const predictions=admissible&&receipt.status==='model-conditional'&&forecast?.status==='model-conditional'?(isQuery?forecast.query!:forecast.goal!):Object.fromEntries(scopes.map(s=>[s,.5]));
    const preferred=this.mode==='static'&&t.phase==='eval'||!admissible||receipt.status!=='model-conditional'||forecast?.status!=='model-conditional'?scopes[0]:scopes.reduce((a,b)=>predictions[b]>predictions[a]?b:a);
    return {predictions:{...predictions},...sampleFileAction(scopes,preferred,numerator),finiteEvidence:receipt,
      finiteSource:source?{sourceDecisionId:source.information!.decision.id,queryScope:o?.scope??null,queryLabel:o?.qualifies??null,forecastStatus:admissible?forecast?.status??'missing-original-forecast':'outside-query-assumptions'}:undefined};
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
