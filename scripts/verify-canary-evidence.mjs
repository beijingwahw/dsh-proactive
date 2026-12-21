// Run: node --import tsx scripts/verify-canary-evidence.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PolicyEvolver } from '../src/policy/policy-evolver.ts';
import { CounterfactualDecisionLedger } from '../src/runtime/counterfactual-decision-ledger.ts';
const results=[];async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message.slice(0,600)});}}
function receipt(policyVersion='candidate',nodeId='n'){return {nodeId,taskType:'fs',chosenModel:'a',candidates:['a'],policyVersion,context:{},predictions:{a:0.8},behaviorProbabilities:{a:1},budget:{tokens:100,cost:null,wallClockMs:1000}};}
function record(ledger,policy='candidate',quality=1){const d=ledger.capture(receipt(policy));ledger.settle('fs',{nodeId:'n',modelId:'a',quality,success:quality>0.5,evidenceKind:quality>0.5?'tool-completed':'capability-failure'},d.id);return ledger.list(1)[0];}
async function fixture(config={}){
 const e=new PolicyEvolver({requireOutcomeProvenance:true,canaryMinSamples:5,canaryPromoteSamples:10,...config});
 const b=e.getCurrentPolicy();await e.deployPolicy({...b,id:'candidate',version:b.version+1,origin:'mutation',parentId:b.id,params:{...b.params}});return e;
}
await check('strict live canary rejects unbound feedback rather than crediting current policy',async()=>{
 const e=await fixture();assert.throws(()=>e.reportOperationalOutcome({success:true,quality:1}),/provenance/);assert.equal(e.getStatus().canary.samples,0);
});
await check('late result is attributed to its actual execution version',async()=>{
 const e=await fixture(),l=new CounterfactualDecisionLedger();e.reportDecisionOutcome(record(l,'policy-baseline'));assert.equal(e.getStatus().canary.samples,0);
 e.reportDecisionOutcome(record(l));assert.equal(e.getStatus().canary.samples,1);
});
await check('300 same-millisecond results survive audit trimming and independent learning acknowledgement',async()=>{
 const e=await fixture(),fixedAt=Date.now(),l=new CounterfactualDecisionLedger({maxEntries:2,clock:()=>fixedAt,policyDeliveryEnabled:true});
 for(let i=0;i<300;i++)record(l);l.drain(()=>{},1000);
 const restored=new CounterfactualDecisionLedger();restored.restore(l.snapshot());assert.equal(restored.drainPolicy(r=>e.reportDecisionOutcome(r),1000),300);
 assert.equal(e.getStatus().canary.samples,300);assert.equal(e.getStatus().canary.status,'active');
});
await check('tool completion alone cannot promote a live policy to verified goal value',async()=>{
 const e=await fixture(),l=new CounterfactualDecisionLedger();for(let i=0;i<100;i++)e.reportDecisionOutcome(record(l));
 assert.equal(e.getStatus().canary.samples,100);assert.equal(e.getStatus().canary.status,'active');assert.notEqual(e.getStatus().stablePolicy.id,'candidate');
});
await check('unknown result is excluded and can later confirm once',async()=>{
 const e=await fixture(),l=new CounterfactualDecisionLedger(),d=l.capture(receipt());l.settle('fs',{nodeId:'n',modelId:'a',quality:0,success:false,evidenceKind:'outcome-unknown'},d.id);
 e.reportDecisionOutcome(l.list()[0]);assert.equal(e.getStatus().canary.samples,0);
 l.settle('fs',{nodeId:'n',modelId:'a',quality:1,success:true},d.id);const r=l.list()[0];e.reportDecisionOutcome(r);e.reportDecisionOutcome(r);assert.equal(e.getStatus().canary.samples,1);
});
await check('zero measured quality is observed degradation, not missing quality',async()=>{
 const e=await fixture({requireOutcomeProvenance:false});for(let i=0;i<5;i++)e.reportOperationalOutcome({success:true,quality:0});assert.equal(e.getStatus().canary.status,'rolled-back');
});
await check('partial canary evidence and dedup identities survive restart before delivery acknowledgement',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-canary-delivery-'));try{
 const persistPath=path.join(dir,'policy.json'),e=await fixture({persistPath}),l=new CounterfactualDecisionLedger(),r=record(l);e.reportDecisionOutcome(r);
 const restored=new PolicyEvolver({persistPath,requireOutcomeProvenance:true});assert.equal(restored.getStatus().canary.samples,1);restored.reportDecisionOutcome(r);assert.equal(restored.getStatus().canary.samples,1);
 const conflicting=structuredClone(r);conflicting.quality=0;conflicting.outcome=0;assert.throws(()=>restored.reportDecisionOutcome(conflicting));assert.equal(restored.getStatus().canary.samples,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
await check('failed canary persistence cannot acknowledge a delivered result',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-canary-disk-'));try{
 const blocker=path.join(dir,'blocker');fs.writeFileSync(blocker,'file');const e=await fixture(),l=new CounterfactualDecisionLedger({policyDeliveryEnabled:true});record(l);
 e.config.persistPath=path.join(blocker,'policy.json');assert.throws(()=>l.drainPolicy(r=>e.reportDecisionOutcome(r)));assert.equal(l.snapshot().policyOutbox.length,1);
 e.config.persistPath=path.join(dir,'repaired.json');assert.equal(l.drainPolicy(r=>e.reportDecisionOutcome(r)),1);assert.equal(e.getStatus().canary.samples,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
await check('restart recomputes canary counters from accepted events rather than trusting plausible totals',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-canary-counts-'));try{
 const persistPath=path.join(dir,'policy.json'),e=await fixture({persistPath}),l=new CounterfactualDecisionLedger();e.reportDecisionOutcome(record(l));
 const snap=JSON.parse(fs.readFileSync(persistPath,'utf8'));snap.canary.samples=2;snap.canary.successes=2;snap.canary.qualitySum=2;snap.canary.qualitySamples=2;fs.writeFileSync(persistPath,JSON.stringify(snap));
 assert.throws(()=>new PolicyEvolver({persistPath,requireOutcomeProvenance:true}));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
await check('pre-deployment persistence failure preserves both selected and actually deployed policy',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-canary-preflight-'));try{
 const blocker=path.join(dir,'blocker');fs.writeFileSync(blocker,'file');let switched=0;
 const e=new PolicyEvolver({requireOutcomeProvenance:true,persistPath:path.join(blocker,'p.json'),onDeploy:()=>{switched++;}}),before=e.getStatus();
 await assert.rejects(()=>e.deployPolicy({...e.getCurrentPolicy(),id:'candidate'}));assert.equal(switched,0);assert.equal(e.getCurrentPolicy().id,before.currentPolicy.id);assert.deepEqual(e.getStatus().canary,before.canary);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
await check('large valid persisted delivery backlog remains restorable below the documented byte limit',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-canary-backlog-'));try{
 const l=new CounterfactualDecisionLedger({policyDeliveryEnabled:true}),r=record(l),snap=l.snapshot();
 const records=Array.from({length:1500},(_,i)=>({...structuredClone(r),sequence:i+1,decision:{...structuredClone(r.decision),id:`decision-backlog-${i}`}}));
 snap.sequence=records.length;snap.records=records.slice(-2);snap.outbox=records;snap.policyOutbox=records;snap.consumed=records.map(r=>r.decision.id);
 const bytes=JSON.stringify(snap);assert.ok(Buffer.byteLength(bytes)<16*1024*1024);const persistPath=path.join(dir,'ledger.json');fs.writeFileSync(persistPath,bytes);
 const restored=new CounterfactualDecisionLedger({persistPath});assert.equal(restored.snapshot().policyOutbox.length,1500);assert.equal(restored.snapshot().outbox.length,1500);assert.equal(restored.after(1498).events.length,2);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
await check('strict A/B cannot assign a returned proxy score to the next traffic slot',async()=>{
 const e=new PolicyEvolver({requireOutcomeProvenance:true}),baseline=e.getCurrentPolicy();
 assert.throws(()=>e.startABBranch({...baseline,id:'unbound-branch',version:2}));
 assert.equal(e.peekABRoute(),'none');assert.equal(e.abReport().active,false);
 assert.equal(e.getCurrentPolicy().id,baseline.id);
});
await check('strict recovery retires an unfinished unbound experiment while retaining its sample counts',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'strict-ab-recovery-'));
 try{
  const persistPath=path.join(dir,'evolver.json'),old=new PolicyEvolver({persistPath});
  const base=old.getCurrentPolicy();
  old.startABBranch({...base,id:'legacy-branch',version:2});
  await old.routeOperationalOutcome({success:true,quality:1});
  old.reportOperationalOutcome({success:true}); // Existing host checkpoint.
  const restored=new PolicyEvolver({requireOutcomeProvenance:true,persistPath});
  assert.equal(restored.peekABRoute(),'none');
  const history=restored.abReport().history;
  assert.equal(history.at(-1).status,'retired');assert.equal(history.at(-1).challenger.samples,1);
  assert.equal(restored.getCurrentPolicy().id,base.id);
  assert.equal(await restored.routeOperationalOutcome({success:true}),'none');
  assert.deepEqual(new PolicyEvolver({requireOutcomeProvenance:true,persistPath}).abReport().history,history);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify({suite:'canary-evidence',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
