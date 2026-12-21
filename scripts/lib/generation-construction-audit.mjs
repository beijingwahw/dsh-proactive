// Narrow independent verifier for the reviewed batch50 constructor failure.
// It does not infer nonexecution for arbitrary failed programs or remote tools.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';import {syncBuiltinESMExports} from 'node:module';
import {scoreProcessTree} from '../../src/runtime/finite-evidence-audit/process-tree-cost.mjs';
const CODE='f3d16346fd5142eb778f8c8efbb8e2a0cf36df5e99ab77e18799a604ba6aa994';
const PROTOCOL='eeef12bf100678ef9bceb29d2cf7874e3541fa1bc44d2e5140a8ff5fd6ca232c';
const VERIFIER='file-generation-constructor.v1';
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v;
export const constructionDigest=v=>hash(JSON.stringify(canonical(v)));
const normalized=p=>p.split(path.sep).join('/');
function bytes(file){assert.equal(fs.realpathSync(file),path.resolve(file),'direct original file');const s=fs.lstatSync(file);assert.ok(s.isFile()&&!s.isSymbolicLink()&&s.size<32*1024*1024);return fs.readFileSync(file);}
const json=file=>JSON.parse(bytes(file));
function inventory(root){const files={},directories=[];
 const walk=dir=>{assert.equal(fs.realpathSync(dir),dir);for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name),relative=normalized(path.relative(root,p));assert.ok(!e.isSymbolicLink());
  if(e.isDirectory()){directories.push(relative);walk(p);}else{assert.ok(e.isFile());files[relative]=hash(bytes(p));}
 }};walk(root);return {files,directories:directories.sort()};
}
const reservation=a=>Object.fromEntries(['id','operationId','occurrence','outputRoot','request','toolBudget'].map(k=>[k,a[k]]));
export function readGenerationConstructionFacts(root){
 root=path.resolve(root);const owner=json(root+'.collection.json'),budget=json(path.join(owner.budgetRoot,'budget.json'));
 const attempt=budget.attempts.find(a=>a.id===owner.attemptId);assert.ok(attempt,'original attempt');
 const protocolRaw=bytes(root+'.protocol.json'),source=path.join(root,'costs/source'),outer=path.dirname(attempt.reportPath);
 return {root,owner,budgetIdentity:Object.fromEntries(Object.entries(budget).filter(([k])=>k!=='attempts')),attempt,
  protocolRaw:protocolRaw.toString('utf8'),tree:inventory(root),
  outerRequestRaw:bytes(path.join(outer,'request.json')).toString('utf8'),outerReport:json(path.join(outer,'report.json')),
  sourceRequestRaw:bytes(path.join(source,'request.json')).toString('utf8'),sourceReport:json(path.join(source,'report.json')),
  sourceStderr:bytes(path.join(source,'report.json.stderr')).toString('utf8'),sourceStdout:bytes(path.join(source,'report.json.stdout')).toString('utf8'),
  outerStdout:bytes(path.join(outer,'report.json.stdout')).toString('utf8'),outerStderr:bytes(path.join(outer,'report.json.stderr')).toString('utf8'),
  inputs:['s0','s1'].map(s=>json(path.join(root,'source/input',s+'.txt')))};
}
// This structural check alone is not a certificate: audit below also executes
// the reviewed archived constructor with filesystem and entropy tripwires.
export function validateGenerationConstructionFacts(f){
 const p=JSON.parse(f.protocolRaw),a=f.attempt,r=reservation(a),outerRequest=JSON.parse(f.outerRequestRaw),sourceRequest=JSON.parse(f.sourceRequestRaw),workspace=outerRequest.cwd;
 assert.equal(hash(f.protocolRaw),PROTOCOL,'only the independently reviewed protocol is supported');
 assert.equal(p.version,'file-generation-native.v1');assert.equal(p.counts.source,2);
 assert.equal(r.outputRoot,f.root);assert.deepEqual(r.request,outerRequest);assert.equal(a.id,'generation-study');
 assert.deepEqual(f.owner,{version:'file-collection-owner.v1',budgetRoot:f.budgetIdentity.root,tenantId:f.budgetIdentity.tenantId,attemptId:a.id,inputDigest:constructionDigest(r),identityDigest:constructionDigest(f.budgetIdentity)});
 assert.equal(f.budgetIdentity.tenantId,p.template.tenantId);assert.ok(a.launchAt>=a.at);
 const script=path.join(workspace,'scripts/run-file-generation-native.mjs');
 assert.deepEqual(outerRequest.args,[script,'--collect',f.root]);assert.deepEqual(sourceRequest.args,[script,'--stage',f.root,'source']);
 assert.equal(sourceRequest.cwd,workspace);assert.equal(sourceRequest.executable,outerRequest.executable);
 assert.deepEqual(sourceRequest.budget,{cpuMs:30000,wallMs:60000});assert.equal(sourceRequest.pollMs,10);
 const costs={collector:scoreProcessTree(f.outerReport,f.outerRequestRaw),source:scoreProcessTree(f.sourceReport,f.sourceRequestRaw)};
 for(const c of Object.values(costs))assert.ok(c.identifiable&&!c.success&&c.withinBudget&&c.rootExitCode===1,'complete failed local process required');
 assert.equal(a.process?.reportDigest,constructionDigest(f.outerReport));assert.deepEqual(a.process.report,f.outerReport);
 assert.ok(f.outerReport.hostStartedAt>=a.launchAt&&f.sourceReport.hostStartedAt>=f.outerReport.hostStartedAt&&f.sourceReport.hostFinishedAt<=f.outerReport.hostFinishedAt);
 assert.ok(costs.source.cpuMs<=costs.collector.cpuMs&&costs.source.wallMs<=costs.collector.wallMs);
 const code=Object.entries(p.code).map(([file,digest])=>{const relative=normalized(path.relative(workspace,file));assert.ok(!relative.startsWith('../')&&!path.isAbsolute(relative));assert.equal(f.tree.files['source-snapshot/'+relative],digest);return [relative,digest];}).sort(([a],[b])=>a<b?-1:a>b?1:0);
 assert.equal(code.length,227);assert.equal(hash(JSON.stringify(code)),CODE,'reviewed complete source inventory');
 const expected=['costs/source/request.json','costs/source/report.json','costs/source/report.json.stdout','costs/source/report.json.stderr','source/input/s0.txt','source/input/s1.txt',...code.map(([file])=>'source-snapshot/'+file)].sort();
 assert.deepEqual(Object.keys(f.tree.files).sort(),expected,'no post-construction files or unreviewed imports');
 const directories=new Set();for(const file of expected){const parts=file.split('/');parts.pop();while(parts.length){directories.add(parts.join('/'));parts.pop();}}
 assert.deepEqual(f.tree.directories,[...directories].sort(),'no post-construction directories');
 for(const x of f.inputs)assert.deepEqual(x,{schema:'config.v1',revision:0,value:42,unit:'ms'});
 assert.equal(f.sourceStdout,'');assert.deepEqual(JSON.parse(f.outerStdout.trim()),{stage:'source',status:1});
 const base=pathToFileURL(workspace+path.sep).href;
 assert.ok(f.sourceStderr.includes('Error: finite policy: invalid scheduled identity or window')&&f.sourceStderr.includes(`at new FileFinitePolicy (${base}dist/index.mjs:114662:5)`)
  &&f.sourceStderr.includes(`at new FileChangeDomain (${base}dist/index.mjs:115024:58)`)&&f.sourceStderr.includes(`${base}scripts/run-file-generation-native.mjs:74:11`),'original reviewed constructor stack');
 assert.ok(f.outerStderr.includes(`${base}scripts/run-file-generation-native.mjs:66:309`),'collector stopped on its first failed stage');
 if(a.business){assert.deepEqual(a.business,{tariff:0,queries:0,actions:0,evidenceDigest:a.business.evidenceDigest});assert.equal(a.reconciliation?.kind,'verified-business-nonexecution');}
 return {protocol:p,reservation:r,costs,workspace};
}
export async function auditGenerationConstructionFailure(root){
 const f=readGenerationConstructionFacts(root),v=validateGenerationConstructionFacts(f);
 const {FileChangeDomain}=await import(pathToFileURL(path.join(f.root,'source-snapshot/dist/index.mjs')).href);
 // The reviewed worker computes every window from one clock value; regardless
 // of that value each deadline exceeds its window end by 1500 ms. Reconstruct
 // those options without running the worker or its execute loop.
 const start=f.sourceReport.hostStartedAt+1800,pairs=Array.from({length:2},(_,i)=>{const at=start+6000*i,target={id:'source-g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5500};return {
  query:{id:'source-q'+i,phase:'eval',purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2500,evidencePlan:{context:'c',target}},
  goal:{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:'source-q'+i}}};});
 for(const p of pairs)for(const t of [p.query,p.goal])assert.equal(t.deadlineAt-t.windowEnd,1500);
 const t=structuredClone(v.protocol.template);t.finiteEvidence.world.models.forEach((m,i)=>m.prior=i?.75:.25);
 const accessed=[],original={};let entropy=0,error;
 for(const name of ['realpathSync','mkdirSync','writeFileSync','openSync','renameSync','unlinkSync','rmSync']){original[name]=fs[name];fs[name]=()=>{accessed.push(name);throw Error('constructor reached filesystem boundary');};}
 syncBuiltinESMExports();
 try{new FileChangeDomain({...t,root:path.join(f.root,'source'),mode:'full',informationBudget:2,
  actionEntropy:{method:'host-uniform-48.v1',sourceId:'finite-release-host-48.v1',draw:()=>{entropy++;throw Error('constructor reached business entropy');}},finiteEvidence:{...t.finiteEvidence,pairs,tariffBudget:6.6}});}catch(e){error=e;}
 finally{for(const [name,fn]of Object.entries(original))fs[name]=fn;syncBuiltinESMExports();}
 assert.equal(error?.message,'finite policy: invalid scheduled identity or window');assert.deepEqual(accessed,[]);assert.equal(entropy,0);
 // Re-read all originals after the semantic check; it must be a read-only proof.
 const again=readGenerationConstructionFacts(f.root);assert.deepEqual(again,f);
 const proof={version:'file-generation-construction-proof.v1',verifierId:VERIFIER,scope:'reviewed cooperative local collector; not arbitrary remote actions',root:f.root,budgetRoot:f.owner.budgetRoot,tenantId:f.owner.tenantId,attemptId:f.attempt.id,
  reservationDigest:constructionDigest(v.reservation),processReportDigest:constructionDigest(f.outerReport),sourceReportDigest:constructionDigest(f.sourceReport),protocolDigest:PROTOCOL,reviewedCodeDigest:CODE,outputInventoryDigest:constructionDigest(f.tree),
  semantics:{businessGatewayConstructed:false,businessInvocations:0,constructorRejected:true,deadlineExcessMs:1500,maximumAllowedExcessMs:1000,filesystemBoundaryCalls:accessed.length,entropyCalls:entropy},
  costs:v.costs,processCostRetained:v.costs.collector.cost,automaticReplayPermitted:false};
 return {proof,evidence:{version:'file-collection-nonexecution.v1',verifierId:VERIFIER,reservationDigest:proof.reservationDigest,processReportDigest:proof.processReportDigest,evidenceDigest:constructionDigest(proof)}};
}
