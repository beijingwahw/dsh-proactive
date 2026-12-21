// Independent of the acceptance provider and agent reward reports.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
import {scoreProcessTree} from './lib/process-tree-cost.mjs';
const [root,output]=process.argv.slice(2);assert.ok(root&&output&&!fs.existsSync(output));
const read=p=>JSON.parse(fs.readFileSync(p)),hash=x=>crypto.createHash('sha256').update(x).digest('hex'),canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v;
const plan=read(path.join(root,'plan.json')),v=read(path.join(root,'verdict.json')),totals={baseline:{benefit:0,tariff:0,cpuMs:0,wallMs:0,queries:0,actions:0},candidate:{benefit:0,tariff:0,cpuMs:0,wallMs:0,queries:0,actions:0}},runs=[];
assert.equal(plan.id,'finite-native-lifecycle-v1');assert.equal(plan.runs.length,2);assert.deepEqual(plan.costStages.map(s=>s.id),['source','baseline-fit','candidate-fit','baseline-trial','candidate-trial','audit','coordinator']);
assert.deepEqual(read(path.join(root,'registration.json')).plan,plan);
for(const r of plan.runs){const dir=path.join(root,'release','run-'+hash(JSON.stringify(canonical(r.id)))),s=read(path.join(dir,'state.json')),a=auditFileFiniteControlState(s);assert.equal(s.config.finiteBinding.policyId,plan.programs[r.role].policy.id);
 for(let i=0;i<s.records.length;i++)assert.deepEqual(s.records[i].observation.files,r.expected[Math.floor(i/2)][i%2?'goal':'query']);
 totals[r.role].benefit+=10*a.goals;totals[r.role].tariff+=a.tariffCost-.6*a.pairs;totals[r.role].queries+=a.queries;totals[r.role].actions+=a.pairs;runs.push({id:r.id,role:r.role,goals:a.goals,queries:a.queries,originalBrier:a.originalGoalBrier});
}
let workerCpu=0,workerWall=0,budgetVerified=true;
for(const stage of plan.costStages){const r=read(path.join(root,'costs',stage.id,'report.json')),m=r.measurement;assert.equal(r.status,'observed');assert.equal(m.activeProcesses,0);assert.equal(m.rootExitCode,0);assert.equal(m.termination,'none');
 const raw=fs.readFileSync(path.join(root,'costs',stage.id,'request.json'),'utf8');assert.deepEqual(JSON.parse(raw),stage.request);const checked=scoreProcessTree(r,raw);assert.equal(checked.identifiable,true);budgetVerified&&=checked.withinBudget;
 let cpuMs=(m.user100ns+m.kernel100ns)/10000,wallMs=Number(BigInt(m.endTicks)-BigInt(m.startTicks))*1000/m.frequency;assert.ok(Math.abs(cpuMs-m.cpuMs)<1e-6&&Math.abs(wallMs-m.wallMs)<1e-6);
 if(stage.kind==='coordinator'){assert.ok(cpuMs>=workerCpu&&wallMs>=workerWall);cpuMs-=workerCpu;wallMs-=workerWall;}else{workerCpu+=cpuMs;workerWall+=wallMs;}
 let tariff=0,queries=0,actions=0;if(stage.kind==='source'){const program=Object.values(plan.programs).find(p=>p.source.sha256===stage.subject),a=auditFileFiniteControlState(read(path.join(program.source.root,'state.json')));tariff=a.tariffCost-.6*a.pairs;queries=a.queries;actions=a.pairs;}
 const roles=stage.role==='shared'?['candidate','baseline']:[stage.role];for(const role of roles){const t=totals[role];t.tariff+=tariff/roles.length;t.cpuMs+=cpuMs/roles.length;t.wallMs+=wallMs/roles.length;t.queries+=queries/roles.length;t.actions+=actions/roles.length;}
}
const net=Object.fromEntries(Object.entries(totals).map(([role,t])=>[role,t.benefit-t.tariff-.001*t.cpuMs-.0001*t.wallMs]));
for(const role of ['candidate','baseline'])assert.ok(Math.abs(v.comparison[role]-net[role])<1e-8);assert.ok(Math.abs(v.comparison.difference-(net.candidate-net.baseline))<1e-8);
for(const t of Object.values(totals)){const b=plan.budgetPerRole;budgetVerified&&=t.cpuMs<=b.cpuMs&&t.wallMs<=b.wallMs&&t.tariff+.001*t.cpuMs+.0001*t.wallMs<=b.credits&&t.queries<=b.queries&&t.actions<=b.actions;}
assert.equal(v.budgetVerified,budgetVerified);assert.equal(v.comparison.minimum,plan.minimumNetGain);assert.equal(v.status,budgetVerified&&net.candidate-net.baseline>plan.minimumNetGain?'accepted':'rejected');
fs.writeFileSync(output,JSON.stringify({version:'file-finite-lifecycle-independent-score.v1',classification:plan.classification,runs,totals,net,difference:net.candidate-net.baseline,units:'work-credit',costScope:'complete outer collection process tree including all lifecycle workers and nested measurement helpers; outer meter and final host certification excluded',populationConfidenceInterval:null,continualLearningAdvantage:null,fullSystemCostsMeasured:false},null,2),{flag:'wx'});console.log(JSON.stringify({net,difference:net.candidate-net.baseline}));
