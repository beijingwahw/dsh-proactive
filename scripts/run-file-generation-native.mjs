// A fixed synthetic generation experiment with genuine files, clocks and job
// costs. No policy promotion, empirical confidence claim or external model call.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import * as api from '../dist/index.mjs';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
import {referenceGeneration,relativeClose} from './lib/finite-generation-reference.mjs';
import {scoreProcessTree} from '../src/runtime/finite-evidence-audit/process-tree-cost.mjs';
const [mode,rootArg,stage,attemptArg]=process.argv.slice(2),root=path.resolve(rootArg??''),read=p=>JSON.parse(fs.readFileSync(p));
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v;
const digest=v=>hash(JSON.stringify(canonical(v)));
const inventory=(revision,good)=>Object.fromEntries([0,1].map(i=>['s'+i,Buffer.from(JSON.stringify({schema:'config.v1',revision,value:good===null||good===i?42:-1,unit:'ms'})).toString('base64')]));
const schedule=(prefix,n)=>{const start=Date.now()+1800;return Array.from({length:n},(_,i)=>{const at=start+6000*i,target={id:prefix+'-g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};return {query:{id:prefix+'-q'+i,phase:'eval',purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:'c',target}},goal:{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:prefix+'-q'+i}}};});};
const save=(p,x)=>fs.writeFileSync(p,JSON.stringify(x,null,2)+'\n',{flag:'wx'});
const stages=['source','bootstrap','parent','successor-fit','frozen-eval','successor-eval','audit'];
const releaseRoot=path.join(root,'release'),runRoot=id=>path.join(releaseRoot,'run-'+digest(id));
const limits={runs:3,queries:8,tariff:26.4,forecastAlpha:.015};
const programs=()=>[read(path.join(root,'baseline-program.json')),read(path.join(root,'parent-program.json'))];
const controller=()=>new api.FileFiniteReleaseController({root:releaseRoot,programs:programs(),initialPolicyId:'baseline',limits});
async function execute(d,pairs,copy){const before=[],actions=[];const wait=at=>new Promise(resolve=>setTimeout(resolve,Math.max(0,at-Date.now())));
 for(const [i,pair]of pairs.entries())for(const [s,t]of [pair.query,pair.goal].entries()){
  await wait(t.windowStart-500);before.push(structuredClone(await d.plan(t)));await wait(t.windowEnd);
  const good=s&&!copy?1-i%2:i%2;for(const [scope,bytes]of Object.entries(inventory(2*i+s+1,good)))fs.writeFileSync(path.join(d.root,'input',scope+'.txt'),Buffer.from(bytes,'base64'));
  if(!s){await d.acquireInformation(t.id);d.closeUnexecuted(t.id,'registered observation-only task');}
  else{actions.push(structuredClone(await d.prepareAction(t.id)));await d.execute(t.id,i%2?'ordinary':'prospective');d.settle(t.id);}
 }
 save(path.join(d.root,'before.json'),before);save(path.join(d.root,'actions.json'),actions);
}
function audit(){
 const setup=read(root+'.protocol.json'),states={source:path.join(root,'source'),parent:runRoot('parent'),'frozen-eval':runRoot('frozen-eval'),'successor-eval':runRoot('successor-eval')},scored={};
 for(const [name,dir]of Object.entries(states)){
  const s=read(path.join(dir,'state.json'));assert.equal(s.records.length,setup.counts[name]*2);
  for(let i=0;i<s.records.length;i++){const r=s.records[i],pair=Math.floor(i/2),good=name==='source'&&i%2?1-pair%2:pair%2;assert.deepEqual(r.observation.files,inventory(i+1,good));}
  scored[name]=auditFileFiniteControlState(s);
  if(name!=='frozen-eval'){const independent=referenceGeneration(s);independent.weights.forEach((w,i)=>relativeClose(w,s.finiteEvidence.model.weights[i]));assert.deepEqual(independent.events,s.finiteEvidence.model.events);}
 }
 const ps=programs(),p=read(path.join(root,'successor-program.json')),parent=read(path.join(runRoot('parent'),'state.json'));
 assert.equal(p.sourceRun.program.digest,ps[1].digest);assert.equal(p.source.root,runRoot('parent'));assert.deepEqual(p.fit.newPriors,ps[1].fit.weights);
 const independent=referenceGeneration(parent,p.fit.newPriors);p.fit.weights.forEach((w,i)=>relativeClose(w,independent.weights[i]));
 assert.equal(read(path.join(runRoot('frozen-eval'),'state.json')).config.finiteBinding.programDigest,ps[0].digest);
 assert.equal(read(path.join(runRoot('successor-eval'),'state.json')).config.finiteBinding.programDigest,p.digest);
 const release=read(path.join(releaseRoot,'release.json'));assert.equal(release.activeId,'baseline');assert.equal(release.revisions.length,0);assert.equal(release.additions.length,1);
 return {scored,programWeights:{parent:ps[1].fit.weights,successor:p.fit.weights},activeId:release.activeId};
}
function checkSources(archived=false){for(const [file,h]of Object.entries(read(root+'.protocol.json').code))assert.equal(hash(fs.readFileSync(archived?path.join(root,'source-snapshot',path.relative(process.cwd(),file)):file)),h,'registered code changed');}
function checkLiveCollection(){const setup=read(root+'.protocol.json'),c=setup.collection;assert.equal(setup.version,'file-generation-native.v2');assert.ok(c);
 const b=api.FileCollectionBudget.open(c.budgetRoot),a=b.checkBinding(c.attemptId,setup.template.tenantId,root,c.request);assert.equal(a.state,'launch-claimed','only the original live collection may dispatch stages');return a;}
if(mode==='--preflight'){
 const {FileFinitePolicy}=await import('../src/runtime/file-finite-policy.ts');
 const t=read('benchmarks/proactive/evidence-upgrade/phase3-batch42/fixtures-source/deployment-rollback/programs.json')[1].template,results=[];
 for(const [control,n]of [['full',2],['full',4],['frozen',2]]){const config={...t.finiteEvidence,horizon:2,pairs:schedule('preflight',n),tariffBudget:3.3*n};new FileFinitePolicy(config,control);results.push({control,pairs:n,passed:true});}
 const bad=schedule('counterexample',2);for(const pair of bad){pair.query.deadlineAt+=500;pair.goal.deadlineAt+=500;pair.query.evidencePlan.target.deadlineAt=pair.goal.deadlineAt;}
 assert.throws(()=>new FileFinitePolicy({...t.finiteEvidence,horizon:2,pairs:bad},'full'),/scheduled identity or window/);
 const report={results,originalInvalidWindowRejected:true,businessOperations:0};if(rootArg)save(root,report);console.log(JSON.stringify(report));
}else if(mode==='--launch'||mode==='--continue'){
 assert.ok(rootArg&&!fs.existsSync(root)&&!fs.existsSync(root+'.protocol.json')&&process.platform==='win32'&&process.versions.node.startsWith('22.'));
 const walk=p=>fs.readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(p,e.name)):[path.join(p,e.name)]);
 const files=[...walk('src'),'dist/index.mjs','scripts/run-file-generation-native.mjs','scripts/lib/finite-generation-reference.mjs','scripts/lib/file-finite-control-audit.mjs','scripts/measure-process-tree.ps1','scripts/lib/ProcessTreeMeter.cs','benchmarks/proactive/evidence-upgrade/phase3-batch42/fixtures-source/deployment-rollback/programs.json'];
 const template=read('benchmarks/proactive/evidence-upgrade/phase3-batch42/fixtures-source/deployment-rollback/programs.json')[1].template;
 template.finiteEvidence.horizon=2;
 if(mode==='--continue')assert.ok(stage&&attemptArg,'existing budget and distinct attempt required');
 const budgetRoot=mode==='--continue'?path.resolve(stage):root+'-budget',attemptId=attemptArg??'generation-study';
 const budget=mode==='--continue'?api.FileCollectionBudget.open(budgetRoot):new api.FileCollectionBudget({root:budgetRoot,tenantId:template.tenantId,limits:{cpuMs:180000,wallMs:240000,credits:240,queries:10,actions:10,modelTokens:0}});
 const prior=budget.snapshot(),priorLiability=budget.liability();assert.equal(prior.tenantId,template.tenantId);assert.ok(prior.attempts.every(a=>a.state==='closed'));
 assert.ok(!prior.attempts.some(a=>a.id===attemptId||a.operationId===attemptId),'a new study identity is required');
 const request={version:'process-tree-request.v1',executable:process.execPath,args:[path.resolve('scripts/run-file-generation-native.mjs'),'--collect',root],cwd:process.cwd(),budget:{cpuMs:Math.min(180000,prior.limits.cpuMs-priorLiability.cpuMs),wallMs:Math.min(240000,prior.limits.wallMs-priorLiability.wallMs)},pollMs:10};
 assert.ok(request.budget.cpuMs>0&&request.budget.wallMs>0);
 fs.mkdirSync(path.dirname(root),{recursive:true});save(root+'.protocol.json',{version:'file-generation-native.v2',classification:'fixed synthetic law shift; exploratory mechanism, not general learning superiority',counts:{source:2,parent:4,'frozen-eval':2,'successor-eval':2},template,code:Object.fromEntries(files.map(f=>[path.resolve(f),hash(fs.readFileSync(f))])),
  collection:{budgetRoot,attemptId,request,priorLiability,priorAttempts:prior.attempts.map(a=>({id:a.id,digest:digest(a)}))},
  allocation:'prior-failure-source-bootstrap-parent-audit-and-envelope-overhead-split-equally; successor-fit-charged-to-successor',fullSystemCostsMeasured:false});
 budget.reserve({id:attemptId,operationId:attemptId,occurrence:'once',outputRoot:root,request,toolBudget:{tariff:33,queries:10,actions:10}});const launch=budget.claimLaunch(attemptId);
 const result=spawnSync('pwsh',['-NoProfile','-File',path.resolve('scripts/measure-process-tree.ps1'),'-Request',launch.requestPath,'-Report',launch.reportPath],{encoding:'utf8',windowsHide:true,timeout:270000,maxBuffer:2**20});
 const observed=budget.observe(attemptId);save(root+'.launch-result.json',{processStatus:result.status,error:result.error?.message,stderr:result.stderr?.slice(-3000),attempt:observed});
 assert.equal(observed.process?.success,true,'collector failed or remains unknown; do not retry');
 const report=score();save(path.join(root,'score.json'),report);
 budget.settleVerified(attemptId,{tariff:report.business.tariff,queries:report.business.queries,actions:report.business.actions,evidenceDigest:digest(report)});
 assert.equal(budget.withinBudget(),true);save(path.join(root,'budget-result.json'),{state:budget.snapshot(),liability:budget.liability(),activeGoalComplete:false});console.log(JSON.stringify({completed:true,comparison:report.comparison,liability:budget.liability()}));
}else if(mode==='--collect'){
 assert.ok(!fs.existsSync(root));checkLiveCollection();checkSources();fs.mkdirSync(path.join(root,'costs'),{recursive:true});
 for(const file of Object.keys(read(root+'.protocol.json').code)){const target=path.join(root,'source-snapshot',path.relative(process.cwd(),file));fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(file,target);}
 for(const id of stages){const dir=path.join(root,'costs',id);fs.mkdirSync(dir);const request={version:'process-tree-request.v1',executable:process.execPath,args:[path.resolve('scripts/run-file-generation-native.mjs'),'--stage',root,id],cwd:process.cwd(),budget:{cpuMs:30000,wallMs:60000},pollMs:10};save(path.join(dir,'request.json'),request);
  const r=spawnSync('pwsh',['-NoProfile','-File',path.resolve('scripts/measure-process-tree.ps1'),'-Request',path.join(dir,'request.json'),'-Report',path.join(dir,'report.json')],{encoding:'utf8',windowsHide:true,timeout:75000,maxBuffer:2**20});console.log(JSON.stringify({stage:id,status:r.status}));assert.equal(r.status,0,r.stderr||r.stdout);
 }
 checkSources();save(path.join(root,'completion.json'),{pid:process.pid,at:Date.now(),stages:Object.fromEntries(stages.map(id=>[id,hash(fs.readFileSync(path.join(root,'costs',id,'report.json')))]))});
}else if(mode==='--stage'){
 checkLiveCollection();checkSources();assert.ok(stages.includes(stage));const setup=read(root+'.protocol.json');
 if(stage==='source'){
  const dir=path.join(root,'source');fs.mkdirSync(path.join(dir,'input'),{recursive:true});for(const [s,b]of Object.entries(inventory(0,null)))fs.writeFileSync(path.join(dir,'input',s+'.txt'),Buffer.from(b,'base64'));
  const t=structuredClone(setup.template),pairs=schedule('source',2);t.finiteEvidence.world.models.forEach((m,i)=>m.prior=i?.75:.25);
  const d=new api.FileChangeDomain({...t,root:dir,mode:'full',informationBudget:2,actionEntropy:{method:'host-uniform-48.v1',sourceId:'finite-release-host-48.v1',draw:()=>crypto.randomBytes(6).readUIntBE(0,6)},finiteEvidence:{...t.finiteEvidence,pairs,tariffBudget:6.6}});await execute(d,pairs,false);
 }else if(stage==='bootstrap'){
  const old=read('benchmarks/proactive/evidence-upgrade/phase3-batch42/fixtures-source/deployment-rollback/programs.json');
  for(const [i,role]of ['baseline','parent'].entries()){const n=role==='parent'?4:2,p=api.compileFileFiniteProgram({sourceRoot:path.join(root,'source'),policy:{...old[i].policy,id:role},mode:i?'full':'frozen',createdAt:Date.now(),validUntil:Date.now()+3600000,newPriors:[.5,.5],perRun:{pairs:n,queries:n,tariff:3.3*n,forecastAlpha:.005}});save(path.join(root,role+'-program.json'),p);}
  fs.mkdirSync(releaseRoot);controller();
 }else if(stage==='successor-fit'){
  const parent=programs()[1],p=api.compileFileFiniteProgram({sourceRoot:runRoot('parent'),sourceRun:{releaseRoot,program:parent},policy:{...parent.policy,id:'successor'},mode:'full',createdAt:Date.now(),validUntil:Date.now()+3600000,newPriors:parent.fit.weights,perRun:{pairs:2,queries:2,tariff:6.6,forecastAlpha:.005}});save(path.join(root,'successor-program.json'),p);controller().appendProgram(p);
 }else if(stage==='audit'){save(path.join(root,'business-audit.json'),audit());}
 else{const p=stage==='parent'?programs()[1]:stage==='frozen-eval'?programs()[0]:read(path.join(root,'successor-program.json')),pairs=schedule(stage,setup.counts[stage]),spec={id:stage,pairs,initial:inventory(0,null),trial:{policyId:p.policy.id,suiteId:'generation-study'}};save(path.join(root,stage+'-request.json'),spec);const c=controller();c.reserveRun(spec);await c.withRun(stage,d=>execute(d,pairs,true));}
 checkSources();save(path.join(root,'costs',stage,'completion.json'),{pid:process.pid,at:Date.now(),stage});
}else if(mode==='--score'){console.log(JSON.stringify(score()));}else throw Error('use --launch, --collect, --stage or --score');

function score(){
 checkSources(true);const setup=read(root+'.protocol.json'),owner=read(root+'.collection.json'),collection=setup.collection;
 assert.equal(setup.version,'file-generation-native.v2');assert.ok(collection);assert.equal(owner.budgetRoot,collection.budgetRoot);assert.equal(owner.attemptId,collection.attemptId);
 const b=api.FileCollectionBudget.open(owner.budgetRoot),attempt=b.checkBinding(owner.attemptId,setup.template.tenantId,root,collection.request),prior=b.snapshot().attempts.slice(0,attempt.sequence);
 assert.deepEqual(prior.map(a=>({id:a.id,digest:digest(a)})),collection.priorAttempts);
 const priorTotals={cpuMs:0,wallMs:0,credits:0,queries:0,actions:0,modelTokens:0};
 for(const a of prior){assert.equal(a.state,'closed');const c=scoreProcessTree(a.process.report,JSON.stringify(a.request));assert.ok(c.identifiable&&c.withinBudget);
  assert.deepEqual(read(a.reportPath),a.process.report);assert.ok(a.business);priorTotals.cpuMs+=c.cpuMs;priorTotals.wallMs+=c.wallMs;priorTotals.credits+=c.cost+a.business.tariff;priorTotals.queries+=a.business.queries;priorTotals.actions+=a.business.actions;
 }
 assert.deepEqual(priorTotals,collection.priorLiability);
 const audited=audit();assert.deepEqual(audited,read(path.join(root,'business-audit.json')));
 const costs={};for(const id of stages){const dir=path.join(root,'costs',id),raw=fs.readFileSync(path.join(dir,'request.json'),'utf8'),report=read(path.join(dir,'report.json')),request=JSON.parse(raw),done=read(path.join(dir,'completion.json'));
  assert.deepEqual(request.args,[collection.request.args[0],'--stage',root,id]);assert.equal(request.executable,collection.request.executable);assert.equal(request.cwd,collection.request.cwd);assert.equal(done.pid,report.rootPid);assert.equal(done.stage,id);assert.ok(done.at>=report.hostStartedAt&&done.at<=report.hostFinishedAt);
  const c=scoreProcessTree(report,raw);assert.ok(c.identifiable&&c.success&&c.withinBudget);costs[id]=c;
 }
 const outer=read(attempt.reportPath),outerRaw=fs.readFileSync(attempt.requestPath,'utf8'),cost=scoreProcessTree(outer,outerRaw),done=read(path.join(root,'completion.json'));
 assert.deepEqual(JSON.parse(outerRaw),collection.request);assert.deepEqual(collection.request.args,[path.join(collection.request.cwd,'scripts/run-file-generation-native.mjs'),'--collect',root]);
 assert.ok(cost.identifiable&&cost.success&&cost.withinBudget);assert.equal(done.pid,outer.rootPid);assert.ok(done.at>=outer.hostStartedAt&&done.at<=outer.hostFinishedAt);
 assert.deepEqual(done.stages,Object.fromEntries(stages.map(id=>[id,hash(fs.readFileSync(path.join(root,'costs',id,'report.json')))])));
 const sum=key=>Object.values(costs).reduce((n,c)=>n+c[key],0);assert.ok(cost.cpuMs+1e-6>=sum('cpuMs')&&cost.wallMs+1e-6>=sum('wallMs'));
 const common=priorTotals.credits+cost.cost-costs['frozen-eval'].cost-costs['successor-eval'].cost-costs['successor-fit'].cost;
 const sourceTariff=audited.scored.source.tariffCost+audited.scored.parent.tariffCost;
 const net=(role,own)=>audited.scored[role].tariffNet-own-common/2-sourceTariff/2;
 const frozen=net('frozen-eval',costs['frozen-eval'].cost),successor=net('successor-eval',costs['successor-eval'].cost+costs['successor-fit'].cost);
 const total=Object.values(audited.scored),business={tariff:total.reduce((n,s)=>n+s.tariffCost,0),queries:total.reduce((n,s)=>n+s.queries,0),actions:total.reduce((n,s)=>n+s.pairs,0)};
 return {version:'file-generation-native-score.v2',...audited,costs,wholeJob:cost,priorCosts:priorTotals,business,
  comparison:{frozenNet:frozen,successorNet:successor,difference:successor-frozen,unit:'work-credit',confidenceInterval:null},
  interpretation:'single fixed synthetic law-shift mechanism; all shared prefix tariffs charged, prefix goal rewards excluded from future task objective',
  fullSystemCostsMeasured:false,unmeasured:['outer launcher','final host certification'],policyPromoted:false,activeGoalComplete:false};
}
