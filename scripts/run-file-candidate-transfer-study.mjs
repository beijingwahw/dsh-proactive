// Run: node --import tsx scripts/run-file-candidate-transfer-study.mjs <new-directory> [--dist]
// Fixed adverse mechanism probes, with real local effects. No deployment claim.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts');
const root=path.resolve(process.argv[2]??'');assert.ok(process.argv[2]&&!fs.existsSync(root),'new output directory required');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex'),write=(name,x)=>fs.writeFileSync(path.join(root,name),JSON.stringify(x,null,2)+'\n',{flag:'wx'});
const sourcePath=path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch40/fixtures-source-v2/full/state.json'),sourceBytes=fs.readFileSync(sourcePath),source=JSON.parse(sourceBytes);
const optionsForRestore=(dir,s)=>{const o={root:dir,...s.config};for(const k of ['actionEntropy','informationEntropy','finiteFeedbackEntropy'])if(o[k])o[k]={...o[k],draw:()=>{throw Error('restore consumed entropy');}};return o;};
// Full source replay, not a digest or a caller-supplied posterior as authority.
const restoredSource=new FileChangeDomain(optionsForRestore(path.dirname(sourcePath),source));assert.deepEqual(restoredSource.snapshot(),source);
const sourceEvents=structuredClone(source.finiteEvidence.model.events),cutoff=sourceEvents.at(-1).at;
assert.equal(sourceEvents.length,18);assert.equal(source.finiteClaims.summary.status,'rejected');assert.ok(source.finiteEvidence.model.weights[1]>.99);
fs.mkdirSync(root,{recursive:true});
const plan={version:'file-candidate-transfer-plan.v1',classification:'selected deterministic transfer counterexamples; synthetic mechanism and fake task clock',
 source:{path:sourcePath,sha256:hash(sourceBytes),cutoff,eventIds:sourceEvents.map(e=>e.id)},
 fitting:{rule:'uniform-new-prior-refit-all-closed-source-events.v1',newPriors:[.5,.5],sourceAdmission:'read-only-full-domain-replay',originalReceiptsRewritten:false},
 cases:[{id:'inverse-continues',relations:[1,1,1,1,1,1]},{id:'copy-returns',relations:[0,0,0,0,0,0]},{id:'copy-then-inverse',relations:[0,0,0,1,1,1]}],
 controls:['full','frozen','static'],pairsPerRun:6,actionDrawNumerator:2**47,queryBudget:6,tariffBudget:19.8,
 processCostMeasured:false,productionAdmission:false,registeredBeforeFittingAndFutureExecution:true};
write('plan.json',plan);
// Changing the prior creates a new model. No old guard, receipt or event is reset.
const start=performance.now(),cpu=process.cpuUsage(),newWorld=structuredClone(source.config.finiteEvidence.world);
newWorld.models.forEach((m,i)=>m.prior=plan.fitting.newPriors[i]);
const fitted=restoredSource.evidenceModelStudy(newWorld).snapshot;assert.equal(fitted.status,'ready');newWorld.models.forEach((m,i)=>m.prior=fitted.weights[i]);
const used=process.cpuUsage(cpu),candidate={version:'file-candidate-transfer-study.v1',kind:'research-candidate-not-production-release',source:plan.source,fit:plan.fitting,
 fittedWorld:newWorld,fittedState:fitted,trainingCutoff:cutoff,observedFittingResources:{cpuMicros:used.user+used.system,wallMs:performance.now()-start},
 productionAcceptance:null,claimBudget:'separate test families are mechanism probes; no familywise or population certificate'};
write('candidate.json',candidate);
const rows=[];
for(const scenario of plan.cases)for(const mode of plan.controls){
 const id=scenario.id+'-'+mode,dir=path.join(root,id);fs.mkdirSync(path.join(dir,'input'),{recursive:true});let now=cutoff+10000;
 const setFiles=(revision,good)=>{for(let i=0;i<2;i++)fs.writeFileSync(path.join(dir,'input','s'+i+'.txt'),JSON.stringify({schema:'config.v1',revision,value:i===good?42:-1,unit:'ms'}));};setFiles(0,0);
 const pairs=Array.from({length:6},(_,i)=>{const at=cutoff+10000+i*6000,phase='eval',target={id:id+'-g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};return {
  query:{id:id+'-q'+i,phase,purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:'c',target}},
  goal:{...target,phase,informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:id+'-q'+i}}};});
 const opts={...source.config,root:dir,mode,informationBudget:6,now:()=>now,actionEntropy:{method:'host-uniform-48.v1',sourceId:'candidate-transfer-fixed-tape',draw:()=>2**47},
  finiteEvidence:{...source.config.finiteEvidence,world:newWorld,pairs,tariffBudget:19.8,diagnostic:{version:'bounded-value-probe.v1',maxQueries:0,maxCost:0}}};
 const d=new FileChangeDomain(opts),empty=d.snapshot();assert.equal(empty.records.length,0);assert.equal(empty.operations.records.length,0);assert.equal(empty.finiteEvidence.model.events.length,0);
 assert.deepEqual(empty.finiteEvidence.model.weights,fitted.weights);write(id+'-before.json',empty);
 for(let i=0;i<6;i++){
  const {query:q,goal:g}=pairs[i];now=q.windowStart;await d.plan(q);setFiles(2*i+1,i%2);now=q.windowEnd;await d.acquireInformation(q.id);d.closeUnexecuted(q.id,'observation only');
  now=g.windowStart;await d.plan(g);setFiles(2*i+2,scenario.relations[i]?(1-i%2):(i%2));now=g.windowEnd;await d.execute(g.id,i%2?'ordinary':'prospective');d.settle(g.id);
 }
 const bytes=fs.readFileSync(path.join(dir,'state.json')),state=d.snapshot();assert.deepEqual(JSON.parse(bytes),state);
 assert.deepEqual(new FileChangeDomain(optionsForRestore(dir,state)).snapshot(),state);assert.deepEqual(fs.readFileSync(path.join(dir,'state.json')),bytes);
 assert.ok(state.records.every(r=>r.decision.at>cutoff&&!source.records.some(s=>s.task.id===r.task.id||s.decision.id===r.decision.id)));
 rows.push({id,mode,scenario:scenario.id,records:state.records.length,fullStateRecovery:true,sourceEffectsReplayed:false,stateSha256:hash(bytes)});
}
assert.deepEqual(fs.readFileSync(sourcePath),sourceBytes);
write('completion.json',{version:'file-candidate-transfer-completion.v1',node:process.version,implementation:process.argv.includes('--dist')?'dist':'source',rows,
 sourceUnchanged:true,originalRejectedFamilyUnchanged:true,productionPolicyActivated:false,wholeProcessNetAdvantage:null});
console.log(JSON.stringify({root,runs:rows.length,records:rows.reduce((n,r)=>n+r.records,0),candidateInversePrior:fitted.weights[1],productionPolicyActivated:false}));
