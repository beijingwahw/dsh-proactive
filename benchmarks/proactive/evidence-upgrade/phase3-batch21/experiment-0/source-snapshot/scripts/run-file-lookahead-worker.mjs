// Controller owns the fixed hidden schedule. Production learner receives only
// pre-window receipts and later independently read bytes; no hidden label API.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {compileFileChangeSkill} from '../src/runtime/file-change-skill.ts';
import {FileChangeDomain} from '../src/runtime/file-change-domain.ts';import {TaskResourceMeter} from '../src/runtime/task-resource-meter.ts';
const root=path.resolve(process.argv[2]),caseId=process.argv[3],read=f=>JSON.parse(fs.readFileSync(f)),plan=read(path.join(root,'registered-plan.json')),p=plan.protocol,isSource=caseId==='common-source'&&!!p.commonTraining,c=isSource?{id:caseId,mode:'full',information:'always'}:p.cases.find(c=>c.id===caseId);assert.ok(c);const count=isSource?p.commonTraining.tasks:p.tasks,labels=isSource?plan.trainingLabels:plan.labels,seed=isSource?p.commonTraining.policySeed:p.policySeed;
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');for(const [file,h]of Object.entries(plan.sources))assert.equal(hash(fs.readFileSync(file)),h,'registered source changed');
const dir=path.join(root,c.id);fs.mkdirSync(dir);fs.mkdirSync(path.join(dir,'input'));for(const s of p.scopes)fs.writeFileSync(path.join(dir,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));
const journal=(name,row)=>{const fd=fs.openSync(path.join(dir,name),'a');try{fs.writeFileSync(fd,JSON.stringify(row)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
const skill=p.commonTraining&&!isSource?read(path.join(root,'common-source','skill.json')):undefined;
const entropy=c.informationTiming&&p.entropy?{method:'host-uniform-48.v1',sourceId:p.entropy.sourceId,draw:taskId=>{const i=Number(taskId.slice((c.id+'-').length));assert.equal(taskId,c.id+'-'+i);assert.ok(Number.isSafeInteger(i)&&i>=0&&i<count);return plan.informationDraws[i];}}:undefined;
const actionEntropy=p.actionSampling?{method:'host-uniform-48.v1',sourceId:p.actionEntropy.sourceId+(isSource?'/source':''),draw:(taskId,stage)=>{const i=Number(taskId.slice((c.id+'-').length));assert.equal(taskId,c.id+'-'+i);assert.ok(Number.isSafeInteger(i)&&i>=0&&i<count);assert.ok(['prior','action'].includes(stage));return (isSource?plan.trainingActionDraws:plan.actionDraws)[i][stage];}}:undefined;
const domain=new FileChangeDomain({root:dir,scopes:p.scopes,tenantId:p.id+'/'+c.id,seed,mode:c.mode,objective:'valid-config',forecast:'task-window',information:c.information,...(actionEntropy?{actionSampling:p.actionSampling,actionEntropy}:{}),...(p.conditionalMemory?{conditionalMemory:p.conditionalMemory}:{}),...(skill?{skill}:{}),...(entropy?{informationEntropy:entropy}:{}),...(c.informationTiming?{informationTiming:c.informationTiming}:{}),...(c.informationLearning?{informationLearning:c.informationLearning}:{}),...(c.feedbackAblation?{feedbackAblation:c.feedbackAblation}:{}),...(c.lookahead?{informationLookahead:'two-task-learning.v1'}:{}),...(p.informationBudget===undefined||isSource?{}:{informationBudget:p.informationBudget}),...(c.lookahead&&p.informationDiagnostics?{informationDiagnostics:p.informationDiagnostics}:{})});
if(skill)fs.writeFileSync(path.join(dir,'target-start.json'),JSON.stringify(domain.snapshot()),{flag:'wx'});
const base=Date.now()+p.planningLeadMs;fs.writeFileSync(path.join(dir,'run-binding.json'),JSON.stringify({caseId,planHash:hash(fs.readFileSync(path.join(root,'registered-plan.json'))),base}),{flag:'wx'});
const wait=at=>new Promise(resolve=>setTimeout(resolve,Math.max(0,at-Date.now())));
let completed=0;
for(let i=0;i<count;i++){
  const start=base+i*p.cadenceMs;await wait(start-p.planningLeadMs);const meter=new TaskResourceMeter(p.taskBudget),t={id:c.id+'-'+i,phase:isSource?'train':'eval',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000,...(c.lookahead?{remainingTasks:p.tasks-i}:{})};let record,error;
  try{
    const prior=await meter.phase('plan',()=>domain.plan(t));journal('before-information.jsonl',{i,task:t,decision:prior.decision,information:prior.information,budget:p.taskBudget});
    await meter.phase('wait',()=>wait(t.windowEnd));for(const [j,s]of p.scopes.entries())fs.writeFileSync(path.join(dir,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:i+1,value:labels[i][j]?42+j:-1,unit:'ms'}));
    if(!meter.withinBudget())throw new Error('task budget exhausted before query');const action=await meter.phase('prepare',()=>domain.prepareAction(t.id));journal('before-action.jsonl',{i,decision:action.decision,information:action.information});
    if(!meter.withinBudget())throw new Error('task budget exhausted before action');await meter.phase('action',()=>domain.execute(t.id,i%2?'prospective':'ordinary'));record=await meter.phase('verify',()=>domain.settle(t.id));
  }catch(e){error=e.message;record=domain.records().find(r=>r.task.id===t.id);}
  const resources=meter.finish();journal('results.jsonl',{i,record,resources,...(error?{error}:{})});
  if(error||!record?.applied){process.exitCode=1;break;}completed++;
}
fs.writeFileSync(path.join(dir,'completion.json'),JSON.stringify({completed,planned:count,allTasksResolved:completed===count}),{flag:'wx'});if(isSource&&completed===count){const skill=compileFileChangeSkill(domain.snapshot(),{id:p.commonTraining.skillId,createdAt:Date.now(),validUntil:Date.now()+p.commonTraining.validityMs});fs.writeFileSync(path.join(dir,'skill.json'),JSON.stringify(skill),{flag:'wx'});}
console.log(JSON.stringify({caseId,completed}));
