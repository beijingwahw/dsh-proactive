// Run: node --import tsx scripts/verify-file-finite-control-domain.mjs
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts'),results=[];
const definition=()=>({version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],models:Array.from({length:4},(_,k)=>({id:'m'+k,prior:.25,contexts:Object.fromEntries(['a','b'].map((context,i)=>[context,[false,true].map(q=>({query:[q,!q],goal:(k>>i)&1?[!q,q]:[q,!q],probability:.5}))]))}))});
const pairs=()=>Array.from({length:8},(_,i)=>{const start=10000+i*6000,phase=i<4?'train':'eval',context=i<4?'a':'b',target={id:'g'+i,windowStart:start+3000,windowEnd:start+4000,deadlineAt:start+5000};return {
 query:{id:'q'+i,phase,purpose:'observation-only',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000,evidencePlan:{context,target}},goal:{...target,phase,informationAccess:'unavailable',evidenceFrom:{context,taskId:'q'+i}}};});
async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,2300)});}}
async function fixture(mode,queryControl,work,world=definition()){const root=fs.mkdtempSync(path.join(os.tmpdir(),'finite-control-'));fs.mkdirSync(path.join(root,'input'));let now=10000;const write=(revision,good)=>{for(let s=0;s<2;s++)fs.writeFileSync(path.join(root,'input','s'+s+'.txt'),JSON.stringify({schema:'config.v1',revision,value:s===good?42:-1,unit:'ms'}));};write(0,0);
 const options={root,tenantId:'finite-control-fixture',scopes:['s0','s1'],seed:17,mode,information:'value',trainingInformation:'value',objective:'valid-config',forecast:'task-window',informationBudget:8,
  observationLearning:'verified-query-closure.v1',evidencePersistence:{version:'acquired-transition.v1',maxLagMs:3000,minimumPairs:1},actionSampling:'epsilon-uniform-48.v1',actionEntropy:{method:'host-uniform-48.v1',sourceId:'fixed-action-regression',draw:()=>2**47},
  ...(mode==='shuffled'?{feedbackAblation:'observed-scope-permutation.v1',finiteFeedbackEntropy:{method:'host-uniform-48.v1',sourceId:'separate-feedback-regression',draw:()=>0}}:{}),
  finiteEvidence:{version:'file-finite-policy.v2',world,pairs:pairs(),horizon:2,tariffBudget:26.4,maxNodes:40000,queryControl},now:()=>now};let d=new FileChangeDomain(options);
 const f={root,options,get d(){return d;},reopen(){d=new FileChangeDomain(options);return d;},async pair(i,flip=false){const p=options.finiteEvidence.pairs[i];now=p.query.windowStart;await d.plan(p.query);write(2*i+1,i%2);now=p.query.windowEnd;await d.acquireInformation(p.query.id);d.closeUnexecuted(p.query.id,'finite control fixture');now=p.goal.windowStart;await d.plan(p.goal);write(2*i+2,flip?1-i%2:i%2);now=p.goal.windowEnd;await d.execute(p.goal.id,i%2?'prospective':'ordinary');d.settle(p.goal.id);}};
 try{await work(f);}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
}
const training=[];
await test('all controls learn the same source mechanism while the future task mechanism remains unresolved',async()=>{
 for(const [mode,control]of [['full','value'],['frozen','value'],['reset','value'],['shuffled','value'],['static','value'],['full','none']])await fixture(mode,control,async f=>{
  for(let i=0;i<4;i++)await f.pair(i);const s=f.d.snapshot();training.push({mode,control,weights:s.finiteEvidence.model.weights});assert.deepEqual(s.finiteEvidence.model.weights,[.5,0,.5,0]);
  const q=s.records[6].decision.context.finiteEvidence;assert.equal(q.phase,'train');assert.equal(q.plan.horizon,1);assert.equal(q.queryControl,'value');assert.equal(q.feedbackControl,'factual-feedback');
  assert.deepEqual(f.reopen().snapshot(),s);assert.ok(s.records.every(r=>r.decision.context.mode==='full'));assert.equal(auditFileFiniteControlState(s).training.length,4);
 });
});
await test('the new no-query control changes only evaluation acquisition and keeps the learned source state',()=>fixture('full','none',async f=>{
 for(let i=0;i<8;i++)await f.pair(i);const s=f.d.snapshot();assert.ok(s.records.slice(0,8).some(r=>r.information.attempts===1));
 for(const r of s.records.slice(8).filter(r=>r.task.evidencePlan)){assert.equal(r.information.decision.chosenModel,'none');assert.equal(r.decision.context.finiteEvidence.planInput.queryBudget,0);}
 assert.deepEqual(s.finiteEvidence.model.weights,[.5,0,.5,0]);assert.deepEqual(f.reopen().snapshot(),s);assert.equal(auditFileFiniteControlState(s).evaluation.length,4);
}));
await test('feedback draws are frozen in the executed goal receipt and resampling refers only to past matching-context targets',()=>fixture('shuffled','value',async f=>{
 for(let i=0;i<8;i++)await f.pair(i);const s=f.d.snapshot(),m=s.finiteEvidence.model;assert.equal(m.events.length,8);assert.equal(m.feedback.length,4);assert.equal(m.feedback[0].borrowedTargetDecisionId,null);
 for(let i=0;i<4;i++){const g=s.records[9+i*2],trace=m.feedback[i];assert.deepEqual(trace.draw,g.decision.context.finiteFeedback);assert.equal(trace.draw.sourceId,'separate-feedback-regression');assert.equal(m.events[4+i].goal.outcome,g.verdict.goalAchieved);assert.equal(trace.targetDecisionId,g.decision.id);
  if(i){assert.equal(trace.borrowedTargetDecisionId,s.records[9].decision.id);assert.equal(trace.label,s.records[9].verdict.goalAchieved);}
 }
 const disk=path.join(f.root,'state.json');assert.deepEqual(f.reopen().snapshot(),s);const score=auditFileFiniteControlState(s);assert.equal(score.evaluation.length,4);
 for(const mutate of [x=>x.finiteEvidence.model.feedback[1].label=false,x=>x.finiteEvidence.model.feedback[1].borrowedTargetDecisionId=x.records[11].decision.id,x=>x.records[9].decision.context.finiteFeedback.sourceId='foreign']){const bad=structuredClone(s);mutate(bad);assert.throws(()=>auditFileFiniteControlState(bad));}
 for(const mutate of [x=>x.records[9].decision.context.finiteFeedback.sourceId='foreign',x=>x.finiteEvidence.model.feedback[1].borrowedTargetDecisionId=x.records[11].decision.id,x=>x.records[9].decision.context.finiteFeedback=undefined]){
  const bad=structuredClone(s);mutate(bad);fs.writeFileSync(disk,JSON.stringify(bad));assert.throws(()=>f.reopen());
 }fs.writeFileSync(disk,JSON.stringify(s));assert.deepEqual(f.reopen().snapshot(),s);
}));
await test('verified feedback and synthetic attribution roll back together on goal bookkeeping failure',()=>fixture('shuffled','value',async f=>{
 for(let i=0;i<4;i++)await f.pair(i);const before=f.d.snapshot().finiteEvidence,original=f.d.goals.recordSubtaskOutcome.bind(f.d.goals);f.d.goals.recordSubtaskOutcome=()=>{throw Error('injected after resampling');};
 await assert.rejects(f.pair(4),/injected/);assert.deepEqual(f.d.snapshot().finiteEvidence,before);const r=f.d.snapshot().records.at(-1);assert.equal(r.verdict.goalAchieved,true);assert.equal(f.d.operations.get(r.operationId).attempts.length,1);
 f.d.goals.recordSubtaskOutcome=original;f.d.settle('g4');assert.equal(f.d.snapshot().finiteEvidence.model.feedback.length,1);assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());
}));
await test('noisy four-mechanism execution, original predictions and shuffled updates match the independent scorer',async()=>{
 const w=definition(),noise=Math.floor(2**48/10)/2**48;w.models.forEach((m,k)=>{for(const [i,context]of ['a','b'].entries())m.contexts[context]=[false,true].flatMap(q=>[false,true].map(y=>({query:[q,!q],goal:[y,!y],probability:.5*((q===y)===!((k>>i)&1)?1-noise:noise)})));});
 for(const mode of ['full','shuffled'])await fixture(mode,'value',async f=>{for(let i=0;i<8;i++)await f.pair(i,i===2||i===6);const s=f.d.snapshot(),a=auditFileFiniteControlState(s);assert.equal(a.pairs,8);assert.equal(a.evaluation.length,4);assert.deepEqual(f.reopen().snapshot(),s);},w);
});
const report={suite:'file-finite-control-domain',classification:'causal feedback control and split execution regressions, not randomized performance',training,results},i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
