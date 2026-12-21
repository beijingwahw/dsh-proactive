import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {goalPolicyFingerprint,type GoalEvidenceMetric,type GoalEvidenceProvider,type GoalEvidenceVerdict} from '../policy/goal-evidence.js';
import type {Policy} from '../policy/policy-types.js';
import type {FileFiniteProgram} from './file-finite-release.js';
import type {FileFinitePolicyConfig} from './file-finite-policy.js';
import {auditFileFiniteControlState} from './finite-evidence-audit/file-finite-control-audit.mjs';
import {scoreProcessTree} from './finite-evidence-audit/process-tree-cost.mjs';
import {FileFiniteCostJournal,type FileFiniteCostSeries,type FileFiniteResourceTotals} from './file-finite-cost-series.js';
import {FileCollectionBudget} from './file-collection-budget.js';

export const FILE_FINITE_SUITE_METRIC:GoalEvidenceMetric=Object.freeze({id:'file-finite-lifecycle-net.v1',unit:'work-credit',aggregation:'sum-per-fixed-suite',negativeValue:'verified evaluation benefits minus source tariffs and measured source, fit, execution and audit worker lifetimes; shared costs split equally'});
type Role='candidate'|'baseline';
type Inventory=Record<string,string>;
export interface FileFiniteGoalSuitePlan {
 version:'file-finite-goal-suite.v1'|'file-finite-goal-suite.v2'|'file-finite-goal-suite.v3';id:string;phase:'admission'|'promotion';registeredAt:number;validUntil:number;classification:string;
 /** v2 assigns new costs to their first owning suite and carries all past spend. */
 series?:FileFiniteCostSeries;
 collection?:{budgetRoot:string;attemptId:string};
 programs:Record<Role,FileFiniteProgram>;minimumNetGain:number;sharedCostAllocation:'equal-split';
 budgetPerRole:{cpuMs:number;wallMs:number;credits:number;queries:number;actions:number;modelTokens:0};
 runs:Array<{id:string;role:Role;pairs:FileFinitePolicyConfig['pairs'];initial:Inventory;expected:Array<{query:Inventory;goal:Inventory}>}>;
 costStages:Array<{id:string;kind:'source'|'fit'|'run'|'audit'|'coordinator';role:Role|'shared';subject:string;request:{version:'process-tree-request.v1';executable:string;args:string[];cwd:string;budget:{cpuMs:number;wallMs:number};pollMs:number}}>;
}
const roles:Role[]=['baseline','candidate'];
const sha=(x:string|Buffer)=>createHash('sha256').update(x).digest('hex');
function canonical(x:unknown):unknown {return Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonical(v)])):x;}
const digest=(x:unknown)=>sha(JSON.stringify(canonical(x)));
const insist=(c:unknown,m:string)=>{if(!c)throw Error('finite goal evidence: '+m);};
const same=(a:unknown,b:unknown,m:string)=>insist(equal(a,b),m);
const near=(a:number,b:number)=>insist(Number.isFinite(a)&&Math.abs(a-b)<=1e-9*Math.max(1,Math.abs(b)),'numeric evidence mismatch');
const id=(x:unknown)=>typeof x==='string'&&/^[a-zA-Z0-9._-]{1,96}$/.test(x);
const time=(x:unknown)=>Number.isSafeInteger(x)&&Number(x)>=0;
function read(file:string):any {const s=fs.lstatSync(file);insist(s.isFile()&&!s.isSymbolicLink()&&s.size<=24*1024*1024,'bounded direct evidence file');return JSON.parse(fs.readFileSync(file,'utf8'));}
function write(file:string,value:unknown){const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function checkOperations(state:any,root:string,load:(file:string)=>any){
 const expected:string[]=[];
 for(let i=0;i<state.records.length;i++){
  const r=state.records[i],information=i%2===0;
  if(information&&!r.information.attempts)continue;
  const operationId=information?r.information.operationId:r.operationId;
  const stable='op1.'+sha(JSON.stringify([state.config.tenantId,r.task.id,information?'inspect-config-v1':'verify-valid-config-v1']));
  insist(operationId===stable,'stable operation identity');expected.push(operationId);
  const artifact=load(path.join(root,'artifacts',operationId+'.json'));
  same(artifact,information?r.information.observation:JSON.parse(r.observation.artifact),'actual effect artifact');
 }
 same(state.operations.records.map((o:any)=>o.id).sort(),expected.sort(),'no uncharged or unknown extra operations');
}

/** A trusted-host, fixed-suite gate. Shared audit code is independent of the
 * executable learner/planner. Host OS reports are a trust boundary, not remotely
 * attestable receipts. Agent-reported scores and local fit timers are insufficient.
 * Final host certification itself is outside the measured lifecycle worker envelope. */
export class FileFiniteGoalEvidenceProvider implements GoalEvidenceProvider {
 readonly metric=FILE_FINITE_SUITE_METRIC;
 private readonly paths:Record<'admission'|'promotion',string>;
 constructor(paths:Record<'admission'|'promotion',string>,private readonly options:{now?:()=>number}={}){
  this.paths={admission:path.resolve(paths.admission),promotion:path.resolve(paths.promotion)};
 }
 private now(){const at=this.options.now?.()??Date.now();insist(time(at),'host clock');return at;}
 private journal(p:FileFiniteGoalSuitePlan){return new FileFiniteCostJournal(p.series!,p.programs.baseline.source.tenantId,Object.fromEntries(roles.map(r=>[r,p.programs[r].digest])));}
 private predecessor(p:FileFiniteGoalSuitePlan,j:FileFiniteCostJournal){
  if(!p.series?.predecessorId)return null;
  const old=j.entry(p.series.predecessorId);insist(old.status==='settled'&&old.receipt?.verdict.status==='accepted','unsettled or rejected predecessor');
  const plan=read(path.join(old.root,'plan.json')) as FileFiniteGoalSuitePlan;
  same(plan.programs,p.programs,'historical programs cannot be changed');
  insist(plan.version===p.version&&plan.series?.root===p.series.root&&plan.series.releaseRoot===p.series.releaseRoot&&old.receipt!.at<=p.registeredAt,'same series and chronological evidence');
  const provider=new FileFiniteGoalEvidenceProvider({admission:old.root,promotion:old.root},{now:()=>old.receipt!.at});
  same(provider.evaluate(plan.programs.candidate.policy,plan.programs.baseline.policy,plan.phase),old.receipt!.verdict,'historical results and costs must still verify');
  return old;
 }
 private reservation(p:FileFiniteGoalSuitePlan):FileFiniteResourceTotals {
  const outer=p.costStages.find(s=>s.kind==='coordinator')!,b=outer.request.budget;
  let tariff=0,queries=0,actions=0;
  for(const r of p.runs){const program=p.programs[r.role];tariff+=program.template.finiteEvidence.tariffBudget-.6*program.pairsPerRun;queries+=program.template.informationBudget!;actions+=program.pairsPerRun;}
  if(!p.series?.predecessorId)for(const s of p.costStages.filter(s=>s.kind==='source')){
   const program=Object.values(p.programs).find(x=>x.source.sha256===s.subject)!;
   const a=auditFileFiniteControlState(read(path.join(program.source.root,'state.json')));tariff+=a.tariffCost-.6*a.pairs;queries+=a.queries;actions+=a.pairs;
  }
  return {cpuMs:b.cpuMs,wallMs:b.wallMs,credits:tariff+.001*b.cpuMs+.0001*b.wallMs,queries,actions,modelTokens:0};
 }
 private validatePlan(p:FileFiniteGoalSuitePlan){
  insist(p&&['file-finite-goal-suite.v1','file-finite-goal-suite.v2','file-finite-goal-suite.v3'].includes(p.version)&&id(p.id)&&['admission','promotion'].includes(p.phase)&&time(p.registeredAt)&&time(p.validUntil)&&p.validUntil>p.registeredAt&&typeof p.classification==='string'&&p.classification.length>0,'suite identity and validity');
  insist(p.version!=='file-finite-goal-suite.v1'?p.series&&path.isAbsolute(p.series.root)&&path.isAbsolute(p.series.releaseRoot)&&(p.series.predecessorId? id(p.series.predecessorId)&&p.phase==='promotion':p.phase==='admission'):p.series===undefined,'versioned continuing-series contract');
  insist(p.version==='file-finite-goal-suite.v3'?p.collection&&id(p.collection.attemptId)&&path.isAbsolute(p.collection.budgetRoot)&&p.series!.collectionBudgetRoot===p.collection.budgetRoot:p.collection===undefined&&p.series?.collectionBudgetRoot===undefined,'versioned prelaunch collection contract');
  const continuing=!!p.series?.predecessorId;
  insist(p.sharedCostAllocation==='equal-split'&&Number.isFinite(p.minimumNetGain)&&p.minimumNetGain>=0,'cost allocation or threshold');
  same(Object.keys(p.programs).sort(),['baseline','candidate'],'two frozen policies');
  insist(p.programs.candidate.policy.id!==p.programs.baseline.policy.id&&p.programs.candidate.source.tenantId===p.programs.baseline.source.tenantId,'policy identity and tenant');
  const b=p.budgetPerRole;insist(b.modelTokens===0&&[b.cpuMs,b.wallMs,b.credits].every(n=>Number.isFinite(n)&&n>0)&&[b.queries,b.actions].every(n=>Number.isSafeInteger(n)&&n>=0),'same bounded resources');
  insist(Array.isArray(p.runs)&&p.runs.length>=2&&p.runs.length<=32&&new Set(p.runs.map(r=>r.id)).size===p.runs.length,'bounded independent runs');
  const tasks=new Set<string>(roles.flatMap(r=>p.programs[r].source.taskIds));for(const r of p.runs){insist(id(r.id)&&roles.includes(r.role)&&r.pairs.length===p.programs[r.role].pairsPerRun&&r.expected.length===r.pairs.length,'fixed run');for(const pair of r.pairs)for(const t of [pair.query,pair.goal]){insist(!tasks.has(t.id)&&t.phase==='eval'&&t.windowStart>=p.registeredAt&&t.deadlineAt<=p.validUntil,'future distinct evaluation tasks');tasks.add(t.id);}}
  const a=p.runs.filter(r=>r.role==='candidate'),z=p.runs.filter(r=>r.role==='baseline');insist(a.length===z.length,'balanced fixed suite');
  for(let i=0;i<a.length;i++){same(a[i].initial,z[i].initial,'matched initial states');same(a[i].expected,z[i].expected,'matched external outcomes');same(a[i].pairs.map(x=>x.query.evidencePlan?.context),z[i].pairs.map(x=>x.query.evidencePlan?.context),'matched visible contexts');}
  insist(p.costStages.length>=(continuing?4:7)&&p.costStages.length<=72&&new Set(p.costStages.map(s=>s.id)).size===p.costStages.length,'bounded unique cost stages');
  for(const s of p.costStages){insist(id(s.id)&&['source','fit','run','audit','coordinator'].includes(s.kind)&&['shared',...roles].includes(s.role)&&typeof s.subject==='string','stage identity');const q=s.request;insist(q?.version==='process-tree-request.v1'&&path.isAbsolute(q.executable)&&path.isAbsolute(q.cwd)&&Array.isArray(q.args)&&q.args.every(x=>typeof x==='string')&&[q.budget.cpuMs,q.budget.wallMs].every(n=>Number.isFinite(n)&&n>0),'frozen OS request');}
  const fit=p.costStages.filter(s=>s.kind==='fit'),run=p.costStages.filter(s=>s.kind==='run'),audit=p.costStages.filter(s=>s.kind==='audit'),source=p.costStages.filter(s=>s.kind==='source');
  same(fit.map(s=>[s.role,s.subject]).sort(),continuing?[]:roles.map(r=>[r,p.programs[r].digest]).sort(),'one complete fit worker per policy, or already owned historical fit');
  same(run.map(s=>[s.role,s.subject]).sort(),p.runs.map(r=>[r.role,r.id]).sort(),'one complete worker per run');
  insist(audit.length===1&&audit[0].role==='shared'&&audit[0].subject===p.id,'measured independent audit worker');
  const coordinator=p.costStages.filter(s=>s.kind==='coordinator');insist(coordinator.length===1&&coordinator[0]===p.costStages.at(-1)&&coordinator[0].role==='shared'&&coordinator[0].subject===p.id,'one outer lifecycle envelope is required last');
  const common=p.programs.candidate.source.sha256===p.programs.baseline.source.sha256;
  same(source.map(s=>[s.role,s.subject]).sort(),continuing?[]:common?[['shared',p.programs.baseline.source.sha256]]:roles.map(r=>[r,p.programs[r].source.sha256]).sort(),'source acquisition charged once');
 }
 registerPlan(input:FileFiniteGoalSuitePlan):void {
  const p=structuredClone(input);this.validatePlan(p);const dir=this.paths[p.phase],file=path.join(dir,'plan.json'),registration=path.join(dir,'registration.json');
  if(fs.existsSync(registration)){same(read(registration).plan,p,'immutable registration');same(read(file),p,'registered plan copy');return;}
  if(!p.series)insist(!fs.existsSync(path.join(dir,'release')),'register before collecting runs');
  const at=this.now();insist(p.registeredAt<=at&&at<p.validUntil,'registration window');
  if(p.collection){const budget=FileCollectionBudget.open(p.collection.budgetRoot,()=>this.now()),a=budget.checkBinding(p.collection.attemptId,p.programs.baseline.source.tenantId,dir,p.costStages.at(-1)!.request),r=this.reservation(p);
   insist(a.state==='launch-claimed'&&a.launchAt!<=p.registeredAt,'collection must be authorized before source acquisition and suite registration');
   insist(r.queries<=a.toolBudget.queries&&r.actions<=a.toolBudget.actions&&r.credits-.001*r.cpuMs-.0001*r.wallMs<=a.toolBudget.tariff+1e-9,'frozen trial fits prelaunch tool budget');
  }
  let seriesSequence:number|undefined;
  if(p.series){
   const j=this.journal(p);this.predecessor(p,j);
   const releaseFile=path.join(p.series.releaseRoot,'release.json');
   if(fs.existsSync(releaseFile)){const release=read(releaseFile),known=p.series.predecessorId?j.snapshot().entries:[];
    insist(release.runs.every((r:any)=>r.trial&&known.some(e=>e.id===r.binding.suiteId)),'unaccounted live or trial run');
    insist(p.runs.every(r=>!release.runs.some((old:any)=>old.id===r.id||old.pairs.some((pair:any)=>r.pairs.some(t=>[t.query.id,t.goal.id].some(id=>[pair.query.id,pair.goal.id].includes(id)))))),'register before new business runs');
   }
   seriesSequence=j.reserve({id:p.id,root:dir,planDigest:digest(p),phase:p.phase,predecessorId:p.series.predecessorId??null,reserved:this.reservation(p)}).sequence;
  }
  fs.mkdirSync(dir,{recursive:true});if(fs.existsSync(file))same(read(file),p,'pending registration');else write(file,p);
  write(registration,{version:'file-finite-goal-registration.v1',at,plan:p,digest:digest(p),...(p.series?{seriesSequence}:{})});
 }
 evaluate(candidate:Policy,baseline:Policy,phase:GoalEvidenceVerdict['phase']):GoalEvidenceVerdict {
  const dir=this.paths[phase],digests:string[]=[];let evidenceId=`missing-${phase}`;
  const unavailable=(reason:string):GoalEvidenceVerdict=>({evidenceId,phase,status:'unidentifiable',candidateFingerprint:goalPolicyFingerprint(candidate),baselineFingerprint:goalPolicyFingerprint(baseline),metric:this.metric,scope:'fixed-task-suite',evidenceDigest:digest(digests),reason:reason.slice(0,4000),window:{start:0,end:0},decisionIds:[],budgetVerified:false});
  const load=(file:string,bind=true)=>{const x=read(file);if(bind)digests.push(sha(fs.readFileSync(file)));return x;};
  try{
   const p=load(path.join(dir,'plan.json')) as FileFiniteGoalSuitePlan;this.validatePlan(p);evidenceId=p.id;const registration=load(path.join(dir,'registration.json'));
   same(registration.plan,p,'immutable plan');insist(registration.version==='file-finite-goal-registration.v1'&&registration.digest===digest(p)&&time(registration.at)&&registration.at>=p.registeredAt&&registration.at<p.validUntil,'original registration');insist(p.phase===phase,'suite phase');
   const journal=p.series?this.journal(p):null;
   const collection=p.collection?FileCollectionBudget.open(p.collection.budgetRoot,()=>this.now()):null;
   let collectorFailed=false;
   if(collection){const a=collection.checkBinding(p.collection!.attemptId,p.programs.baseline.source.tenantId,dir,p.costStages.at(-1)!.request);insist(a.launchAt!<=p.registeredAt,'original prelaunch time');const observed=collection.observe(a.id);insist(observed.process,'complete collection process required');collectorFailed=observed.process!.success===false;same(observed.process!.report,load(path.join(dir,'costs',p.costStages.at(-1)!.id,'report.json')),'collection job is the measured lifecycle envelope');}
   // Expiry prevents new admission, not reconciliation of already executed facts.
   // This exception is confined to failed v3 collectors and always rejects policy.
   insist(this.now()<=p.validUntil||collectorFailed,'phase or evidence expiry');
   if(journal){const entry=journal.entry(p.id);insist(entry.planDigest===digest(p)&&entry.root===dir&&entry.sequence===registration.seriesSequence,'original resource reservation');same(entry.reserved,this.reservation(p),'resource reservation must match frozen plan');const previous=this.predecessor(p,journal);if(previous)digests.push(previous.receipt!.digest);}
   for(const [role,policy]of [['candidate',candidate],['baseline',baseline]] as const)same(goalPolicyFingerprint(p.programs[role].policy),goalPolicyFingerprint(policy),'actual candidate fingerprint');
   const sourceAudits=new Map<string,{state:any;audit:any}>();
   for(const role of roles){const program=p.programs[role],{digest:original,...body}=program;insist(program.version==='file-finite-program.v1'&&digest(body)===original,'frozen program digest');
    const state=load(path.join(program.source.root,'state.json'));insist(sha(fs.readFileSync(path.join(program.source.root,'state.json')))===program.source.sha256,'raw source identity');
    insist(state.config.mode==='full'&&!state.config.finiteBinding&&['file-finite-policy.v5','file-finite-policy.v6'].includes(state.config.finiteEvidence.version),'original full source');
    const audit=auditFileFiniteControlState(state),events=state.finiteEvidence.model.events,world=state.config.finiteEvidence.world;checkOperations(state,program.source.root,load);
    insist(program.source.tenantId===state.config.tenantId&&program.fit.rule==='new-explicit-prior-original-events.v1'&&program.fit.costScope==='local-fitting-only'&&[program.fit.cpuMicros,program.fit.wallMs].every(n=>Number.isFinite(n)&&n>=0),'source tenant and local fit metadata');
    same(program.source.eventIds,events.map((e:any)=>e.id),'source event membership');same(program.source.taskIds,state.records.map((r:any)=>r.task.id),'source operation ownership');near(program.source.tariffCost,audit.tariffCost);insist(program.source.cutoff===events.at(-1).at&&program.createdAt>=program.source.cutoff&&program.createdAt<=registration.at,'source cutoff precedes registration');
    let weights=[...program.fit.newPriors];insist(weights.length===world.models.length&&weights.every(w=>Number.isFinite(w)&&w>=0),'explicit new prior');near(weights.reduce((a,b)=>a+b,0),1);
    for(const e of events){const qi=world.scopes.indexOf(e.query.scope),gi=world.scopes.indexOf(e.goal.scope),mass=world.models.map((m:any,j:number)=>weights[j]*m.contexts[e.context].filter((r:any)=>(qi<0||r.query[qi]===e.query.label)&&r.goal[gi]===e.goal.outcome).reduce((n:number,r:any)=>n+r.probability,0)),z=mass.reduce((a:number,b:number)=>a+b,0);insist(z>0,'source fit support');weights=mass.map((v:number)=>v/z);}
    const fitted=structuredClone(world);weights.forEach((w,i)=>{insist(Math.abs(program.fit.weights[i]-w)<=2e-8*Math.max(1e-300,Math.abs(w)),'independent source fit');fitted.models[i].prior=program.fit.weights[i];});
    const {finiteEvidence:old,...config}=state.config,{pairs:unused,...finite}=old;
    same(program.template,{...config,mode:program.template.mode,informationBudget:program.template.informationBudget,actionEntropy:{method:'host-uniform-48.v1',sourceId:'finite-release-host-48.v1'},finiteEvidence:{...finite,world:fitted,tariffBudget:program.template.finiteEvidence.tariffBudget,forecastGuard:{...finite.forecastGuard,alpha:program.template.finiteEvidence.forecastGuard!.alpha}}},'only declared candidate overrides');
    sourceAudits.set(program.source.sha256,{state,audit});
   }
   const releaseRoot=p.series?.releaseRoot??path.join(dir,'release');
   const release=load(path.join(releaseRoot,'release.json'),false);insist(release.version==='file-finite-release.v1'&&new Set(release.runs.map((r:any)=>r.id)).size===release.runs.length,'release journal');
   if(journal){const known=journal.snapshot().entries;insist(release.runs.every((r:any)=>r.trial&&known.some(e=>e.id===r.binding.suiteId)),'unaccounted release activity');}
   for(const role of roles)insist(release.registry.some((r:any)=>r.id===p.programs[role].policy.id&&r.digest===p.programs[role].digest),'registered executable identity');
   const totals=Object.fromEntries(roles.map(r=>[r,{benefit:0,tariff:0,cpuMs:0,wallMs:0,queries:0,actions:0}])) as Record<Role,{benefit:number;tariff:number;cpuMs:number;wallMs:number;queries:number;actions:number}>;
   const ids:string[]=[],owners=new Map<string,string>(),runOutputs:Record<string,Record<string,string>>={},runWindows:Record<string,{start:number;end:number}>={};let start=Infinity,end=0;
   for(const run of p.runs){const program=p.programs[run.role],entry=release.runs.find((r:any)=>r.id===run.id);insist(entry?.initialized&&entry.policyId===program.policy.id&&entry.programDigest===program.digest,'actual run registered');same(entry.pairs,run.pairs,'fixed task membership');same(entry.initial,run.initial,'frozen initial state');
    insist(entry.binding.purpose==='trial'&&entry.binding.suiteId===p.id&&entry.trial.policyId===program.policy.id,'trial cannot be relabelled live');
    same(entry.binding,{version:'file-finite-run-binding.v1',policyId:program.policy.id,programDigest:program.digest,templateDigest:digest(program.template),sourceDigest:program.source.sha256,sourceCutoff:program.source.cutoff,createdAt:entry.createdAt,validUntil:program.validUntil,runId:run.id,purpose:'trial',suiteId:p.id},'complete original run binding');
    insist(time(entry.createdAt)&&entry.createdAt>=registration.at&&entry.createdAt>=program.createdAt&&entry.createdAt<=program.validUntil,'run creation window');
    digests.push(digest(entry));const runDir=path.join(releaseRoot,'run-'+digest(run.id));const state=load(path.join(runDir,'state.json')),before=load(path.join(runDir,'before.json')),actions=load(path.join(runDir,'actions.json'));
    same(state.config,{...program.template,finiteBinding:entry.binding,finiteEvidence:{...program.template.finiteEvidence,pairs:run.pairs}},'executed program and actual binding');same(state.initial,run.initial,'initial bytes');
    insist(state.records.length===run.pairs.length*2&&state.records.every((r:any)=>r.observation&&(r.applied||r.observationApplied)),'incomplete results are not zero rewards');
    insist(before.length===state.records.length&&actions.length===run.pairs.length,'all original preaction records');
    for(let i=0;i<state.records.length;i++){const r=state.records[i],pre=before[i],expected=run.expected[Math.floor(i/2)][i%2?'goal':'query'];
     same(r.priorDecision??r.decision,pre.decision,'original prior receipt');same(r.task,pre.task,'original task');same(r.baseline,pre.baseline,'original baseline');
     if(i%2)same(r.decision,actions[Math.floor(i/2)].decision,'original action forecast');else same(r.decision,pre.decision,'original query forecast');
     const prior=r.priorDecision??r.decision;same(r.observation.files,expected,'fixed external task bytes');insist(prior.at>=registration.at&&r.observation.at<=p.validUntil,'postregistration outcomes');
     insist(prior.policyVersion===program.policy.id&&r.decision.policyVersion===program.policy.id,'actual business receipt version');same(r.information.decision,pre.information.decision,'original information receipt');
     if(i%2)insist(r.information.decision.chosenModel==='none'&&r.information.attempts===0,'goal stage has no extra query');else insist(r.information.decision.policyVersion===program.policy.id+'/finite-query.v1','actual query receipt version');
     for(const d of [prior,r.decision,r.information.decision]){insist(!owners.has(d.id)||owners.get(d.id)===r.task.id,'decision identity reused across tasks');owners.set(d.id,r.task.id);if(!ids.includes(d.id))ids.push(d.id);}
     start=Math.min(start,prior.at);end=Math.max(end,r.observation.at);
    }
    for(const [s,v]of Object.entries(run.expected.at(-1)!.goal))same(fs.readFileSync(path.join(runDir,'input',s+'.txt')),Buffer.from(v,'base64'),'actual terminal source bytes');
    checkOperations(state,runDir,load);const audit=auditFileFiniteControlState(state),t=totals[run.role];t.benefit+=10*audit.goals;t.tariff+=audit.tariffCost-.6*audit.pairs;t.queries+=audit.queries;t.actions+=audit.pairs;
    runWindows[run.id]={start:Math.min(...state.records.map((r:any)=>(r.priorDecision??r.decision).at)),end:Math.max(...state.records.map((r:any)=>r.observation.at))};
    runOutputs[run.id]=Object.fromEntries(['state.json','before.json','actions.json'].map(f=>[f,sha(fs.readFileSync(path.join(runDir,f)))]));
   }
   const processIds=new Set<string>(),lifetimes=new Set<string>(),stageReports:Record<string,string>={};let budgetVerified=true,workerCpu=0,workerWall=0,workerProcesses=0,workerStart=Infinity,workerEnd=0,lastTicks=0n,frequency=0;
   for(const stage of p.costStages){const stageDir=path.join(dir,'costs',stage.id),requestFile=path.join(stageDir,'request.json'),raw=fs.readFileSync(requestFile,'utf8'),request=load(requestFile);same(request,stage.request,'original process request');
    const report=load(path.join(stageDir,'report.json')),completion=load(path.join(stageDir,'completion.json')),cost=scoreProcessTree(report,raw);
    insist(cost.identifiable&&(cost.success||collectorFailed&&stage.kind==='coordinator'),'complete successful child lifecycle required');const lifetime=JSON.stringify([report.rootPid,report.measurement.startTicks,report.measurement.endTicks]);insist(typeof report.runId==='string'&&!processIds.has(report.runId)&&!lifetimes.has(lifetime),'cost stage cannot be reused');processIds.add(report.runId);lifetimes.add(lifetime);
    insist(time(report.hostStartedAt)&&time(report.hostFinishedAt)&&report.hostFinishedAt>=report.hostStartedAt&&completion.version==='file-finite-cost-completion.v1'&&completion.stageId===stage.id&&completion.pid===report.rootPid&&completion.subject===stage.subject&&time(completion.at)&&completion.at>=report.hostStartedAt&&completion.at<=report.hostFinishedAt,'worker completion binding');
    insist(report.hostFinishedAt<=this.now()&&report.hostFinishedAt-report.hostStartedAt+1>=cost.wallMs!,'host and monotonic lifecycle clocks');
    let chargedCpu=cost.cpuMs!,chargedWall=cost.wallMs!;
    if(stage.kind==='coordinator'){
     same(completion.outputs,{stages:stageReports},'outer lifecycle binds every measured child');
     insist(report.hostStartedAt<=workerStart&&report.hostFinishedAt>=workerEnd&&cost.cpuMs!+1e-6>=workerCpu&&cost.wallMs!+1e-6>=workerWall&&report.measurement.totalProcesses>workerProcesses,'outer job contains complete nonoverlapping child lifetimes');
     if(journal&&p.series?.predecessorId)insist(report.hostStartedAt>=journal.entry(p.series.predecessorId).receipt!.at,'new collection cannot overlap an already settled historical envelope');
     chargedCpu=Math.max(0,cost.cpuMs!-workerCpu);chargedWall=Math.max(0,cost.wallMs!-workerWall);
    }else{insist((frequency===0||frequency===report.measurement.frequency)&&BigInt(report.measurement.startTicks)>=lastTicks,'serial children use the same monotonic clock');frequency=report.measurement.frequency;lastTicks=BigInt(report.measurement.endTicks);workerCpu+=cost.cpuMs!;workerWall+=cost.wallMs!;workerProcesses+=report.measurement.totalProcesses;workerStart=Math.min(workerStart,report.hostStartedAt);workerEnd=Math.max(workerEnd,report.hostFinishedAt);stageReports[stage.id]=sha(fs.readFileSync(path.join(stageDir,'report.json')));}
    const charged:Role[]=stage.role==='shared'?roles:[stage.role],share=1/charged.length;
    let tariff=0,queries=0,actions=0;
    if(stage.kind==='source'){const s=sourceAudits.get(stage.subject);insist(s,'source cost identity');same(completion.outputs,{state:stage.subject},'source cost bound to original bytes');insist(report.hostStartedAt<=(s!.state.records[0].priorDecision??s!.state.records[0].decision).at&&report.hostFinishedAt>=s!.state.records.at(-1).observation.at,'source lifecycle contains acquisition');tariff=s!.audit.tariffCost-.6*s!.audit.pairs;queries=s!.audit.queries;actions=s!.audit.pairs;}
    if(stage.kind==='fit'){const program=p.programs[stage.role as Role];same(completion.outputs,{program:program.digest},'whole fit bound to program');insist(report.hostStartedAt>=program.source.cutoff&&report.hostFinishedAt<=registration.at&&cost.cpuMs!+1e-6>=program.fit.cpuMicros/1000&&cost.wallMs!+1e-6>=program.fit.wallMs,'whole fit envelope');}
    if(stage.kind==='run'){same(completion.outputs,runOutputs[stage.subject],'execution cost bound to all original records');const w=runWindows[stage.subject];insist(report.hostStartedAt>=registration.at&&report.hostStartedAt<=w.start&&report.hostFinishedAt>=w.end,'execution includes waiting and outcomes');}
    if(stage.kind==='audit'){same(completion.outputs,{runs:Object.fromEntries(p.runs.map(r=>[r.id,runOutputs[r.id]['state.json']]))},'measured audit covers all results');insist(report.hostStartedAt>=end,'audit occurs after outcomes');}
    budgetVerified&&=cost.withinBudget===true;for(const role of charged){const t=totals[role];t.cpuMs+=chargedCpu*share;t.wallMs+=chargedWall*share;t.tariff+=tariff*share;t.queries+=queries*share;t.actions+=actions*share;}
   }
   const values={} as Record<Role,number>;for(const role of roles){const t=totals[role],cost=t.tariff+.001*t.cpuMs+.0001*t.wallMs,b=p.budgetPerRole;values[role]=t.benefit-cost;budgetVerified&&=t.cpuMs<=b.cpuMs&&t.wallMs<=b.wallMs&&cost<=b.credits&&t.queries<=b.queries&&t.actions<=b.actions;}
   const difference=values.candidate-values.baseline;
   const verdict:GoalEvidenceVerdict={evidenceId:p.id,phase,status:!collectorFailed&&budgetVerified&&difference>p.minimumNetGain?'accepted':'rejected',candidateFingerprint:goalPolicyFingerprint(candidate),baselineFingerprint:goalPolicyFingerprint(baseline),metric:this.metric,scope:'fixed-task-suite',evidenceDigest:digest(digests),reason:collectorFailed?'outer collector failed; complete original effects and costs independently reconciled; no policy admission or promotion':p.series?'independent current-suite net value; historical source and fit already owned once in cumulative series budget; no population or future-policy certificate':'independent fixed-suite outcome and complete declared lifecycle-worker costs; no population or future-policy certificate',window:{start,end},decisionIds:ids,budgetVerified,comparison:{candidate:values.candidate,baseline:values.baseline,difference,minimum:p.minimumNetGain}};
   if(!journal)return verdict;
   const actual:FileFiniteResourceTotals={cpuMs:0,wallMs:0,credits:0,queries:0,actions:0,modelTokens:0};
   for(const t of Object.values(totals)){actual.cpuMs+=t.cpuMs;actual.wallMs+=t.wallMs;actual.credits+=t.tariff+.001*t.cpuMs+.0001*t.wallMs;actual.queries+=t.queries;actual.actions+=t.actions;}
   if(collection){const business={tariff:Object.values(totals).reduce((n,t)=>n+t.tariff,0),queries:actual.queries,actions:actual.actions,evidenceDigest:verdict.evidenceDigest},a=collectorFailed?collection.settleReconciled(p.collection!.attemptId,business,p.id):collection.settleVerified(p.collection!.attemptId,business);near(a.process!.cpuMs,actual.cpuMs);near(a.process!.wallMs,actual.wallMs);
    verdict.budgetVerified&&=collection.withinBudget(a.id);if(!verdict.budgetVerified)verdict.status='rejected';
    verdict.evidenceDigest=digest({evidence:verdict.evidenceDigest,collection:{id:a.id,sequence:a.sequence,at:a.at,launchAt:a.launchAt,process:a.process,business:a.business,...(a.reconciliation?{reconciliation:a.reconciliation}:{})}});
   }
   const claims=[...processIds].map(x=>'job:'+x).concat([...lifetimes].map(x=>'lifetime:'+x));
   for(const stage of p.costStages)if(stage.kind==='source')claims.push('source:'+stage.subject);else if(stage.kind==='fit')claims.push('fit:'+stage.subject);
   return journal.settle(p.id,actual,claims,verdict,this.now());
  }catch(e){return unavailable(e instanceof Error?e.message:String(e));}
 }
 revalidate(v:GoalEvidenceVerdict,c:Policy,b:Policy):boolean{
  try{const p=read(path.join(this.paths[v.phase],'plan.json')) as FileFiniteGoalSuitePlan;
   if(p.series){const entry=this.journal(p).entry(v.evidenceId);if(entry.receipt){const provider=new FileFiniteGoalEvidenceProvider({admission:entry.root,promotion:entry.root},{now:()=>entry.receipt!.at});return equal(v,provider.evaluate(c,b,v.phase));}}
  }catch{return false;}
  return equal(v,this.evaluate(c,b,v.phase));
 }
}
