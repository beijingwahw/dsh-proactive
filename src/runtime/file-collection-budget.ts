import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {finiteDigest} from './file-finite-binding.js';
import {scoreProcessTree} from './finite-evidence-audit/process-tree-cost.mjs';
import type {FileFiniteResourceTotals} from './file-finite-cost-series.js';

export interface FileCollectionRequest {
 version:'process-tree-request.v1';executable:string;args:string[];cwd:string;
 budget:{cpuMs:number;wallMs:number};pollMs:number;
}
export interface FileCollectionReservation {
 id:string;operationId:string;occurrence:string;outputRoot:string;request:FileCollectionRequest;
 toolBudget:{tariff:number;queries:number;actions:number};
}
/** Host-verifier attestation, not a worker assertion. The verifier must prove
 * no business invocation occurred, including outside the output directory. */
export interface FileCollectionNonExecutionEvidence {
 version:'file-collection-nonexecution.v1';verifierId:string;
 reservationDigest:string;processReportDigest:string;evidenceDigest:string;
}
export interface FileCollectionAttempt extends FileCollectionReservation {
 sequence:number;at:number;state:'reserved'|'launch-claimed'|'unknown'|'observed'|'closed';
 reportPath:string;requestPath:string;launchAt?:number;
 process:null|{cpuMs:number;wallMs:number;success:boolean;withinBudget:boolean;reportDigest:string;report:any};
 business:null|{tariff:number;queries:number;actions:number;evidenceDigest:string};
 /** Complete, independently audited suite facts remain chargeable even when
  * the outer collector fails after writing its final completion receipt. */
 reconciliation?:{version:'file-collection-reconciliation.v1';kind:'complete-suite-after-collector-failure';suiteId:string;evidenceDigest:string}
  |(Omit<FileCollectionNonExecutionEvidence,'version'>&{version:'file-collection-reconciliation.v1';kind:'verified-business-nonexecution'});
}
export interface FileCollectionBudgetState {
 version:'file-collection-budget.v1';root:string;tenantId:string;limits:FileFiniteResourceTotals;attempts:FileCollectionAttempt[];
}
export interface FileCollectionBudgetOptions {root:string;tenantId:string;limits:FileFiniteResourceTotals;now?:()=>number}
const insist=(x:unknown,m:string)=>{if(!x)throw Error('collection budget: '+m);};
const id=(x:unknown)=>typeof x==='string'&&/^[a-zA-Z0-9._-]{1,96}$/.test(x);
const time=(x:unknown)=>Number.isSafeInteger(x)&&Number(x)>=0;
const digest=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function validateNonExecution(e:FileCollectionNonExecutionEvidence){insist(e&&equal(Object.keys(e).sort(),['version','verifierId','reservationDigest','processReportDigest','evidenceDigest'].sort())
 &&e.version==='file-collection-nonexecution.v1'&&id(e.verifierId)&&digest(e.reservationDigest)&&digest(e.processReportDigest)&&digest(e.evidenceDigest),'independent nonexecution evidence shape');}
const keys=['cpuMs','wallMs','credits','queries','actions','modelTokens'] as const;
const zero=():FileFiniteResourceTotals=>({cpuMs:0,wallMs:0,credits:0,queries:0,actions:0,modelTokens:0});
function totals(x:FileFiniteResourceTotals){insist(x&&equal(Object.keys(x).sort(),[...keys].sort())&&keys.every(k=>Number.isFinite(x[k])&&x[k]>=0)&&x.modelTokens===0&&Number.isSafeInteger(x.queries)&&Number.isSafeInteger(x.actions),'finite resource vector');}
function within(a:FileFiniteResourceTotals,b:FileFiniteResourceTotals){return keys.every(k=>a[k]<=b[k]+1e-9);}
function read(file:string):any {const s=fs.lstatSync(file);insist(s.isFile()&&!s.isSymbolicLink()&&s.size<24*1024*1024,'bounded direct record');return JSON.parse(fs.readFileSync(file,'utf8'));}
function atomic(file:string,value:unknown){const tmp=file+'.'+randomUUID()+'.tmp',fd=fs.openSync(tmp,'wx');try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}try{fs.renameSync(tmp,file);}catch(e){if(fs.existsSync(tmp))fs.unlinkSync(tmp);throw e;}}
function writeOnce(file:string,value:unknown){if(fs.existsSync(file)){insist(equal(read(file),value),'immutable output ownership');return;}const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}

/** Prelaunch host authority. A claimed launch is never retried by this class.
 * Process completion proves resource use, not absence or success of tool effects.
 * Unresolved business costs retain their declared cap and block new collections.
 * It governs cooperative local launchers, not arbitrary remote processes. */
export class FileCollectionBudget {
 private readonly identity:Omit<FileCollectionBudgetState,'attempts'>;
 private readonly file:string;
 constructor(private readonly options:FileCollectionBudgetOptions){
  totals(options.limits);insist(id(options.tenantId)&&options.limits.cpuMs>0&&options.limits.wallMs>0&&options.limits.credits>0,'tenant and positive process limits');
  const root=path.resolve(options.root);fs.mkdirSync(root,{recursive:true});insist(fs.realpathSync(root)===root,'direct budget root');
  this.identity={version:'file-collection-budget.v1',root,tenantId:options.tenantId,limits:structuredClone(options.limits)};this.file=path.join(root,'budget.json');
  const unlock=this.lock();try{const marker=root+'.owner.json';
   if(!fs.existsSync(marker)){insist(!fs.existsSync(this.file),'owner cannot disappear after initialization');writeOnce(marker,{identity:this.identity,initialized:false});}
   const owner=read(marker);insist(equal(owner.identity,this.identity),'immutable tenant and total budget');
   if(owner.initialized!==true){const initial={...this.identity,attempts:[]};insist(owner.initialized===false,'initialization state');if(fs.existsSync(this.file))insist(equal(read(this.file),initial),'unconfirmed initialization contains activity');else atomic(this.file,initial);atomic(marker,{identity:this.identity,initialized:true});}
   insist(fs.existsSync(this.file),'missing initialized budget cannot reset spend');this.load();
  }finally{unlock();}
 }
 static open(root:string,now?:()=>number){const owner=read(path.resolve(root)+'.owner.json');insist(owner.initialized===true&&owner.identity.root===path.resolve(root),'existing confirmed budget required');return new FileCollectionBudget({root,tenantId:owner.identity.tenantId,limits:owner.identity.limits,now});}
 private now(){const n=this.options.now?.()??Date.now();insist(time(n),'host clock');return n;}
 private lock(){const file=path.join(this.identity.root,'release.lock');insist(!fs.existsSync(path.join(this.identity.root,'release.recovery.lock')),'lease reconciliation pending');const owner=JSON.stringify({pid:process.pid,owner:randomUUID()}),fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,owner);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}return ()=>{insist(fs.readFileSync(file,'utf8')===owner,'lease owner changed');fs.unlinkSync(file);};}
 private validateInput(r:FileCollectionReservation){
  insist(id(r.id)&&id(r.operationId)&&id(r.occurrence)&&path.isAbsolute(r.outputRoot)&&path.resolve(r.outputRoot)===r.outputRoot,'stable attempt and business collection identity');
  insist(r.outputRoot!==this.identity.root&&!r.outputRoot.startsWith(this.identity.root+path.sep)&&!this.identity.root.startsWith(r.outputRoot+path.sep),'separate output and budget roots');
  const q=r.request;insist(q?.version==='process-tree-request.v1'&&path.isAbsolute(q.executable)&&path.isAbsolute(q.cwd)&&Array.isArray(q.args)&&q.args.length<=256&&q.args.every(x=>typeof x==='string'&&!x.includes('\0'))&&[q.budget.cpuMs,q.budget.wallMs].every(n=>Number.isFinite(n)&&n>0)&&Number.isSafeInteger(q.pollMs)&&q.pollMs>=1&&q.pollMs<=100,'structured bounded process request');
  insist(r.toolBudget&&Number.isFinite(r.toolBudget.tariff)&&r.toolBudget.tariff>=0&&[r.toolBudget.queries,r.toolBudget.actions].every(x=>Number.isSafeInteger(x)&&x>=0),'tool cost upper bounds');
 }
 private input(a:FileCollectionAttempt):FileCollectionReservation{return {id:a.id,operationId:a.operationId,occurrence:a.occurrence,outputRoot:a.outputRoot,request:a.request,toolBudget:a.toolBudget};}
 private owner(r:FileCollectionReservation){return {version:'file-collection-owner.v1',budgetRoot:this.identity.root,tenantId:this.identity.tenantId,attemptId:r.id,inputDigest:finiteDigest(r),identityDigest:finiteDigest(this.identity)};}
 private charge(a:FileCollectionAttempt):FileFiniteResourceTotals {const cpuMs=a.process?.cpuMs??a.request.budget.cpuMs,wallMs=a.process?.wallMs??a.request.budget.wallMs,tool=a.business??a.toolBudget;
  return {cpuMs,wallMs,credits:tool.tariff+.001*cpuMs+.0001*wallMs,queries:tool.queries,actions:tool.actions,modelTokens:0};
 }
 private sum(s:FileCollectionBudgetState){const n=zero();for(const a of s.attempts){const c=this.charge(a);for(const k of keys)n[k]+=c[k];}return n;}
 private load(candidate?:FileCollectionBudgetState):FileCollectionBudgetState {
  const s=candidate??read(this.file) as FileCollectionBudgetState,{attempts,...identity}=s;insist(equal(identity,this.identity)&&Array.isArray(attempts)&&attempts.length<=128,'budget identity and capacity');
  const owner=read(this.identity.root+'.owner.json');insist(owner.initialized===true&&equal(owner.identity,this.identity),'durable budget owner');
  const ids=new Set<string>(),operations=new Set<string>(),outputs=new Set<string>(),jobs=new Set<string>();
  for(const [i,a]of attempts.entries()){
   this.validateInput(a);const operation=finiteDigest([this.identity.tenantId,a.operationId,a.occurrence]);
   insist(a.sequence===i&&time(a.at)&&!ids.has(a.id)&&!operations.has(operation)&&!outputs.has(a.outputRoot),'attempt, occurrence or output already owned');
   insist(a.reportPath===path.join(this.identity.root,'attempts',a.id,'report.json')&&a.requestPath===path.join(this.identity.root,'attempts',a.id,'request.json'),'owned process files');
   insist(equal(read(a.outputRoot+'.collection.json'),this.owner(this.input(a))),'output cannot change collection owner');
   insist(['reserved','launch-claimed','unknown','observed','closed'].includes(a.state)&&a.process!==undefined&&a.business!==undefined,'attempt state');
   if(a.state==='reserved')insist(a.launchAt===undefined&&a.process===null&&a.business===null,'reserved work has not launched');
   else insist(time(a.launchAt)&&a.launchAt!>=a.at&&equal(read(a.requestPath),a.request),'original prelaunch request');
   if(a.process){
    const r=a.process.report,c=scoreProcessTree(r,JSON.stringify(a.request));insist(c.identifiable&&a.process.reportDigest===finiteDigest(r)&&equal({cpuMs:c.cpuMs,wallMs:c.wallMs,success:c.success,withinBudget:c.withinBudget},{cpuMs:a.process.cpuMs,wallMs:a.process.wallMs,success:a.process.success,withinBudget:a.process.withinBudget}),'saved raw resource semantics');
    insist(time(r.hostStartedAt)&&time(r.hostFinishedAt)&&r.hostStartedAt>=a.launchAt!&&r.hostFinishedAt>=r.hostStartedAt&&r.hostFinishedAt-r.hostStartedAt+1>=c.wallMs!,'observed chronology');
    for(const claim of [r.runId,JSON.stringify([r.rootPid,r.measurement.startTicks,r.measurement.endTicks])]){insist(typeof claim==='string'&&!jobs.has(claim),'duplicate job cost');jobs.add(claim);}
    insist(a.state==='observed'||a.state==='closed','observed facts cannot return to unknown');
   }else insist(a.state!=='observed'&&a.state!=='closed','complete state requires actual process evidence');
   if(a.business)insist(a.state==='closed'&&Number.isFinite(a.business.tariff)&&a.business.tariff>=0&&[a.business.queries,a.business.actions].every(x=>Number.isSafeInteger(x)&&x>=0)&&/^[a-f0-9]{64}$/.test(a.business.evidenceDigest),'independently verified business cost');
   else insist(a.state!=='closed','business absence cannot be inferred from process success');
   if(a.reconciliation){const r=a.reconciliation;insist(a.state==='closed'&&a.process?.success===false&&r.version==='file-collection-reconciliation.v1'&&r.evidenceDigest===a.business?.evidenceDigest,'failed collector reconciliation binding');
    if(r.kind==='complete-suite-after-collector-failure')insist(equal(Object.keys(r).sort(),['version','kind','suiteId','evidenceDigest'].sort())&&id(r.suiteId),'complete suite reconciliation shape');
    else{insist(r.kind==='verified-business-nonexecution','known reconciliation mode');const {kind,version,...proof}=r;
     validateNonExecution({...proof,version:'file-collection-nonexecution.v1'});
     insist(r.reservationDigest===finiteDigest(this.input(a))&&r.processReportDigest===a.process!.reportDigest&&a.business?.tariff===0&&a.business.queries===0&&a.business.actions===0,'nonexecution evidence binds original failed attempt and zero business cost');
    }
   }
   if(a.business&&a.process?.success===false)insist(a.reconciliation,'failed process settlement requires explicit reconciliation');
   ids.add(a.id);operations.add(operation);outputs.add(a.outputRoot);
  }
  return s;
 }
 private commit(s:FileCollectionBudgetState){this.load(s);atomic(this.file,s);insist(equal(this.load(),s),'write acknowledgment pending');}
 snapshot(){return structuredClone(this.load());}
 liability(){return this.sum(this.load());}
 reserve(input:FileCollectionReservation){insist(input&&equal(Object.keys(input).sort(),['id','operationId','occurrence','outputRoot','request','toolBudget'].sort()),'reservation field inventory');const r=structuredClone(input);this.validateInput(r);const unlock=this.lock();try{
  const s=this.load(),old=s.attempts.find(x=>x.id===r.id);if(old){insist(equal(this.input(old),r),'attempt identity conflict');return structuredClone(old);}
  insist(s.attempts.length<128&&s.attempts.every(a=>a.state==='closed'),'unresolved collection retains reservation');
  insist(s.attempts.length===0||this.withinBudget(),'known budget breach blocks new collection');
  insist(!s.attempts.some(a=>a.operationId===r.operationId&&a.occurrence===r.occurrence),'known collection occurrence cannot be automatically retried');
  insist(!fs.existsSync(r.outputRoot),'authorize before source acquisition or any output');
  const a:FileCollectionAttempt={...r,sequence:s.attempts.length,at:this.now(),state:'reserved',reportPath:path.join(this.identity.root,'attempts',r.id,'report.json'),requestPath:path.join(this.identity.root,'attempts',r.id,'request.json'),process:null,business:null};
  const next=structuredClone(s);next.attempts.push(a);insist(within(this.sum(next),s.limits),'shared total resource budget exceeded');
  fs.mkdirSync(path.dirname(r.outputRoot),{recursive:true});writeOnce(r.outputRoot+'.collection.json',this.owner(r));this.commit(next);return structuredClone(a);
 }finally{unlock();}}
 claimLaunch(id:string){const unlock=this.lock();try{const s=this.load(),a=s.attempts.find(x=>x.id===id);insist(a?.state==='reserved','launch already claimed or unknown; replay forbidden');
  insist(!fs.existsSync(a!.outputRoot)&&!fs.existsSync(a!.reportPath),'effects or report already exist before launch');
  fs.mkdirSync(path.dirname(a!.requestPath),{recursive:true});writeOnce(a!.requestPath,a!.request);a!.state='launch-claimed';a!.launchAt=this.now();this.commit(s);return structuredClone(a!);
 }finally{unlock();}}
 observe(id:string){const unlock=this.lock();try{const s=this.load(),a=s.attempts.find(x=>x.id===id);insist(a&&a.state!=='reserved','launch has not been claimed');
  let report:any,c:any;try{report=read(a!.reportPath);c=scoreProcessTree(report,JSON.stringify(a!.request));}catch{c={identifiable:false};}
  if(!c.identifiable){if(a!.process)return structuredClone(a!);a!.state='unknown';this.commit(s);return structuredClone(a!);}
  insist(time(report.hostStartedAt)&&time(report.hostFinishedAt)&&report.hostStartedAt>=a!.launchAt!&&report.hostFinishedAt<=this.now(),'observed process chronology');
  const observed={cpuMs:c.cpuMs,wallMs:c.wallMs,success:c.success,withinBudget:c.withinBudget,reportDigest:finiteDigest(report),report};
  if(a!.process){insist(equal(a!.process,observed),'new report contradicts known process facts');return structuredClone(a!);}
  a!.process=observed;a!.state='observed';this.commit(s);return structuredClone(a!);
 }finally{unlock();}}
 /** Called only by the independent file-domain verifier after replaying original
  * outcomes and costs. Never accepts a worker's claimed reward or goal count. */
 settleVerified(id:string,business:NonNullable<FileCollectionAttempt['business']>){return this.settle(id,business);}
 /** Trusted verifier port: all frozen suite operations, outcomes, child lifetimes
  * and the final completion must have been independently replayed. This settles
  * costs only; it grants neither policy admission nor retry authority. */
 settleReconciled(id:string,business:NonNullable<FileCollectionAttempt['business']>,suiteId:string){insist(typeof suiteId==='string'&&/^[a-zA-Z0-9._-]{1,96}$/.test(suiteId),'reconciled suite identity');return this.settle(id,business,suiteId);}
 /** Trusted verifier port for a proved absence of business execution. A failed
  * process or missing artifacts alone is insufficient. Retains measured process
  * costs and failure; never authorizes replay of the attempt or occurrence. */
 settleUnexecuted(id:string,evidence:FileCollectionNonExecutionEvidence){validateNonExecution(evidence);return this.settle(id,{tariff:0,queries:0,actions:0,evidenceDigest:evidence.evidenceDigest},undefined,structuredClone(evidence));}
 private settle(id:string,business:NonNullable<FileCollectionAttempt['business']>,suiteId?:string,nonexecution?:FileCollectionNonExecutionEvidence){const unlock=this.lock();try{
  const s=this.load(),a=s.attempts.find(x=>x.id===id);insist(a?.process&&(suiteId||nonexecution?a.process.success===false:a.process.success),'complete process and matching settlement mode required');
  insist(business&&equal(Object.keys(business).sort(),['tariff','queries','actions','evidenceDigest'].sort())&&Number.isFinite(business.tariff)&&business.tariff>=0&&[business.queries,business.actions].every(x=>Number.isSafeInteger(x)&&x>=0)&&/^[a-f0-9]{64}$/.test(business.evidenceDigest),'verified business cost shape');
  const raw=read(a!.reportPath);insist(equal(raw,a!.process!.report),'original measured receipt required');
  if(nonexecution)insist(nonexecution.reservationDigest===finiteDigest(this.input(a!))&&nonexecution.processReportDigest===a!.process!.reportDigest,'nonexecution evidence belongs to another attempt or process');
  const reconciliation:FileCollectionAttempt['reconciliation']=nonexecution?{...nonexecution,version:'file-collection-reconciliation.v1',kind:'verified-business-nonexecution'}
   :suiteId?{version:'file-collection-reconciliation.v1',kind:'complete-suite-after-collector-failure',suiteId,evidenceDigest:business.evidenceDigest}:undefined;
  if(a!.business){insist(equal(a!.business,business)&&equal(a!.reconciliation,reconciliation),'original business costs cannot be rewritten');return structuredClone(a!);}
  a!.business=structuredClone(business);a!.state='closed';if(reconciliation)a!.reconciliation=reconciliation;this.commit(s);return structuredClone(a!);
 }finally{unlock();}}
 checkBinding(attemptId:string,tenantId:string,outputRoot:string,request:FileCollectionRequest){const s=this.load(),a=s.attempts.find(x=>x.id===attemptId);
  insist(s.tenantId===tenantId&&a&&a.outputRoot===path.resolve(outputRoot)&&equal(a.request,request)&&a.state!=='reserved','original prelaunch collection authorization');return structuredClone(a!);
 }
 withinBudget(attemptId?:string){const s=this.load(),end=attemptId?s.attempts.findIndex(a=>a.id===attemptId):s.attempts.length-1;insist(end>=0,'known attempt required');
  const prefix={...s,attempts:s.attempts.slice(0,end+1)};return within(this.sum(prefix),s.limits)&&prefix.attempts.every(a=>a.process?.withinBudget!==false&&(!a.business||a.business.tariff<=a.toolBudget.tariff+1e-9&&a.business.queries<=a.toolBudget.queries&&a.business.actions<=a.toolBudget.actions));
 }
}
