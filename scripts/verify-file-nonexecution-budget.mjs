// Run: node --import tsx scripts/verify-file-nonexecution-budget.mjs
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import crypto from 'node:crypto';import assert from 'node:assert/strict';
const api=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts');
const {finiteDigest}=await import('../src/runtime/file-finite-binding.ts');
const arg=n=>{const i=process.argv.indexOf(n);return i<0?null:process.argv[i+1];},keep=arg('--fixtures'),results=[];
if(keep){assert.ok(!fs.existsSync(keep));fs.mkdirSync(keep,{recursive:true});}
const read=p=>JSON.parse(fs.readFileSync(p));
async function check(name,work){
 if(arg('--filter')&&!name.includes(arg('--filter')))return;
 const root=keep?path.resolve(keep,String(results.length)):fs.mkdtempSync(path.join(os.tmpdir(),'nonexecution-budget-'));if(keep)fs.mkdirSync(root);
 let now=100;
 try{
  const options={root:path.join(root,'budget'),tenantId:'tenant',limits:{cpuMs:1000,wallMs:2000,credits:10,queries:4,actions:4,modelTokens:0},now:()=>now};
  const b=new api.FileCollectionBudget(options),input={id:'failed-1',operationId:'study-1',occurrence:'once',outputRoot:path.join(root,'output'),
   request:{version:'process-tree-request.v1',executable:process.execPath,args:['-e','process.exit(1)'],cwd:process.cwd(),budget:{cpuMs:500,wallMs:1000},pollMs:10},toolBudget:{tariff:2,queries:4,actions:4}};
  b.reserve(input);b.claimLaunch(input.id);const a=b.snapshot().attempts[0],raw=JSON.stringify(input.request);
  const report={version:'process-tree-report.v1',runId:input.id,requestSha256:crypto.createHash('sha256').update(raw).digest('hex'),request:input.request,status:'observed',hostStartedAt:200,hostFinishedAt:400,rootPid:1000,
   measurement:{clock:'QueryPerformanceCounter',scope:'windows-job-tree-through-zero-active',suspendedBeforeAssignment:true,breakawayAllowed:false,user100ns:1000000,kernel100ns:0,frequency:1000,rootExitCode:1,totalProcesses:1,activeProcesses:0,rootPid:1000,peakActiveProcesses:1,startTicks:'200',endTicks:'400',cpuMs:100,wallMs:200,termination:'none'}};
  fs.writeFileSync(a.reportPath,JSON.stringify(report));now=500;b.observe(input.id);
  const evidence={version:'file-collection-nonexecution.v1',verifierId:'test-independent-constructor',reservationDigest:finiteDigest(input),processReportDigest:finiteDigest(report),evidenceDigest:'a'.repeat(64)};
  await work({root,b,input,options,evidence,report,a,file:path.join(options.root,'budget.json')});results.push({name,passed:true});
 }catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1800)});}
 finally{if(!keep){assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}}
}
await check('verified nonexecution releases only business caps and retains actual failed process costs',f=>{
 const before=f.b.snapshot().attempts[0].process;assert.equal(f.b.liability().credits,2.12);
 const a=f.b.settleUnexecuted(f.input.id,f.evidence);assert.equal(a.state,'closed');assert.deepEqual(a.process,before);assert.equal(a.process.success,false);
 assert.deepEqual(a.business,{tariff:0,queries:0,actions:0,evidenceDigest:f.evidence.evidenceDigest});assert.equal(a.reconciliation.kind,'verified-business-nonexecution');
 assert.deepEqual(f.b.liability(),{cpuMs:100,wallMs:200,credits:.12000000000000001,queries:0,actions:0,modelTokens:0});
 assert.deepEqual(api.FileCollectionBudget.open(f.options.root).snapshot(),f.b.snapshot());
});
await check('closed proof never grants replay of the original attempt or business occurrence',f=>{
 f.b.settleUnexecuted(f.input.id,f.evidence);assert.throws(()=>f.b.claimLaunch(f.input.id));
 assert.throws(()=>f.b.reserve({...f.input,id:'renamed',outputRoot:path.join(f.root,'other')}),/occurrence/);
 const next=f.b.reserve({...f.input,id:'new-1',operationId:'new-study',outputRoot:path.join(f.root,'new')});assert.equal(next.state,'reserved');
 assert.equal(f.b.liability().cpuMs,600);assert.equal(f.b.liability().wallMs,1200);assert.equal(f.b.liability().queries,4);
});
await check('foreign reservation process verifier or arbitrary evidence fields cannot settle',f=>{
 for(const evidence of [{...f.evidence,reservationDigest:'b'.repeat(64)},{...f.evidence,processReportDigest:'b'.repeat(64)},
  {...f.evidence,verifierId:''},{...f.evidence,evidenceDigest:'not-a-digest'},{...f.evidence,tariff:0},{...f.evidence,version:'wrong'}])assert.throws(()=>f.b.settleUnexecuted(f.input.id,evidence));
 assert.equal(f.b.snapshot().attempts[0].state,'observed');assert.equal(f.b.liability().queries,4);
});
await check('missing original process receipt cannot close even with an otherwise matching proof',f=>{
 fs.unlinkSync(f.a.reportPath);assert.throws(()=>f.b.settleUnexecuted(f.input.id,f.evidence));assert.equal(f.b.liability().credits,2.12);assert.equal(f.b.snapshot().attempts[0].process.cpuMs,100);
});
await check('unknown active process cannot be converted to nonexecution',f=>{
 const s=read(f.file);s.attempts[0].process=null;s.attempts[0].state='unknown';fs.writeFileSync(f.file,JSON.stringify(s));
 const r=read(f.a.reportPath);r.measurement.activeProcesses=1;fs.writeFileSync(f.a.reportPath,JSON.stringify(r));
 assert.equal(f.b.observe(f.input.id).state,'unknown');assert.throws(()=>f.b.settleUnexecuted(f.input.id,f.evidence));assert.equal(f.b.liability().cpuMs,500);
});
await check('successful process must not use the failed-construction settlement mode',f=>{
 const s=read(f.file),r=read(f.a.reportPath);r.measurement.rootExitCode=0;fs.writeFileSync(f.a.reportPath,JSON.stringify(r));s.attempts[0].process=null;s.attempts[0].state='unknown';fs.writeFileSync(f.file,JSON.stringify(s));
 f.b.observe(f.input.id);assert.throws(()=>f.b.settleUnexecuted(f.input.id,{...f.evidence,processReportDigest:finiteDigest(r)}));assert.equal(f.b.snapshot().attempts[0].business,null);
});
await check('exact settlement retry is stable and conflicting proof cannot rewrite known facts',f=>{
 const a=f.b.settleUnexecuted(f.input.id,f.evidence),bytes=fs.readFileSync(f.file);assert.deepEqual(f.b.settleUnexecuted(f.input.id,f.evidence),a);assert.deepEqual(fs.readFileSync(f.file),bytes);
 assert.throws(()=>f.b.settleUnexecuted(f.input.id,{...f.evidence,evidenceDigest:'b'.repeat(64)}));
 assert.throws(()=>f.b.settleReconciled(f.input.id,{tariff:0,queries:0,actions:0,evidenceDigest:f.evidence.evidenceDigest},'some-suite'));
 assert.deepEqual(f.b.snapshot().attempts[0],a);
});
await check('known nonzero business facts cannot be erased by a nonexecution proof',f=>{
 f.b.settleReconciled(f.input.id,{tariff:1,queries:1,actions:1,evidenceDigest:'b'.repeat(64)},'suite');const before=f.b.snapshot();
 assert.throws(()=>f.b.settleUnexecuted(f.input.id,f.evidence));assert.deepEqual(f.b.snapshot(),before);
});
await check('postcommit acknowledgment loss restores one closure without replay',f=>{
 const rename=fs.renameSync;let failed=false;fs.renameSync=(from,to)=>{const out=rename(from,to);if(!failed&&to===f.file){failed=true;throw Error('lost settlement acknowledgment');}return out;};
 try{assert.throws(()=>f.b.settleUnexecuted(f.input.id,f.evidence),/acknowledgment/);}finally{fs.renameSync=rename;}
 assert.equal(f.b.snapshot().attempts[0].state,'closed');assert.deepEqual(f.b.settleUnexecuted(f.input.id,f.evidence),f.b.snapshot().attempts[0]);assert.throws(()=>f.b.claimLaunch(f.input.id));
});
await check('prewrite failure keeps reservation until the exact proof is committed',f=>{
 const before=fs.readFileSync(f.file),rename=fs.renameSync;fs.renameSync=(from,to)=>{if(to===f.file)throw Error('settlement write failed');return rename(from,to);};
 try{assert.throws(()=>f.b.settleUnexecuted(f.input.id,f.evidence),/write failed/);}finally{fs.renameSync=rename;}
 assert.deepEqual(fs.readFileSync(f.file),before);assert.equal(f.b.liability().queries,4);f.b.settleUnexecuted(f.input.id,f.evidence);assert.equal(f.b.liability().queries,0);
});
await check('restart rejects missing forged or nonzero nonexecution markers',f=>{
 f.b.settleUnexecuted(f.input.id,f.evidence);const before=fs.readFileSync(f.file);
 for(const mutate of [s=>{delete s.attempts[0].reconciliation;},s=>{s.attempts[0].business.actions=1;},s=>{s.attempts[0].reconciliation.reservationDigest='b'.repeat(64);},s=>{s.attempts[0].reconciliation.extra=true;}]){
  const s=JSON.parse(before);mutate(s);fs.writeFileSync(f.file,JSON.stringify(s));assert.throws(()=>api.FileCollectionBudget.open(f.options.root));fs.writeFileSync(f.file,before);
 }
 assert.deepEqual(f.b.snapshot(),JSON.parse(before));
});
const report={results,passed:results.every(x=>x.passed)};if(arg('--report'))fs.writeFileSync(arg('--report'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report));if(!report.passed)process.exitCode=1;
