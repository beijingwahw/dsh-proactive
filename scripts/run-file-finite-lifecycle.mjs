// Host experiment. Frozen task law is synthetic; external instrumentation is
// explicitly excluded. Each arm's training, delivery, recovery and audit run in one OS job.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {spawn,spawnSync} from 'node:child_process';
import * as api from '../dist/index.mjs';
import {makeFileFiniteNativePlan} from './lib/file-finite-native-tasks.mjs';
import {read,hash,digest,auditLifecycleArm} from './lib/file-finite-lifecycle-audit.mjs';
const [mode,studyArg,id]=process.argv.slice(2),study=path.resolve(studyArg??''),cwd=process.cwd();
const save=(f,v)=>{const fd=fs.openSync(f,'wx');try{fs.writeFileSync(fd,JSON.stringify(v,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
const atomic=(f,v)=>{const t=f+'.tmp';save(t,v);fs.renameSync(t,f);};
const walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name).replaceAll('\\','/')]);
const budgetFor=(p,id)=>new api.FileCollectionBudget({root:path.join(study,'budgets',id),tenantId:'file-lifecycle-v1-'+id,limits:p.limits});
const measure=(request,report)=>spawnSync('pwsh',['-NoProfile','-File',path.resolve('scripts/measure-process-tree.ps1'),'-Request',request,'-Report',report],{encoding:'utf8',windowsHide:true,timeout:210000,maxBuffer:2**20});
if(mode==='--prepare'){
 assert.equal(process.platform,'win32');assert.ok(!fs.existsSync(study));fs.mkdirSync(study,{recursive:true});
 const protocol=read('benchmarks/proactive/evidence-upgrade/phase3-batch33/protocol-v1.json');
 const sources={};for(const f of new Set([...walk('src'),...walk('dist'),...walk('scripts'),'package.json','package-lock.json']))sources[f]=hash(fs.readFileSync(f));
 const plan={protocol,...makeFileFiniteNativePlan(protocol),sources,registeredAt:Date.now(),runtime:process.version,classification:protocol.classification,lifecycle:{version:'file-finite-lifecycle.v1',consumerFault:'first-business-ack-loss'}};
 const limits={cpuMs:90000,wallMs:180000,credits:162,queries:20,actions:20,modelTokens:0};
 const requests=Object.fromEntries(protocol.cases.map(c=>[c.id,{version:'process-tree-request.v1',executable:process.execPath,args:[path.resolve('scripts/run-file-finite-lifecycle.mjs'),'--arm',study,c.id],cwd,budget:{cpuMs:limits.cpuMs,wallMs:limits.wallMs},pollMs:10}]));
 const p={version:'file-finite-lifecycle-study.v1',plan,limits,requests,parallelArms:2,scope:'whole algorithm lifecycle; measurement apparatus and post-exit accounting excluded',cacheBaselineIncluded:false};save(path.join(study,'study.json'),p);
 fs.mkdirSync(path.join(study,'arms'));for(const c of protocol.cases)budgetFor(p,c.id).reserve({id:'lifecycle',operationId:'whole-learning-process',occurrence:c.id,outputRoot:path.join(study,'arms',c.id),request:requests[c.id],toolBudget:{tariff:54,queries:20,actions:20}});
 console.log(JSON.stringify({prepared:true,caseOrder:plan.caseOrder,limits}));
}else if(mode==='--launch'){
 const p=read(path.join(study,'study.json'));assert.equal(p.version,'file-finite-lifecycle-study.v1');
 for(const [f,h]of Object.entries(p.plan.sources))assert.equal(hash(fs.readFileSync(f)),h,'frozen source changed');
 const run=async id=>{
  const budget=budgetFor(p,id),launch=budget.claimLaunch('lifecycle');
  const processResult=await new Promise(resolve=>{const child=spawn('pwsh',['-NoProfile','-File',path.resolve('scripts/measure-process-tree.ps1'),'-Request',launch.requestPath,'-Report',launch.reportPath],{windowsHide:true,stdio:['ignore','ignore','pipe']});let err='';child.stderr.on('data',x=>err=(err+x).slice(-4000));child.once('error',e=>resolve({exit:null,error:e.message}));child.once('close',exit=>resolve({exit,stderr:err}));});
  let status;try{const a=budget.observe('lifecycle');if(!a.process?.success)throw Error('failed or unknown lifetime; no retry');const proof=auditLifecycleArm(path.join(study,'arms',id),id);budget.settleVerified('lifecycle',{...proof.business,evidenceDigest:digest(proof)});assert.ok(budget.withinBudget());status={id,closed:true,liability:budget.liability()};}catch(e){status={id,closed:false,error:e.message,liability:budget.liability()};}
  save(path.join(study,id+'.launch.json'),{...status,processResult});console.log(JSON.stringify(status));return status;
 };
 let failed=false;for(let i=0;i<p.plan.caseOrder.length;i+=2){const outcomes=await Promise.all(p.plan.caseOrder.slice(i,i+2).map(run));failed||=outcomes.some(x=>!x.closed);}
 if(failed)process.exitCode=1;
}else if(mode==='--arm'){
 const p=read(path.join(study,'study.json')),root=path.join(study,'arms',id);assert.ok(p.plan.protocol.cases.some(c=>c.id===id));assert.ok(!fs.existsSync(root));
 const a=budgetFor(p,id).checkBinding('lifecycle','file-lifecycle-v1-'+id,root,p.requests[id]);assert.equal(a.state,'launch-claimed');
 for(const [f,h]of Object.entries(p.plan.sources))assert.equal(hash(fs.readFileSync(f)),h,'frozen source changed');
 fs.mkdirSync(root);save(path.join(root,'registered-plan.json'),p.plan);
 for(const f of Object.keys(p.plan.sources)){const target=path.join(root,'source-snapshot',f);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(f,target);}
 fs.mkdirSync(path.join(root,'process-lifetimes'));const stem=path.join(root,'process-lifetimes',id),request={version:'process-tree-request.v1',executable:process.execPath,args:['--import','tsx','scripts/run-file-finite-native-worker.mjs',root,id],cwd,budget:p.plan.protocol.processBudget,pollMs:10};save(stem+'.request.json',request);
 const run=measure(stem+'.request.json',stem+'.report.json');assert.equal(run.status,0,run.stderr||run.stdout);
 const dir=path.join(root,id),stateFile=path.join(dir,'state.json');
 const restore=()=>{const s=read(stateFile),throwDraw=()=>{throw Error('recovery attempted to sample or execute');};return new api.FileChangeDomain({...s.config,root:dir,actionEntropy:{...s.config.actionEntropy,draw:throwDraw},...(s.config.finiteFeedbackEntropy?{finiteFeedbackEntropy:{...s.config.finiteFeedbackEntropy,draw:throwDraw}}:{})});};
 let d=restore();assert.deepEqual(d.snapshot(),read(stateFile));
 const file=path.join(dir,'consumer.json');save(file,{version:'file-finite-lifecycle-consumer.v1',events:[],goals:[],lostAcknowledgements:0,duplicateDeliveries:0,lostSequence:null});
 function accept(event){
  const c=read(file),old=c.events.find(e=>e.sequence===event.sequence);if(old){assert.deepEqual(old,event);c.duplicateDeliveries++;atomic(file,c);return;}
  assert.equal(event.sequence,c.events.length+1);c.events.push(event);let lose=false;
  if(event.taskType==='verified-file-change'&&event.evidenceKind==='tool-completed'){
   const r=d.records().find(r=>r.decision.id===event.decision.id);assert.ok(r.verdict&&r.observation&&r.execution);
   c.goals.push({decisionId:event.decision.id,policyVersion:event.decision.policyVersion,goalAchieved:r.verdict.goalAchieved,originalForecast:event.decision.predictions[event.chosenModel],artifactSha256:hash(r.observation.artifact)});
   if(c.lostAcknowledgements===0){c.lostAcknowledgements=1;c.lostSequence=event.sequence;lose=true;}
  }
  atomic(file,c);if(lose)throw Error('injected consumer acknowledgement loss');
 }
 for(;;){const next=d.pendingOutcomeDeliveries(1)[0];if(!next)break;try{accept(next);}catch(e){assert.equal(e.message,'injected consumer acknowledgement loss');d=restore();continue;}d.acknowledgeOutcomeDelivery(next);}
 const original=d.snapshot(),rawStateBefore=hash(fs.readFileSync(stateFile));d=restore();assert.deepEqual(d.snapshot(),original);const rawStateAfter=hash(fs.readFileSync(stateFile));assert.equal(rawStateAfter,rawStateBefore);
 save(path.join(dir,'lifecycle-recovery.json'),{version:'file-finite-lifecycle-recovery.v1',snapshotEqual:true,rawStateBefore,rawStateAfter});
 const output=path.join(root,'business-audit.json'),audit=spawnSync(process.execPath,[path.resolve('scripts/score-file-finite-lifecycle.mjs'),'--arm',root,output,id],{encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:2**20});assert.equal(audit.status,0,audit.stderr||audit.stdout);
 save(path.join(root,'lifecycle-completion.json'),{pid:process.pid,at:Date.now(),businessAuditSha256:hash(fs.readFileSync(output))});console.log(JSON.stringify({id,completed:true}));
}else throw Error('expected --prepare, --launch or --arm');
