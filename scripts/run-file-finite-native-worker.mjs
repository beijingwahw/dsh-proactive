// Host-only driver. Hidden labels and the generating mechanism are never passed
// to the policy; only the explicit candidate family and future task schema are.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';
import {FileChangeDomain} from '../src/runtime/file-change-domain.ts';import {TaskResourceMeter} from '../src/runtime/task-resource-meter.ts';
import {finiteNativeSchedule} from './lib/file-finite-native-tasks.mjs';
const root=path.resolve(process.argv[2]),id=process.argv[3],read=f=>JSON.parse(fs.readFileSync(f)),hash=x=>crypto.createHash('sha256').update(x).digest('hex'),plan=read(path.join(root,'registered-plan.json')),p=plan.protocol,c=p.cases.find(c=>c.id===id);assert.ok(c);
for(const [file,h]of Object.entries(plan.sources))assert.equal(hash(fs.readFileSync(file)),h,'registered source changed');
const dir=path.join(root,id);fs.mkdirSync(dir);fs.mkdirSync(path.join(dir,'input'));const write=(revision,good)=>{for(let i=0;i<2;i++)fs.writeFileSync(path.join(dir,'input','s'+i+'.txt'),JSON.stringify({schema:'config.v1',revision,value:(i===0)===good?42:-1,unit:'ms'}));};write(0,false);
const base=Date.now()+2500,pairs=finiteNativeSchedule(plan.tasks,id,base),draws=new Map(pairs.flatMap((pair,i)=>[[pair.query.id,plan.tasks[i].actionDraws[0]],[pair.goal.id,plan.tasks[i].actionDraws[1]]])),feedback=new Map(pairs.map((pair,i)=>[pair.goal.id,plan.tasks[i].feedbackDraw]));
const options={root:dir,tenantId:p.id,scopes:['s0','s1'],seed:17,mode:c.mode,information:'value',trainingInformation:'value',objective:'valid-config',forecast:'task-window',informationBudget:p.queryBudget,
 observationLearning:'verified-query-closure.v1',evidencePersistence:{version:'acquired-transition.v1',maxLagMs:3000,minimumPairs:1},actionSampling:'epsilon-uniform-48.v1',actionEntropy:{method:'host-uniform-48.v1',sourceId:p.actionEntropySource,draw:(taskId,stage)=>{assert.ok(draws.has(taskId));return draws.get(taskId)[stage];}},
 ...(c.mode==='shuffled'?{feedbackAblation:'observed-scope-permutation.v1',finiteFeedbackEntropy:{method:'host-uniform-48.v1',sourceId:p.feedbackEntropySource,draw:taskId=>{assert.ok(feedback.has(taskId));return feedback.get(taskId);}}}:{}),
 finiteEvidence:{version:'file-finite-policy.v2',world:plan.world,pairs,horizon:2,tariffBudget:p.tariffBudget,maxNodes:p.maxPlanningNodes,queryControl:c.queryControl}};
const d=new FileChangeDomain(options),journal=(file,value)=>{const fd=fs.openSync(path.join(dir,file),'a');try{fs.writeFileSync(fd,JSON.stringify({loggedAt:Date.now(),...value})+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}},wait=at=>new Promise(r=>setTimeout(r,Math.max(0,at-Date.now())));
if(plan.lifecycle!==undefined){assert.deepEqual(plan.lifecycle,{version:'file-finite-lifecycle.v1',consumerFault:'first-business-ack-loss'});d.enableOutcomeDelivery();}
fs.writeFileSync(path.join(dir,'run-binding.json'),JSON.stringify({base,planHash:hash(fs.readFileSync(path.join(root,'registered-plan.json'))),policy:d.currentInformationPolicy()}));let completed=0;
outer:for(const [i,pair]of pairs.entries())for(const [stage,t]of [pair.query,pair.goal].entries()){
 await wait(t.windowStart-1200);const meter=new TaskResourceMeter(p.taskBudget);let record,error;
 try{const r=await meter.phase('plan',()=>d.plan(t));journal('before.jsonl',{index:i,stage,record:r});await meter.phase('wait',()=>wait(t.windowEnd));write(i*2+stage+1,stage?plan.tasks[i].y:plan.tasks[i].q);
  if(!meter.withinBudget())throw Error('task budget before dispatch');
  if(stage===0){await meter.phase('query',()=>d.acquireInformation(t.id));record=await meter.phase('verify',()=>d.closeUnexecuted(t.id,'registered finite evidence observation'));}
  else{const r=await meter.phase('prepare',()=>d.prepareAction(t.id));journal('actions.jsonl',{index:i,record:r});await meter.phase('action',()=>d.execute(t.id,i%2?'prospective':'ordinary'));record=await meter.phase('verify',()=>d.settle(t.id));}
 }catch(e){error=e instanceof Error?e.message:String(e);record=d.records().at(-1);}
 const resources=meter.finish();journal('results.jsonl',{index:i,stage,record,resources,...(error?{error}:{})});
 if(error||!resources.withinBudget||!(stage?record?.applied:record?.observationApplied)){process.exitCode=1;break outer;}completed++;
}
fs.writeFileSync(path.join(dir,'completion.json'),JSON.stringify({completed,planned:pairs.length*2}));console.log(JSON.stringify({caseId:id,completed}));
