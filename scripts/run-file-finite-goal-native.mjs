import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {FileFiniteGoalEvidenceProvider,FileFiniteReleaseController,PolicyEvolver} from '../src/index.ts';
const root=path.resolve(process.argv[2]);assert.ok(process.argv[2]&&!fs.existsSync(root)&&process.platform==='win32'&&process.versions.node.startsWith('22.'),'new Windows Node 22 native study');
fs.mkdirSync(path.join(root,'costs'),{recursive:true});const read=p=>JSON.parse(fs.readFileSync(p)),hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const walk=p=>fs.readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(p,e.name)):[path.join(p,e.name)]);
const code=Object.fromEntries([...walk('src'),'scripts/run-file-finite-goal-worker.mjs','scripts/run-file-finite-goal-native.mjs','scripts/measure-process-tree.ps1','scripts/lib/ProcessTreeMeter.cs'].map(f=>[path.resolve(f),hash(fs.readFileSync(f))]));
const template=read('benchmarks/proactive/evidence-upgrade/phase3-batch42/fixtures-source/deployment-rollback/programs.json')[1].template;
fs.writeFileSync(path.join(root,'setup.json'),JSON.stringify({classification:'fixed synthetic task lifecycle with actual OS worker costs; not population or continual-learning superiority',template,code}),{flag:'wx'});
const request=id=>({version:'process-tree-request.v1',executable:process.execPath,args:['--import','tsx',path.resolve('scripts/run-file-finite-goal-worker.mjs'),root,id],cwd:process.cwd(),budget:{cpuMs:30000,wallMs:60000},pollMs:10});
function stage(id){const dir=path.join(root,'costs',id);fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'request.json'),JSON.stringify(request(id)),{flag:'wx'});
 const p=spawnSync('pwsh',['-NoProfile','-File',path.resolve('scripts/measure-process-tree.ps1'),'-Request',path.join(dir,'request.json'),'-Report',path.join(dir,'report.json')],{encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:1024*1024});
 console.log(JSON.stringify({stage:id,status:p.status}));assert.equal(p.status,0,p.stderr||p.stdout);
}
stage('source');stage('baseline-fit');stage('candidate-fit');
const programs={baseline:read(path.join(root,'baseline-program.json')),candidate:read(path.join(root,'candidate-program.json'))},registeredAt=Date.now();
const inventory=(revision,good)=>Object.fromEntries([0,1].map(i=>['s'+i,Buffer.from(JSON.stringify({schema:'config.v1',revision,value:good===null||i===good?42:-1,unit:'ms'})).toString('base64')]));
const runs=['baseline','candidate'].map((role,j)=>({id:role+'-trial',role,initial:inventory(0,null),expected:[0,1].map(i=>({query:inventory(i*2+1,i),goal:inventory(i*2+2,1-i)})),pairs:Array.from({length:2},(_,i)=>{const at=registeredAt+5000+j*22000+i*6000,target={id:role+'-g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};return {query:{id:role+'-q'+i,phase:'eval',purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:'c',target}},goal:{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:role+'-q'+i}}};})}));
const id='finite-native-lifecycle-v1',costStages=[{id:'source',kind:'source',role:'shared',subject:programs.baseline.source.sha256},...['baseline','candidate'].map(role=>({id:role+'-fit',kind:'fit',role,subject:programs[role].digest})),...runs.map(r=>({id:r.id,kind:'run',role:r.role,subject:r.id})),{id:'audit',kind:'audit',role:'shared',subject:id}].map(s=>({...s,request:request(s.id)}));
costStages.push({id:'coordinator',kind:'coordinator',role:'shared',subject:id,request:read(root+'.request.json')});
const plan={version:'file-finite-goal-suite.v1',id,phase:'admission',registeredAt,validUntil:registeredAt+3600000,classification:'fixed synthetic task lifecycle; genuine OS process measurement; no population learning claim',programs,runs,costStages,sharedCostAllocation:'equal-split',minimumNetGain:0,budgetPerRole:{cpuMs:90000,wallMs:180000,credits:150,queries:8,actions:8,modelTokens:0}};
const provider=new FileFiniteGoalEvidenceProvider({admission:root,promotion:root+'-promotion'});provider.registerPlan(plan);
for(const r of runs)stage(r.id);stage('audit');
if(process.argv.includes('--collect')){
 const dir=path.join(root,'costs','coordinator');fs.mkdirSync(dir);fs.copyFileSync(root+'.request.json',path.join(dir,'request.json'));
 fs.writeFileSync(path.join(dir,'completion.json'),JSON.stringify({version:'file-finite-cost-completion.v1',stageId:'coordinator',pid:process.pid,at:Date.now(),subject:id,outputs:{stages:Object.fromEntries(costStages.filter(s=>s.kind!=='coordinator').map(s=>[s.id,hash(fs.readFileSync(path.join(root,'costs',s.id,'report.json')))]))}}),{flag:'wx'});
 console.log(JSON.stringify({collected:true,awaitingOuterJob:true}));process.exit(0);
}
const verdict=provider.evaluate(programs.candidate.policy,programs.baseline.policy,'admission');fs.writeFileSync(path.join(root,'verdict.json'),JSON.stringify(verdict,null,2),{flag:'wx'});
assert.notEqual(verdict.status,'unidentifiable',verdict.reason);
const controller=new FileFiniteReleaseController({root:path.join(root,'release'),programs:Object.values(programs),initialPolicyId:'baseline',limits:{runs:8,queries:16,tariff:52.8,forecastAlpha:.04}});
const evolver=new PolicyEvolver({goalEvidence:provider,...controller.deploymentPorts()},programs.baseline.policy);
if(verdict.status==='accepted'){await evolver.deployPolicy(programs.candidate.policy);assert.equal(controller.deploymentState().id,'candidate');}
else{await assert.rejects(evolver.deployPolicy(programs.candidate.policy));assert.equal(controller.deploymentState().id,'baseline');}
fs.writeFileSync(path.join(root,'actuator.json'),JSON.stringify({verdict,actual:controller.deploymentState(),canary:evolver.getStatus().canary,scope:'isolated local study; fixed suite only',activeGoalComplete:false},null,2),{flag:'wx'});console.log(JSON.stringify({verdict:verdict.status,comparison:verdict.comparison,actual:controller.deploymentState()}));
