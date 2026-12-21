// Independent post-run scorer. Does not import the collector, production
// learner/planner/verifier, or use the collector's claimed score as an input.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
import {referenceGeneration,relativeClose} from './lib/finite-generation-reference.mjs';
import {scoreProcessTree} from '../src/runtime/finite-evidence-audit/process-tree-cost.mjs';
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v;
const digest=x=>hash(JSON.stringify(canonical(x))),read=p=>JSON.parse(fs.readFileSync(p));
const [rootArg,output]=process.argv.slice(2),root=path.resolve(rootArg??'');assert.ok(rootArg&&output&&!fs.existsSync(output));
const setup=read(root+'.protocol.json'),collection=setup.collection,owner=read(root+'.collection.json'),budget=read(path.join(collection.budgetRoot,'budget.json'));
assert.equal(setup.version,'file-generation-native.v2');assert.deepEqual(setup.counts,{source:2,parent:4,'frozen-eval':2,'successor-eval':2});
assert.equal(setup.allocation,'prior-failure-source-bootstrap-parent-audit-and-envelope-overhead-split-equally; successor-fit-charged-to-successor');
const attempt=budget.attempts.find(a=>a.id===collection.attemptId);assert.ok(attempt&&attempt.state==='closed');
const reservation=Object.fromEntries(['id','operationId','occurrence','outputRoot','request','toolBudget'].map(k=>[k,attempt[k]]));
const {attempts,...identity}=budget;
assert.deepEqual(owner,{version:'file-collection-owner.v1',budgetRoot:budget.root,tenantId:budget.tenantId,attemptId:attempt.id,inputDigest:digest(reservation),identityDigest:digest(identity)});
assert.equal(attempt.outputRoot,root);assert.deepEqual(attempt.request,collection.request);
for(const [file,h]of Object.entries(setup.code))assert.equal(hash(fs.readFileSync(path.join(root,'source-snapshot',path.relative(collection.request.cwd,file)))),h);
const releaseRoot=path.join(root,'release'),run=id=>path.join(releaseRoot,'run-'+digest(id)),states={},scored={},operations={};
const inventory=(revision,good)=>Object.fromEntries([0,1].map(i=>['s'+i,Buffer.from(JSON.stringify({schema:'config.v1',revision,value:i===good?42:-1,unit:'ms'})).toString('base64')]));
for(const [name,count]of Object.entries(setup.counts)){
 const dir=name==='source'?path.join(root,'source'):run(name),s=read(path.join(dir,'state.json'));states[name]=s;assert.equal(s.records.length,count*2);
 const expectedArtifacts=[];
 for(const [i,r]of s.records.entries()){
  const pair=Math.floor(i/2),good=name==='source'&&i%2?1-pair%2:pair%2;assert.deepEqual(r.observation.files,inventory(i+1,good),'fixed task results');
  if(r.observation.artifact){assert.equal(fs.readFileSync(path.join(dir,'artifacts',r.operationId+'.json'),'utf8'),r.observation.artifact);expectedArtifacts.push(r.operationId+'.json');}
  if(r.information?.observation){assert.deepEqual(read(path.join(dir,'artifacts',r.information.operationId+'.json')),r.information.observation);expectedArtifacts.push(r.information.operationId+'.json');}
 }
 assert.deepEqual(fs.readdirSync(path.join(dir,'artifacts')).sort(),expectedArtifacts.sort());
 for(const scope of ['s0','s1'])assert.equal(fs.readFileSync(path.join(dir,'input',scope+'.txt')).toString('base64'),s.records.at(-1).observation.files[scope]);
 scored[name]=auditFileFiniteControlState(s);
 if(s.config.mode==='full'){const independent=referenceGeneration(s);independent.weights.forEach((w,i)=>relativeClose(w,s.finiteEvidence.model.weights[i]));assert.deepEqual(independent.events,s.finiteEvidence.model.events);}
 for(const o of s.operations.records)operations[o.state]=(operations[o.state]??0)+1;
}
const baseline=read(path.join(root,'baseline-program.json')),parent=read(path.join(root,'parent-program.json')),successor=read(path.join(root,'successor-program.json'));
assert.deepEqual(parent.fit.newPriors,[.5,.5]);assert.deepEqual(baseline.fit.newPriors,[.5,.5]);
const fitted=referenceGeneration(states.source,[.5,.5]);for(const p of [baseline,parent])p.fit.weights.forEach((w,i)=>relativeClose(w,fitted.weights[i]));
assert.equal(successor.sourceRun.program.digest,parent.digest);assert.equal(successor.source.root,run('parent'));assert.deepEqual(successor.fit.newPriors,parent.fit.weights);
referenceGeneration(states.parent,parent.fit.weights).weights.forEach((w,i)=>relativeClose(w,successor.fit.weights[i]));
for(const [role,p]of [['parent',parent],['frozen-eval',baseline],['successor-eval',successor]])assert.equal(states[role].config.finiteBinding.programDigest,p.digest);
assert.equal(states['frozen-eval'].config.mode,'frozen');assert.equal(states['successor-eval'].config.mode,'full');
const release=read(path.join(releaseRoot,'release.json'));assert.equal(release.activeId,'baseline');assert.equal(release.revisions.length,0);assert.equal(release.additions.length,1);
const stages=['source','bootstrap','parent','successor-fit','frozen-eval','successor-eval','audit'],costs={};
for(const stage of stages){const dir=path.join(root,'costs',stage),raw=fs.readFileSync(path.join(dir,'request.json'),'utf8'),request=JSON.parse(raw),report=read(path.join(dir,'report.json')),done=read(path.join(dir,'completion.json'));
 assert.deepEqual(request.args,[collection.request.args[0],'--stage',root,stage]);assert.equal(request.executable,collection.request.executable);assert.equal(request.cwd,collection.request.cwd);
 assert.equal(done.pid,report.rootPid);assert.equal(done.stage,stage);assert.ok(done.at>=report.hostStartedAt&&done.at<=report.hostFinishedAt);
 costs[stage]=scoreProcessTree(report,raw);assert.ok(costs[stage].identifiable&&costs[stage].success&&costs[stage].withinBudget);
}
const outerRaw=fs.readFileSync(attempt.requestPath,'utf8'),outer=read(attempt.reportPath),wholeJob=scoreProcessTree(outer,outerRaw),done=read(path.join(root,'completion.json'));
assert.deepEqual(JSON.parse(outerRaw),collection.request);assert.deepEqual(outer,attempt.process.report);assert.ok(wholeJob.identifiable&&wholeJob.success&&wholeJob.withinBudget);
assert.equal(done.pid,outer.rootPid);assert.ok(done.at>=outer.hostStartedAt&&done.at<=outer.hostFinishedAt);
assert.deepEqual(done.stages,Object.fromEntries(stages.map(stage=>[stage,hash(fs.readFileSync(path.join(root,'costs',stage,'report.json')))])));
assert.ok(wholeJob.cpuMs+1e-6>=Object.values(costs).reduce((n,c)=>n+c.cpuMs,0));assert.ok(wholeJob.wallMs+1e-6>=Object.values(costs).reduce((n,c)=>n+c.wallMs,0));
const prior=attempts.slice(0,attempt.sequence);assert.deepEqual(prior.map(a=>({id:a.id,digest:digest(a)})),collection.priorAttempts);
const priorCosts={cpuMs:0,wallMs:0,credits:0,queries:0,actions:0,modelTokens:0};
for(const a of prior){const c=scoreProcessTree(read(a.reportPath),fs.readFileSync(a.requestPath,'utf8'));assert.ok(a.state==='closed'&&c.identifiable&&c.withinBudget);
 assert.deepEqual(read(a.reportPath),a.process.report);assert.equal(a.reconciliation.kind,'verified-business-nonexecution');
 assert.deepEqual(a.business,{tariff:0,queries:0,actions:0,evidenceDigest:a.reconciliation.evidenceDigest});priorCosts.cpuMs+=c.cpuMs;priorCosts.wallMs+=c.wallMs;priorCosts.credits+=c.cost;
}
assert.deepEqual(priorCosts,collection.priorLiability);
const business={tariff:Object.values(scored).reduce((n,s)=>n+s.tariffCost,0),queries:Object.values(scored).reduce((n,s)=>n+s.queries,0),actions:Object.values(scored).reduce((n,s)=>n+s.pairs,0)};
assert.deepEqual({...attempt.business,evidenceDigest:undefined},{...business,evidenceDigest:undefined});
const common=priorCosts.credits+wholeJob.cost-costs['frozen-eval'].cost-costs['successor-eval'].cost-costs['successor-fit'].cost,
 prefixTariff=scored.source.tariffCost+scored.parent.tariffCost,
 frozenNet=scored['frozen-eval'].tariffNet-costs['frozen-eval'].cost-common/2-prefixTariff/2,
 successorNet=scored['successor-eval'].tariffNet-costs['successor-eval'].cost-costs['successor-fit'].cost-common/2-prefixTariff/2;
const report={version:'independent-generation-score.v1',kind:'fixed-synthetic-mechanism-with-native-execution',
 scored,weights:{parent:parent.fit.weights,successor:successor.fit.weights},operations,costs,wholeJob,priorCosts,business,
 comparison:{frozenNet,successorNet,difference:successorNet-frozenNet,unit:'work-credit',confidenceInterval:null},
 verifiedPhysicalArtifacts:true,usedCollectorScore:false,usedCollectorBusinessAudit:false,policyPromoted:false,
 fullSystemCostsMeasured:false,unmeasured:['outer launcher','final host certification'],
 limitation:'Fixed shared-prefix branch comparison; not a comparison of independently budgeted full learning processes. Two future tasks per branch; no population advantage claim.'};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({goals:Object.fromEntries(Object.entries(scored).map(([k,s])=>[k,[s.goals,s.pairs]])),weights:report.weights,operations,comparison:report.comparison,fullSystemCostsMeasured:false}));
