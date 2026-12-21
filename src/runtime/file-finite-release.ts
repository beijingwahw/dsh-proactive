import fs from 'node:fs';import path from 'node:path';import {createHash,randomBytes,randomUUID} from 'node:crypto';import {isDeepStrictEqual as equal} from 'node:util';
import {FileChangeDomain,type FileChangeSnapshot,type FileChangeDomainOptions} from './file-change-domain.js';
import {FileFinitePolicy,type FileFinitePolicyConfig} from './file-finite-policy.js';
import {finiteDigest,finiteTemplate,validateFileFiniteBinding,type FileFiniteRunBinding} from './file-finite-binding.js';
import {goalPolicyFingerprint} from '../policy/goal-evidence.js';import type {Policy} from '../policy/policy-types.js';
import {FileFiniteCostJournal} from './file-finite-cost-series.js';
import type {DecisionOutcomeRecord} from './counterfactual-decision-ledger.js';

const insist=(x:unknown,message:string)=>{if(!x)throw Error('finite release: '+message);};
const id=(x:unknown)=>typeof x==='string'&&/^[a-zA-Z0-9._-]{1,96}$/.test(x);
const time=(x:unknown)=>Number.isSafeInteger(x)&&Number(x)>=0;
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
function read(file:string){insist(fs.statSync(file).size<=24*1024*1024&&!fs.lstatSync(file).isSymbolicLink(),'bounded direct state file');return JSON.parse(fs.readFileSync(file,'utf8'));}
function atomic(file:string,value:unknown){const tmp=file+'.'+randomUUID()+'.tmp',data=JSON.stringify(value);insist(Buffer.byteLength(data)<=24*1024*1024,'journal capacity');const fd=fs.openSync(tmp,'wx');try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}try{fs.renameSync(tmp,file);}catch(e){fs.unlinkSync(tmp);throw e;}}
type Template=ReturnType<typeof finiteTemplate>;
/** Conditional initial-state probabilities for an independent trajectory
 * sharing the source law. Entries follow the registered model order. */
type FileFiniteTransfer = {rule:'independent-trajectory.v1';localWeights:number[]};
export interface FileFiniteProgram {
  version:'file-finite-program.v1';policy:Policy;createdAt:number;validUntil:number;pairsPerRun:number;template:Template;
  source:{root:string;sha256:string;tenantId:string;cutoff:number;eventIds:string[];taskIds:string[];tariffCost:number};
  fit:{rule:'new-explicit-prior-original-events.v1'|'cold-context-retrieval.v1'|'transfer-predictive-prior.v1'|'transfer-law-new-trajectory.v1'|'independent-regime-prior.v1';transfer?:FileFiniteTransfer;newPriors:number[];weights:number[];cpuMicros:number;wallMs:number;costScope:'local-fitting-only'};
  /** Original executed parent and its durable run owner; never a new receipt. */
  sourceRun?:FileFiniteSourceRun;
  digest:string;
}
export interface FileFiniteSourceRun {releaseRoot:string;program:FileFiniteProgram}
export interface CompileFileFiniteProgramInput {
  sourceRoot:string;policy:Policy;mode:'full'|'frozen'|'reset'|'static';createdAt:number;validUntil:number;newPriors:number[];
  transfer?:FileFiniteTransfer;
  sourceRun?:FileFiniteSourceRun;
  perRun:{pairs:number;queries:number;tariff:number;forecastAlpha:number};
}
function sourceDomain(root:string,sourceRun?:FileFiniteSourceRun,depth=0){const file=path.join(root,'state.json'),s=read(file) as FileChangeSnapshot,bytes=fs.readFileSync(file);
  insist(!s.outcomeDelivery||s.decisions.policyOutbox?.length===0,'source operational deliveries must be acknowledged before compilation');
  insist(s.config.mode==='full'&&['file-finite-policy.v5','file-finite-policy.v6'].includes(s.config.finiteEvidence?.version??'')&&s.records.length>0&&s.records.length%2===0,'closed original full-learning v5/v6 source required');
  insist(!!s.config.finiteBinding===!!sourceRun,'bound source requires its original executable parent and release owner');
  if(sourceRun){
    insist(depth<8&&equal(Object.keys(sourceRun).sort(),['program','releaseRoot'])&&path.isAbsolute(sourceRun.releaseRoot),'bounded source ancestry');
    validateProgram(sourceRun.program,depth+1);const parent=sourceRun.program,releaseRoot=fs.realpathSync(sourceRun.releaseRoot),release=read(path.join(releaseRoot,'release.json')),binding=s.config.finiteBinding!;
    insist(sourceRun.releaseRoot===releaseRoot&&release.version==='file-finite-release.v1'&&Array.isArray(release.runs)&&Array.isArray(release.registry)&&Array.isArray(release.revisions),'original release owner');
    const runs=release.runs.filter((r:Run)=>r.id===binding.runId),run=runs[0] as Run;
    insist(runs.length===1&&run.initialized===true&&root===path.join(releaseRoot,'run-'+finiteDigest(run.id))&&run.programDigest===parent.digest&&run.policyId===parent.policy.id
      &&release.registry.some((r:{id:string;digest:string})=>r.id===parent.policy.id&&r.digest===parent.digest),'source run is not owned by the declared executed parent');
    const expected:FileFiniteRunBinding={version:'file-finite-run-binding.v1',policyId:parent.policy.id,programDigest:parent.digest,templateDigest:finiteDigest(parent.template),sourceDigest:parent.source.sha256,
      sourceCutoff:parent.source.cutoff,createdAt:run.createdAt,validUntil:parent.validUntil,runId:run.id,purpose:run.trial?'trial':'live',suiteId:run.trial?.suiteId??null};
    insist(equal(binding,expected)&&equal(run.binding,binding)&&equal(run.initial,s.initial)&&equal(s.config,{...parent.template,finiteBinding:binding,finiteEvidence:{...parent.template.finiteEvidence,pairs:run.pairs}})
      &&s.records.length===run.pairs.length*2&&(!run.trial||run.trial.policyId===parent.policy.id),'source receipt, complete run or executable configuration changed');
    validateFileFiniteBinding(binding,s.config);
    let active=release.initialPolicyId,lastAt=0;for(const revision of release.revisions){insist(revision.previous===active&&time(revision.at)&&revision.at>=lastAt,'source release history');active=revision.id;lastAt=revision.at;}
    insist(active===release.activeId&&Number.isSafeInteger(run.releaseSequence)&&run.releaseSequence>=0&&run.releaseSequence<=release.revisions.length,'source release cursor');
    const prior=run.releaseSequence?release.revisions[run.releaseSequence-1]:null,next=release.revisions[run.releaseSequence];
    insist((run.trial||run.policyId===(prior?.id??release.initialPolicyId))&&run.createdAt>=(prior?.at??0)&&(!next||run.createdAt<=next.at),'source actual execution version');
  }
  const options={...s.config,root} as unknown as FileChangeDomainOptions;for(const key of ['actionEntropy','informationEntropy','finiteFeedbackEntropy'] as const)if(options[key])options[key]={...options[key]!,draw:()=>{throw Error('source replay consumed entropy');}};
  const domain=new FileChangeDomain(options);insist(equal(domain.snapshot(),s)&&equal(fs.readFileSync(file),bytes),'source does not replay exactly');
  insist(s.records.every(r=>r.applied||r.closure)&&s.finiteEvidence?.completed.length===s.records.length/2&&s.finiteEvidence.model.events.length===s.records.length/2,'source includes unresolved or excluded pairs');
  return {domain,s,hash:sha(bytes)};
}
function refit(domain:FileChangeDomain,s:FileChangeSnapshot,priors:number[],transfer?:FileFiniteTransfer){
  const world=structuredClone(s.config.finiteEvidence!.world),temporal=world.temporal;
  insist(Array.isArray(priors)&&priors.length===world.models.length,'prior dimension');
  // A new run's initial belief and the environmental renewal distribution
  // are distinct. Bind the source dynamics before replacing its initial prior.
  if(temporal)temporal.redrawWeights??=world.models.map(m=>m.prior);
  world.models.forEach((m,i)=>m.prior=priors[i]);
  const fit=domain.evidenceModelStudy(world).snapshot;
  insist(fit.status==='ready'&&fit.weights,'unavailable fit');
  if(transfer!==undefined){
    const transition=world.transition;
    insist(transition?.estimator==='joint','independent transfer requires a joint transition model');
    const permanent=world.version==='file-finite-evidence-world.v5'?transition?.persistentFamilies:transition?.families;
    insist(permanent,'independent shared-law transfer requires a persistent family');
    insist(transfer&&equal(Object.keys(transfer).sort(),['localWeights','rule'])&&transfer.rule==='independent-trajectory.v1'
      &&Array.isArray(transfer.localWeights)&&transfer.localWeights.length===priors.length
      &&Array.from(transfer.localWeights).every(w=>Number.isFinite(w)&&w>=0&&w<=1),'invalid conditional initial-state probabilities');
    for(const family of new Set(permanent)){
      const indices=permanent!.flatMap((f,i)=>f===family?[i]:[]);
      const sum=indices.reduce((p,i)=>p+transfer.localWeights[i],0);
      insist(Math.abs(sum-1)<1e-12,'conditional probabilities must sum to one within each family');
      const mass=indices.reduce((p,i)=>p+fit.weights![i],0);
      for(const i of indices)world.models[i].prior=mass*transfer.localWeights[i];
    }
    return {world,fit,rule:'transfer-law-new-trajectory.v1' as const};
  }
  // Fresh tasks have their own registered start. A restart of the *same*
  // trajectory recovers its current regime from the existing checkpoint.
  if(world.version==='file-finite-evidence-world.v5')return {world,fit,rule:'independent-regime-prior.v1' as const};
  const dynamics=temporal??world.transition;
  const rule:FileFiniteProgram['fit']['rule']=!dynamics?'new-explicit-prior-original-events.v1':
    dynamics.estimator==='last-pair'?'cold-context-retrieval.v1':'transfer-predictive-prior.v1';
  // An empty successor has no same-context pair it can retrieve. Its first
  // decision must use the declared cold prior, with the source fit kept for audit.
  if(rule!=='cold-context-retrieval.v1')world.models.forEach((m,i)=>m.prior=fit.weights![i]);
  return {world,fit,rule};
}
function validateTemplate(p:{template:Template;pairsPerRun:number}){
  const t=p.template,c=t.finiteEvidence.processCostProfile,at=c?.fittedAt??0,context=c?Object.keys(c.contexts)[0]:'validation',target={id:'validate-g',windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};
  new FileFinitePolicy({...t.finiteEvidence,pairs:[{query:{id:'validate-q',phase:'eval',purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context,target}},goal:{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context,taskId:'validate-q'}}}]},t.mode as 'full');
  if(c)insist(c.tenantId===t.tenantId,'process cost profile tenant');
  insist(Number.isFinite(t.finiteEvidence.tariffBudget)&&t.finiteEvidence.tariffBudget+1e-10>=2.9*p.pairsPerRun+.4*t.informationBudget!,'tariff must reserve all allowed failure and query costs');
}
/** Compiles original closed observations into a new, explicitly versioned
 * program. It grants neither trial authorization nor policy promotion. */
export function compileFileFiniteProgram(input:CompileFileFiniteProgramInput):FileFiniteProgram {
  const root=fs.realpathSync(input.sourceRoot),{domain,s,hash}=sourceDomain(root,input.sourceRun),events=s.finiteEvidence!.model.events,cutoff=events.at(-1)!.at,p=input.perRun;
  insist(time(input.createdAt)&&input.createdAt>=cutoff&&time(input.validUntil)&&input.validUntil>input.createdAt&&id(input.policy?.id),'candidate identity or validity');
  for(let ancestor=input.sourceRun;ancestor;ancestor=ancestor.program.sourceRun)insist(ancestor.program.policy.id!==input.policy.id,'successor requires a new policy identity');
  insist(['full','frozen','reset','static'].includes(input.mode)&&Number.isSafeInteger(p.pairs)&&p.pairs>=1&&p.pairs<=64&&Number.isSafeInteger(p.queries)&&p.queries>=0&&p.queries<=p.pairs&&Number.isFinite(p.tariff)&&p.tariff>=0&&p.tariff<=1000&&p.forecastAlpha>0&&p.forecastAlpha<1,'candidate budget');
  const at=performance.now(),cpu=process.cpuUsage(),{world,fit,rule}=refit(domain,s,input.newPriors,input.transfer),usage=process.cpuUsage(cpu);
  const template=finiteTemplate({...s.config,mode:input.mode,informationBudget:p.queries,actionEntropy:{method:'host-uniform-48.v1',sourceId:'finite-release-host-48.v1'},finiteEvidence:{...s.config.finiteEvidence!,world,tariffBudget:p.tariff,forecastGuard:{...s.config.finiteEvidence!.forecastGuard!,alpha:p.forecastAlpha}}});
  const body:Omit<FileFiniteProgram,'digest'>={version:'file-finite-program.v1',policy:structuredClone(input.policy),createdAt:input.createdAt,validUntil:input.validUntil,pairsPerRun:p.pairs,template,
    source:{root,sha256:hash,tenantId:s.config.tenantId,cutoff,eventIds:events.map(e=>e.id),taskIds:s.records.map(r=>r.task.id),tariffCost:s.records.reduce((n,r)=>n+r.verdict!.costs.total,0)},
    fit:{rule,...(input.transfer?{transfer:structuredClone(input.transfer)}:{}),newPriors:[...input.newPriors],weights:fit.weights!,cpuMicros:usage.user+usage.system,wallMs:performance.now()-at,costScope:'local-fitting-only'},...(input.sourceRun?{sourceRun:structuredClone(input.sourceRun)}:{})};
  validateTemplate(body);return {...body,digest:finiteDigest(body)};
}
export function validateFileFiniteProgram(input:FileFiniteProgram):void {
  validateProgram(input,0);
}
function validateProgram(input:FileFiniteProgram,depth:number):void {
  insist(depth<=8,'bounded source ancestry');
  const {digest,...p}=input;insist(p.version==='file-finite-program.v1'&&id(p.policy?.id),'program version or identity');
  const {domain,s,hash}=sourceDomain(p.source.root,p.sourceRun,depth),events=s.finiteEvidence!.model.events,{world,fit,rule}=refit(domain,s,p.fit.newPriors,p.fit.transfer);
  for(let ancestor=p.sourceRun;ancestor;ancestor=ancestor.program.sourceRun)insist(ancestor.program.policy.id!==p.policy.id,'successor requires a new policy identity');
  insist(digest===finiteDigest(p),'program digest');
  insist(equal(p.source,{root:fs.realpathSync(p.source.root),sha256:hash,tenantId:s.config.tenantId,cutoff:events.at(-1)!.at,eventIds:events.map(e=>e.id),taskIds:s.records.map(r=>r.task.id),tariffCost:s.records.reduce((n,r)=>n+r.verdict!.costs.total,0)}),'original source provenance');
  insist(equal(p.fit.weights,fit.weights)&&equal(p.template.finiteEvidence.world,world)&&p.fit.rule===rule&&p.fit.costScope==='local-fitting-only'&&[p.fit.cpuMicros,p.fit.wallMs].every(n=>Number.isFinite(n)&&n>=0),'refit contradicts source evidence');
  insist(time(p.createdAt)&&p.createdAt>=p.source.cutoff&&time(p.validUntil)&&p.validUntil>p.createdAt&&Number.isSafeInteger(p.pairsPerRun)&&p.pairsPerRun>=1&&p.pairsPerRun<=64&&p.template.tenantId===s.config.tenantId,'program scope');
  insist(['full','frozen','reset','static'].includes(p.template.mode)&&Number.isSafeInteger(p.template.informationBudget)&&p.template.informationBudget!>=0&&p.template.informationBudget!<=p.pairsPerRun,'program control or query budget');
  const expected=finiteTemplate({...s.config,mode:p.template.mode,informationBudget:p.template.informationBudget,actionEntropy:{method:'host-uniform-48.v1',sourceId:'finite-release-host-48.v1'},finiteEvidence:{...s.config.finiteEvidence!,world,tariffBudget:p.template.finiteEvidence.tariffBudget,forecastGuard:{...s.config.finiteEvidence!.forecastGuard!,alpha:p.template.finiteEvidence.forecastGuard!.alpha}}});
  insist(equal(p.template,expected),'program changed fields outside the declared refit');
  validateTemplate(p);
}
export interface FileFiniteReleaseLimits {runs:number;queries:number;tariff:number;forecastAlpha:number}
export interface FileFiniteRunRequest {id:string;pairs:FileFinitePolicyConfig['pairs'];initial:Record<string,string>;trial?:{policyId:string;suiteId:string}}
interface Run extends FileFiniteRunRequest {policyId:string;programDigest:string;createdAt:number;releaseSequence:number;initialized:boolean;binding:FileFiniteRunBinding;outcomeDelivery?:'policy-outbox.v1'}
export interface FileFiniteReleaseState {version:'file-finite-release.v1';registry:Array<{id:string;digest:string}>;limits:FileFiniteReleaseLimits;initialPolicyId:string;activeId:string;revisions:Array<{previous:string;id:string;at:number}>;runs:Run[];costSeries?:{root:string;identityDigest:string}}
export interface FileFiniteProgramAddition {program:FileFiniteProgram;at:number;runCursor:number}
export interface FileFiniteReleaseState {additions?:FileFiniteProgramAddition[]}
export interface FileFiniteReleaseOptions {
  root:string;programs:FileFiniteProgram[];initialPolicyId:string;limits:FileFiniteReleaseLimits;now?:()=>number;
  /** Enable future run outboxes when the host has an idempotent durable consumer. */
  outcomeDelivery?:'policy-outbox.v1';
  actionDraw?:(taskId:string,stage:'prior'|'action')=>number;
  /** Fault-injection/embedded storage must atomically replace release.json. */
  persist?:(state:FileFiniteReleaseState)=>void;
}
/** Release only a dead local owner's dispatch lease. This never retries an
 * operation or infers that a remote/local tool effect did not occur. */
export function recoverAbandonedFileFiniteLease(root:string):void {
  const base=fs.realpathSync(root),guard=path.join(base,'release.recovery.lock'),file=path.join(base,'release.lock');
  const fd=fs.openSync(guard,'wx');try{if(!fs.existsSync(file))return;const bytes=fs.readFileSync(file),owner=JSON.parse(bytes.toString());insist(Number.isSafeInteger(owner.pid)&&owner.pid>0&&typeof owner.owner==='string','invalid lease owner');
    let dead=false;try{process.kill(owner.pid,0);}catch(e){dead=(e as NodeJS.ErrnoException).code==='ESRCH';}insist(dead,'lease owner is alive or cannot be verified');insist(equal(fs.readFileSync(file),bytes),'lease owner changed');fs.unlinkSync(file);
  }finally{fs.closeSync(fd);fs.unlinkSync(guard);}
}
/** One persisted dispatcher per root. Cross-process file leases cover the entire
 * async domain callback; a crash leaves the lease for explicit host recovery.
 * The existing PolicyEvolver supplies independent admission/promotion gates to
 * onDeploy/deploymentState. These actuator ports do not manufacture evidence. */
export class FileFiniteReleaseController {
  private readonly root:string;private readonly file:string;private programs:Map<string,FileFiniteProgram>;private readonly initialPrograms:Map<string,FileFiniteProgram>;private state:FileFiniteReleaseState;private pending=false;
  constructor(private readonly options:FileFiniteReleaseOptions){
    insist(options.outcomeDelivery===undefined||options.outcomeDelivery==='policy-outbox.v1','outcome delivery mode');
    this.root=fs.realpathSync(options.root);this.file=path.join(this.root,'release.json');
    insist(options.programs.length>0&&options.programs.length<=64,'program capacity');this.programs=new Map();
    for(const input of options.programs){const p=structuredClone(input);validateFileFiniteProgram(p);insist(!this.programs.has(p.policy.id),'duplicate policy identity');this.programs.set(p.policy.id,p);}
    this.initialPrograms=new Map(this.programs);
    const limits=options.limits;insist(Number.isSafeInteger(limits.runs)&&limits.runs>0&&limits.runs<=64&&Number.isSafeInteger(limits.queries)&&limits.queries>=0&&limits.queries<=4096&&Number.isFinite(limits.tariff)&&limits.tariff>=0&&limits.tariff<=64000&&Number.isFinite(limits.forecastAlpha)&&limits.forecastAlpha>0&&limits.forecastAlpha<1,'release limits');
    insist(this.programs.has(options.initialPolicyId)&&new Set([...this.programs.values()].map(p=>p.source.tenantId)).size===1,'initial program or tenant');
    const costSeries=this.costSeriesBinding();
    this.state={version:'file-finite-release.v1',registry:[...this.programs.values()].map(p=>({id:p.policy.id,digest:p.digest})),limits:structuredClone(limits),initialPolicyId:options.initialPolicyId,activeId:options.initialPolicyId,revisions:[],runs:[],...(costSeries?{costSeries}:{})};
    const release=this.lease();try{if(fs.existsSync(this.file)){const saved=read(this.file);const adopt=costSeries&&!saved.costSeries&&saved.runs.length===0&&saved.revisions.length===0;if(adopt)saved.costSeries=costSeries;this.programs=this.validateState(saved);this.state=saved;if(adopt)this.commit(saved);}else this.commit(this.state);}finally{release();}
  }
  private now(){const n=this.options.now?.()??Date.now();insist(time(n),'clock');return n;}
  private lease(){const file=path.join(this.root,'release.lock');insist(!fs.existsSync(path.join(this.root,'release.recovery.lock')),'lease recovery in progress');let fd:number;try{fd=fs.openSync(file,'wx');}catch{throw Error('finite release: busy or abandoned lease requires host reconciliation');}
    const bytes=JSON.stringify({pid:process.pid,owner:randomUUID()});try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}catch(e){fs.closeSync(fd);fs.unlinkSync(file);throw e;}fs.closeSync(fd);return ()=>{insist(fs.readFileSync(file,'utf8')===bytes,'lease ownership changed');fs.unlinkSync(file);};
  }
  private refresh(){insist(!this.pending,'persistence acknowledgment pending');const saved=read(this.file);const programs=this.validateState(saved);this.programs=programs;this.state=saved;}
  private commit(next:FileFiniteReleaseState){this.state=structuredClone(next);this.pending=true;if(this.options.persist)this.options.persist(this.snapshot());else atomic(this.file,this.state);insist(equal(read(this.file),this.state),'persistence not confirmed');this.pending=false;}
  private program(id:string,programs=this.programs){const p=programs.get(id);insist(p,'unregistered executable program');return p!;}
  private costSeriesBinding(programs=this.programs){const file=this.root+'.evidence-series.json';if(!fs.existsSync(file))return undefined;const owner=read(file),identity=owner.identity;
    insist(owner.initialized===true&&identity.releaseRoot===this.root&&identity.tenantId===[...programs.values()][0].source.tenantId&&equal(Object.values(identity.programs).sort(),[...programs.values()].map(p=>p.digest).sort()),'durable cost owner or executable definitions');
    return {root:identity.root,identityDigest:finiteDigest(identity)};
  }
  private config(run:Run,programs=this.programs){const p=this.program(run.policyId,programs);return {...p.template,finiteBinding:run.binding,finiteEvidence:{...p.template.finiteEvidence,pairs:run.pairs}} as FileChangeSnapshot['config'];}
  private validateRun(run:Run,programs=this.programs){const p=this.program(run.policyId,programs);insist(id(run.id)&&typeof run.initialized==='boolean'&&run.programDigest===p.digest&&time(run.createdAt)&&run.createdAt>=p.createdAt&&run.createdAt<=p.validUntil&&run.pairs.length===p.pairsPerRun,'run identity or validity');
    insist(run.outcomeDelivery===undefined||run.outcomeDelivery==='policy-outbox.v1','outcome delivery mode');
    const expected:FileFiniteRunBinding={version:'file-finite-run-binding.v1',policyId:p.policy.id,programDigest:p.digest,templateDigest:finiteDigest(p.template),sourceDigest:p.source.sha256,sourceCutoff:p.source.cutoff,createdAt:run.createdAt,validUntil:p.validUntil,runId:run.id,purpose:run.trial?'trial':'live',suiteId:run.trial?.suiteId??null};
    insist(equal(run.binding,expected)&&(!run.trial||run.trial.policyId===run.policyId),'run attribution');const config=this.config(run,programs);validateFileFiniteBinding(run.binding,config);new FileFinitePolicy(config.finiteEvidence!,config.mode as 'full');
    insist(equal(Object.keys(run.initial).sort(),[...config.scopes].sort())&&Object.values(run.initial).every(x=>typeof x==='string'&&x.length<=120000&&Buffer.from(x,'base64').toString('base64')===x),'initial source bytes');
  }
  private validateState(s:FileFiniteReleaseState){insist(s?.version==='file-finite-release.v1'&&equal(s.limits,this.state.limits)&&s.initialPolicyId===this.state.initialPolicyId&&Array.isArray(s.revisions)&&s.revisions.length<=256&&Array.isArray(s.runs)&&s.runs.length<=s.limits.runs,'incompatible release checkpoint');
    const programs=new Map(this.initialPrograms),additions=s.additions??[];insist(Array.isArray(additions)&&programs.size+additions.length<=64&&(!s.additions||s.additions.length>0),'program capacity');
    let addedAt=0,cursor=0;const available=new Map<string,FileFiniteProgramAddition>();
    for(const addition of additions){const p=addition.program;insist(equal(Object.keys(addition).sort(),['at','program','runCursor'])&&time(addition.at)&&addition.at>=addedAt&&Number.isSafeInteger(addition.runCursor)&&addition.runCursor>=cursor&&addition.runCursor<=s.runs.length,'program addition chronology');
      validateFileFiniteProgram(p);insist(!programs.has(p.policy.id)&&p.source.tenantId===[...programs.values()][0].source.tenantId&&addition.at>=p.createdAt&&addition.at<=p.validUntil,'new program identity or scope');
      if(p.sourceRun){const parent=programs.get(p.sourceRun.program.policy.id);insist(parent?.digest===p.sourceRun.program.digest&&p.sourceRun.releaseRoot===this.root,'parent must already be registered with this release owner');
        const index=s.runs.findIndex(r=>path.join(this.root,'run-'+finiteDigest(r.id))===p.source.root);insist(index>=0&&index<addition.runCursor&&s.runs[index].initialized&&s.runs[index].programDigest===parent!.digest,'source run must precede the addition');}
      programs.set(p.policy.id,p);available.set(p.policy.id,addition);addedAt=addition.at;cursor=addition.runCursor;
    }
    insist(equal(s.registry,[...programs.values()].map(p=>({id:p.policy.id,digest:p.digest}))),'registry contradicts immutable programs or additions');
    insist(equal(s.costSeries,this.state.costSeries)&&equal(s.costSeries,this.costSeriesBinding(programs))&&(!s.costSeries||additions.length===0),'durable cost owner missing or changed');
    let active=s.initialPolicyId,at=0;for(const r of s.revisions){this.program(r.id,programs);insist(r.previous===active&&r.id!==active&&time(r.at)&&r.at>=at&&r.at>=(available.get(r.id)?.at??0),'deployment chronology');active=r.id;at=r.at;}insist(active===s.activeId,'active version');
    // A descendant may consume a previous local run. Its source task identities
    // remain owned by that run, rather than being mistaken for a second effect.
    const tasks=new Set([...programs.values()].filter(p=>p.sourceRun?.releaseRoot!==this.root).flatMap(p=>p.source.taskIds)),runs=new Set<string>();let queries=0,tariff=0,alpha=0;
    for(const [index,r]of s.runs.entries()){this.validateRun(r,programs);const addition=available.get(r.policyId);insist(!addition||index>=addition.runCursor&&r.createdAt>=addition.at,'run predates program registration');insist(Number.isSafeInteger(r.releaseSequence)&&r.releaseSequence>=0&&r.releaseSequence<=s.revisions.length,'run release cursor');const revision=r.releaseSequence?s.revisions[r.releaseSequence-1]:null,next=s.revisions[r.releaseSequence];insist((r.trial||r.policyId===(revision?.id??s.initialPolicyId))&&r.createdAt>=(revision?.at??0)&&(!next||r.createdAt<=next.at),'run does not belong to its deployed version');insist(!runs.has(r.id),'duplicate run identity');runs.add(r.id);for(const pair of r.pairs)for(const t of [pair.query,pair.goal]){insist(!tasks.has(t.id),'business operation identity already owned');tasks.add(t.id);}const p=this.program(r.policyId,programs);queries+=p.template.informationBudget!;tariff+=p.template.finiteEvidence.tariffBudget;alpha+=p.template.finiteEvidence.forecastGuard!.alpha;}
    insist(queries<=s.limits.queries&&tariff<=s.limits.tariff+1e-10&&alpha<=s.limits.forecastAlpha+1e-12,'global reservation budget');
    return programs;
  }
  snapshot(){return structuredClone(this.state);}
  /** Registers a verified executable candidate; does not activate or promote it.
   * Existing v1 cost series have a fixed candidate identity and cannot be widened. */
  appendProgram(input:FileFiniteProgram){const release=this.lease();try{
    if(!this.pending)this.refresh();const p=structuredClone(input);validateFileFiniteProgram(p);
    const existing=this.state.registry.find(r=>r.id===p.policy.id);
    if(existing){insist(existing.digest===p.digest,'program identity conflict');if(this.pending){const programs=this.validateState(this.state);this.commit(this.state);this.programs=programs;}return structuredClone(p);}
    insist(!this.pending,'persistence acknowledgment pending');insist(!this.state.costSeries&&!fs.existsSync(this.root+'.evidence-series.json'),'fixed cost series cannot append executable generations');
    const next=this.snapshot();(next.additions??=[]).push({program:p,at:this.now(),runCursor:next.runs.length});next.registry.push({id:p.policy.id,digest:p.digest});
    const programs=this.validateState(next);this.commit(next);this.programs=programs;return structuredClone(p);
  }finally{release();}}
  deploymentPorts(){return {deploymentSetIdempotent:true,onDeploy:(policy:Policy)=>this.onDeploy(policy),deploymentState:()=>this.deploymentState()};}
  deploymentState(){if(this.pending)return {id:this.state.activeId,confirmed:false};const release=this.lease();try{this.refresh();return {id:this.state.activeId,confirmed:true};}finally{release();}}
  onDeploy(policy:Policy){const release=this.lease();try{if(!this.pending)this.refresh();const p=this.program(policy.id);insist(goalPolicyFingerprint(p.policy)===goalPolicyFingerprint(policy),'policy differs from executable program');
    if(this.state.activeId===policy.id){if(this.pending)this.commit(this.state);return;}insist(this.now()>=p.createdAt&&this.now()<=p.validUntil,'deployment outside program validity');
    const next=this.snapshot();next.revisions.push({previous:next.activeId,id:policy.id,at:this.now()});next.activeId=policy.id;this.validateState(next);this.commit(next);
  }finally{release();}}
  private checkCostReservation(request:FileFiniteRunRequest){
    const file=this.root+'.evidence-series.json';if(!fs.existsSync(file))return;
    const owner=read(file);insist(owner.initialized===true&&owner.identity.releaseRoot===this.root&&request.trial,'continuing deployment requires a registered cost-owned trial');
    const identity=owner.identity,journal=new FileFiniteCostJournal({root:identity.root,releaseRoot:this.root,limits:identity.limits,...(identity.collectionBudgetRoot?{collectionBudgetRoot:identity.collectionBudgetRoot}:{})},identity.tenantId,identity.programs),entry=journal.entry(request.trial!.suiteId);
    insist(entry.status==='reserved','new work requires an unsettled resource reservation');const plan=read(path.join(entry.root,'plan.json'));
    const registration=read(path.join(entry.root,'registration.json'));
    insist(entry.planDigest===finiteDigest(plan)&&registration.digest===entry.planDigest&&registration.seriesSequence===entry.sequence&&equal(registration.plan,plan)&&plan.series.releaseRoot===this.root&&this.now()>=registration.at&&this.now()>=plan.registeredAt&&this.now()<=plan.validUntil,'frozen series registration and validity');
    const run=plan.runs.find((r:any)=>r.id===request.id);insist(run&&equal(run.pairs,request.pairs)&&equal(run.initial,request.initial)&&plan.programs[run.role].policy.id===request.trial!.policyId&&this.program(request.trial!.policyId).digest===plan.programs[run.role].digest,'run is not in the registered cost reservation');
  }
  reserveRun(request:FileFiniteRunRequest){const release=this.lease();try{insist(request&&equal(Object.keys(request).sort(),['id','initial','pairs',...(request.trial?['trial']:[])])&&(!request.trial||equal(Object.keys(request.trial).sort(),['policyId','suiteId'])),'invalid run request');if(!this.pending)this.refresh();const old=this.state.runs.find(r=>r.id===request.id);
    if(old){insist(equal({id:old.id,pairs:old.pairs,initial:old.initial,...(old.trial?{trial:old.trial}:{})},request),'run identity conflict');if(this.pending)this.commit(this.state);return structuredClone(old);}
    insist(!this.pending,'persistence acknowledgment pending');this.checkCostReservation(request);const p=this.program(request.trial?.policyId??this.state.activeId),createdAt=this.now();
    const run:Run={...structuredClone(request),policyId:p.policy.id,programDigest:p.digest,createdAt,releaseSequence:this.state.revisions.length,initialized:false,binding:{version:'file-finite-run-binding.v1',policyId:p.policy.id,programDigest:p.digest,templateDigest:finiteDigest(p.template),sourceDigest:p.source.sha256,sourceCutoff:p.source.cutoff,createdAt,validUntil:p.validUntil,runId:request.id,purpose:request.trial?'trial':'live',suiteId:request.trial?.suiteId??null}};
    if(this.options.outcomeDelivery)run.outcomeDelivery=this.options.outcomeDelivery;
    const next=this.snapshot();next.runs.push(run);this.validateState(next);this.commit(next);return structuredClone(run);
  }finally{release();}}
  async withRun<T>(id:string,work:(domain:FileChangeDomain)=>T|Promise<T>):Promise<T>{const release=this.lease();try{this.refresh();const run=this.state.runs.find(r=>r.id===id);insist(run,'run must be durably reserved');const dir=path.join(this.root,'run-'+finiteDigest(id));
    fs.mkdirSync(dir,{recursive:true});insist(fs.realpathSync(dir)===dir&&!fs.lstatSync(dir).isSymbolicLink(),'direct run directory');const input=path.join(dir,'input');fs.mkdirSync(input,{recursive:true});insist(fs.realpathSync(input)===input&&!fs.lstatSync(input).isSymbolicLink(),'direct input directory');
    const state=path.join(dir,'state.json');if(!fs.existsSync(state)){insist(!run!.initialized&&(!fs.existsSync(path.join(dir,'artifacts'))||fs.readdirSync(path.join(dir,'artifacts')).length===0),'missing checkpoint with possible effects');insist(this.now()<=run!.binding.validUntil,'expired new run');for(const [scope,bytes]of Object.entries(run!.initial)){const file=path.join(input,scope+'.txt'),initial=Buffer.from(bytes,'base64');if(fs.existsSync(file))insist(!fs.lstatSync(file).isSymbolicLink()&&equal(fs.readFileSync(file),initial),'uninitialized input differs');else fs.writeFileSync(file,initial,{flag:'wx'});}}
    const options:FileChangeDomainOptions={...this.config(run!),finiteFeedbackEntropy:undefined,informationEntropy:undefined,root:dir,now:()=>this.now(),actionEntropy:{method:'host-uniform-48.v1',sourceId:'finite-release-host-48.v1',draw:(task,stage)=>this.options.actionDraw?.(task,stage)??randomBytes(6).readUIntBE(0,6)}};
    const domain=new FileChangeDomain(options);insist(equal(domain.snapshot().initial,run!.initial),'run initial state changed');
    if(run!.outcomeDelivery){
      const s=domain.snapshot();insist(!run!.initialized&&s.records.length===0||s.outcomeDelivery?.fromSequence===0,'missing original run outcome delivery');
      if(!s.outcomeDelivery)domain.enableOutcomeDelivery();
    }
    if(!run!.initialized){const initial=domain.snapshot();insist(initial.records.length===0&&initial.operations.records.length===0,'unacknowledged initialization contains effects');if(!fs.existsSync(state))atomic(state,initial);const next=this.snapshot();next.runs.find(r=>r.id===id)!.initialized=true;this.commit(next);}
    return await work(domain);
  }finally{release();}}
  /** Deliver outside the dispatch lease so a consumer may roll back deployment.
   * The consumer must persist idempotently by original decision/event identity.
   * Trial results are explicitly marked; tool completion cannot certify goals. */
  async drainRunOutcomes(id:string,consumer:(event:DecisionOutcomeRecord,binding:FileFiniteRunBinding)=>void,limit=256):Promise<number>{
    insist(typeof consumer==='function'&&Number.isSafeInteger(limit)&&limit>0,'outcome consumer or limit');
    const pending=await this.withRun(id,d=>({events:d.pendingOutcomeDeliveries(limit),binding:structuredClone(d.snapshot().config.finiteBinding!)}));let count=0;
    for(const event of pending.events){
      const executedVersion=event.taskType==='file-observation-choice'?pending.binding.policyId+'/finite-query.v1':pending.binding.policyId;
      insist(event.decision?.policyVersion===executedVersion,'event differs from actual executed version');
      const result=consumer(structuredClone(event),structuredClone(pending.binding)) as unknown;
      if(result&&typeof result==='object'&&'then' in result){void Promise.resolve(result).catch(()=>undefined);throw Error('finite release: outcome consumer must acknowledge synchronously');}
      await this.withRun(id,d=>d.acknowledgeOutcomeDelivery(event));count++;
    }
    return count;
  }
  /** A bounded batch consumer runs outside the dispatch lease. A partial
   * consumer commit or lost acknowledgement replays the whole unacknowledged
   * batch: durable per-event deduplication is still the consumer's contract. */
  async drainRunOutcomeBatch(id:string,consumer:(events:DecisionOutcomeRecord[],binding:FileFiniteRunBinding)=>void,limit=256):Promise<number>{
    insist(typeof consumer==='function'&&Number.isSafeInteger(limit)&&limit>0&&limit<=256,'outcome batch consumer or limit');
    const pending=await this.withRun(id,d=>({events:d.pendingOutcomeDeliveries(limit),binding:structuredClone(d.snapshot().config.finiteBinding!)}));
    if(!pending.events.length)return 0;
    for(const event of pending.events){
      const executedVersion=event.taskType==='file-observation-choice'?pending.binding.policyId+'/finite-query.v1':pending.binding.policyId;
      insist(event.decision?.policyVersion===executedVersion,'event differs from actual executed version');
    }
    const result=consumer(structuredClone(pending.events),structuredClone(pending.binding)) as unknown;
    if(result&&(typeof result==='object'||typeof result==='function')&&'then' in result){void Promise.resolve(result).catch(()=>undefined);throw Error('finite release: outcome batch consumer must acknowledge synchronously');}
    await this.withRun(id,d=>d.acknowledgeOutcomeDeliveries(pending.events));
    return pending.events.length;
  }
}
