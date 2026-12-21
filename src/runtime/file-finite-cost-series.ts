import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {finiteDigest} from './file-finite-binding.js';
import type {GoalEvidenceVerdict} from '../policy/goal-evidence.js';

export interface FileFiniteResourceTotals {cpuMs:number;wallMs:number;credits:number;queries:number;actions:number;modelTokens:0}
export interface FileFiniteCostSeries {
 root:string;releaseRoot:string;limits:FileFiniteResourceTotals;predecessorId?:string;collectionBudgetRoot?:string;
}
interface Reservation {id:string;root:string;planDigest:string;phase:'admission'|'promotion';predecessorId:string|null;reserved:FileFiniteResourceTotals}
export interface FileFiniteCostEntry extends Reservation {
 sequence:number;status:'reserved'|'settled';actual?:FileFiniteResourceTotals;
 receipt?:{at:number;claims:string[];verdict:GoalEvidenceVerdict;digest:string};
}
interface Identity {version:'file-finite-cost-series.v1';root:string;releaseRoot:string;tenantId:string;programs:Record<string,string>;limits:FileFiniteResourceTotals;collectionBudgetRoot?:string}
export interface FileFiniteCostState extends Identity {entries:FileFiniteCostEntry[]}
const insist=(x:unknown,m:string)=>{if(!x)throw Error('finite cost series: '+m);};
const keys=['cpuMs','wallMs','credits','queries','actions','modelTokens'] as const;
const zero=():FileFiniteResourceTotals=>({cpuMs:0,wallMs:0,credits:0,queries:0,actions:0,modelTokens:0});
function valid(x:FileFiniteResourceTotals){insist(x&&equal(Object.keys(x).sort(),[...keys].sort())&&keys.every(k=>Number.isFinite(x[k])&&x[k]>=0)&&x.modelTokens===0,'finite nonnegative complete resource totals');}
function add(a:FileFiniteResourceTotals,b:FileFiniteResourceTotals){for(const k of keys)a[k]+=b[k];return a;}
function within(a:FileFiniteResourceTotals,b:FileFiniteResourceTotals){return keys.every(k=>a[k]<=b[k]+1e-9);}
function read(file:string):any {const s=fs.lstatSync(file);insist(s.isFile()&&!s.isSymbolicLink()&&s.size<24*1024*1024,'bounded direct journal');return JSON.parse(fs.readFileSync(file,'utf8'));}
function atomic(file:string,value:unknown){const tmp=file+'.'+randomUUID()+'.tmp',fd=fs.openSync(tmp,'wx');try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}try{fs.renameSync(tmp,file);}catch(e){if(fs.existsSync(tmp))fs.unlinkSync(tmp);throw e;}}

/** Trusted-host resource ownership, scoped to one continuing release root.
 * Unknown suites retain their reservation. Reconciliation never repeats effects.
 * This journal is not a distributed transaction or a signed remote attestation. */
export class FileFiniteCostJournal {
 private readonly identity:Identity;
 private readonly file:string;
 constructor(series:FileFiniteCostSeries,tenantId:string,programs:Record<string,string>){
  insist(path.isAbsolute(series.root)&&path.isAbsolute(series.releaseRoot)&&path.resolve(series.root)!==path.resolve(series.releaseRoot),'absolute distinct series and deployment roots');valid(series.limits);
  insist(series.limits.cpuMs>0&&series.limits.wallMs>0&&series.limits.credits>0&&Number.isSafeInteger(series.limits.queries)&&Number.isSafeInteger(series.limits.actions),'global budget');
  insist(series.collectionBudgetRoot===undefined||path.isAbsolute(series.collectionBudgetRoot),'absolute collection budget root');
  this.identity={version:'file-finite-cost-series.v1',root:path.resolve(series.root),releaseRoot:path.resolve(series.releaseRoot),tenantId,programs,limits:structuredClone(series.limits),...(series.collectionBudgetRoot?{collectionBudgetRoot:series.collectionBudgetRoot}:{})};
  this.file=path.join(this.identity.root,'costs.json');
 }
 private lock(){const root=this.identity.root;insist(!fs.existsSync(path.join(root,'release.recovery.lock')),'lease recovery pending');const file=path.join(root,'release.lock'),owner=JSON.stringify({pid:process.pid,owner:randomUUID()});
  const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,owner);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}return ()=>{insist(fs.readFileSync(file,'utf8')===owner,'lease changed');fs.unlinkSync(file);};
 }
 private read():FileFiniteCostState {
  const s=read(this.file) as FileFiniteCostState,{entries,...identity}=s;insist(equal(identity,this.identity)&&Array.isArray(entries)&&entries.length<=64,'immutable series identity or capacity');
  const ids=new Set<string>(),roots=new Set<string>(),claims=new Set<string>();let previous:string|null=null;
  for(const [i,e]of entries.entries()){
   insist(e.sequence===i&&typeof e.id==='string'&&/^[a-zA-Z0-9._-]{1,96}$/.test(e.id)&&!ids.has(e.id)&&path.isAbsolute(e.root)&&!roots.has(e.root)&&/^[a-f0-9]{64}$/.test(e.planDigest),'entry identity');
   insist(e.predecessorId===previous&&e.phase===(i?'promotion':'admission'),'ordered suite ancestry');valid(e.reserved);
   if(e.status==='settled'){
    valid(e.actual!);const r=e.receipt!;insist(r&&Number.isSafeInteger(r.at)&&r.at>=0&&Array.isArray(r.claims)&&r.claims.length>0&&r.claims.length<=256,'complete settlement');
    const {digest,...body}=r;insist(digest===finiteDigest({entry:{id:e.id,planDigest:e.planDigest,sequence:i},actual:e.actual,...body}),'receipt anchor');
    for(const c of r.claims){insist(typeof c==='string'&&!claims.has(c),'process or effect cost claimed twice');claims.add(c);}
    insist(r.verdict.evidenceId===e.id&&r.verdict.phase===e.phase&&r.verdict.status!=='unidentifiable','settled verdict identity');
   }else insist(e.status==='reserved'&&i===entries.length-1&&e.actual===undefined&&e.receipt===undefined,'unsettled suite must retain the last reservation');
   ids.add(e.id);roots.add(e.root);previous=e.id;
  }
  const marker=read(this.identity.releaseRoot+'.evidence-series.json');insist(equal(marker.identity,this.identity)&&marker.initialized===true,'deployment cost owner changed or initialization unconfirmed');
  const {sequence,status,actual,receipt,...first}=entries[0]??{};insist(equal(first,marker.initial),'original series reservation');return s;
 }
 snapshot(){return structuredClone(this.read());}
 entry(id:string){const e=this.read().entries.find(x=>x.id===id);insist(e,'suite not reserved');return structuredClone(e!);}
 reserve(request:Reservation){
  valid(request.reserved);fs.mkdirSync(this.identity.root,{recursive:true});insist(fs.realpathSync(this.identity.root)===this.identity.root,'direct series directory');
  const unlock=this.lock();try{
   const marker=this.identity.releaseRoot+'.evidence-series.json';
   if(!fs.existsSync(marker)){
    insist(!fs.existsSync(this.file),'missing durable deployment cost owner');
    if(fs.existsSync(path.join(this.identity.releaseRoot,'release.json'))){const r=read(path.join(this.identity.releaseRoot,'release.json'));insist(r.runs.length===0&&r.revisions.length===0,'unaccounted existing deployment cannot start a new cost series');}
    const fd=fs.openSync(marker,'wx');try{fs.writeFileSync(fd,JSON.stringify({identity:this.identity,initial:request,initialized:false}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   }
   const owner=read(marker);insist(equal(owner.identity,this.identity),'deployment already owns another cost series');
   if(owner.initialized!==true){
    insist(owner.initialized===false&&equal(owner.initial,request)&&request.phase==='admission'&&request.predecessorId===null,'unconfirmed initialization must retry the same reservation');
    insist(within(request.reserved,this.identity.limits),'cumulative resource reservation exceeds remaining budget');
    const initial:FileFiniteCostState={...this.identity,entries:[{...structuredClone(request),sequence:0,status:'reserved'}]};
    if(fs.existsSync(this.file))insist(equal(read(this.file),initial),'initialization contains unconfirmed extra activity');else atomic(this.file,initial);
    atomic(marker,{...owner,initialized:true});
   }
   insist(fs.existsSync(this.file),'missing initialized checkpoint cannot reset spent resources');
   const state=this.read();
   const old=state.entries.find(x=>x.id===request.id);
   if(old){const {sequence,status,actual,receipt,...original}=old;insist(equal(original,request),'immutable suite reservation');return structuredClone(old);}
   insist(state.entries.length<64,'series capacity');const previous=state.entries.at(-1);
   insist((previous?.id??null)===request.predecessorId&&(!previous||previous.status==='settled'),'pending or wrong predecessor');
   insist(!previous||previous.receipt!.verdict.status==='accepted','rejected predecessor cannot authorize continuation');
   insist(request.phase===(previous?'promotion':'admission'),'ordered phase');
   const total=state.entries.reduce((n,e)=>add(n,e.actual??e.reserved),zero());add(total,request.reserved);insist(within(total,state.limits),'cumulative resource reservation exceeds remaining budget');
   const entry:FileFiniteCostEntry={...structuredClone(request),sequence:state.entries.length,status:'reserved'};state.entries.push(entry);atomic(this.file,state);insist(equal(this.read(),state),'reservation acknowledgment pending');return structuredClone(entry);
  }finally{unlock();}
 }
 settle(id:string,actual:FileFiniteResourceTotals,claims:string[],verdict:GoalEvidenceVerdict,at:number):GoalEvidenceVerdict {
  valid(actual);const unlock=this.lock();try{
   const state=this.read(),entry=state.entries.find(x=>x.id===id);insist(entry,'missing reservation');
   const previous=state.entries.slice(0,entry!.sequence),usedClaims=new Set(previous.flatMap(e=>e.receipt!.claims));
   insist(claims.length>0&&new Set(claims).size===claims.length&&claims.every(x=>!usedClaims.has(x)),'process or effect cost claimed twice');
   const total=previous.reduce((n,e)=>add(n,e.actual!),zero());add(total,actual);
   const result=structuredClone(verdict);result.budgetVerified&&=within(total,state.limits)&&within(actual,entry!.reserved);
   if(!result.budgetVerified)result.status='rejected';
   result.evidenceDigest=finiteDigest({evidence:verdict.evidenceDigest,sequence:entry!.sequence,planDigest:entry!.planDigest,previous:previous.at(-1)?.receipt?.digest??null,actual,claims});
   if(entry!.status==='settled'){
    insist(equal(entry!.actual,actual)&&equal(entry!.receipt!.claims,claims)&&equal(entry!.receipt!.verdict,result),'settlement contradicts original facts');return structuredClone(result);
   }
   const body={at,claims:[...claims],verdict:result};entry!.status='settled';entry!.actual=structuredClone(actual);entry!.receipt={...body,digest:finiteDigest({entry:{id:entry!.id,planDigest:entry!.planDigest,sequence:entry!.sequence},actual,...body})};
   atomic(this.file,state);insist(equal(this.read(),state),'settlement acknowledgment pending');return structuredClone(result);
  }finally{unlock();}
 }
}
