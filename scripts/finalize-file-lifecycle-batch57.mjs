import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {read,hash} from './lib/file-finite-lifecycle-audit.mjs';
const root='benchmarks/proactive/evidence-upgrade/phase3-batch57';for(const f of ['validation-summary.json','progress.json'])assert.ok(!fs.existsSync(`${root}/${f}`));
const a=read(`${root}/independent-node22-final.json`),b=read(`${root}/independent-node24-final.json`);assert.deepEqual(a,b);assert.equal(a.complete,true);assert.equal(a.fullSystemCostsMeasured,false);assert.equal(a.policyPromoted,false);
let numericFields=0;const count=x=>{if(typeof x==='number'){assert.ok(Number.isFinite(x));numericFields++;}else if(x&&typeof x==='object')Object.values(x).forEach(count);};count(a);
for(const version of ['22','24'])for(const [name,n]of [['audit',8],['score-faults',9]]){const r=read(`${root}/${name}-node${version}${name==='audit'?'-final':''}.json`);assert.equal(r.results.length,n);assert.ok(r.results.every(x=>x.passed));}
const r22=read(`${root}/recovery-node22.json`),r24=read(`${root}/recovery-node24.json`);const {node:n22,...s22}=r22,{node:n24,...s24}=r24;assert.deepEqual(s22,s24);assert.equal(r22.records,240);assert.equal(r22.events,400);assert.equal(r22.runs.length,6);
const baseline=read('benchmarks/proactive/evidence-upgrade/phase3-batch56/baseline.json'),changed=baseline.filter(r=>hash(fs.readFileSync(r.file))!==r.sha256).map(r=>r.file);assert.deepEqual(changed,['scripts/run-file-finite-native-worker.mjs','scripts/verify-all.mjs']);
const production=baseline.filter(r=>r.file.startsWith('src/')||r.file.startsWith('dist/'));assert.equal(production.length,222);
const registry=fs.readdirSync('scripts').filter(f=>/^verify-.*\.mjs$/.test(f)&&!['verify-all.mjs','verify-information-value-review.mjs'].includes(f));assert.equal(registry.length,313);
const study=read(`${root}/native-lifecycle-v1/study.json`);assert.equal(a.runs.length,study.plan.protocol.cases.length);
for(const run of a.runs){assert.equal(run.consumer.lostAcknowledgements,1);assert.equal(run.consumer.duplicateDeliveries,1);assert.ok(run.cost.totalCost<=study.limits.credits);assert.ok(run.wholeLifecycle.withinBudget);assert.equal(run.consumer.operationalCompletionIsGoalReward,false);}
const businessGoals=a.runs.reduce((n,r)=>n+r.run.goals,0);assert.equal(businessGoals,68);
const docs=['docs/file-finite-lifecycle-experiment.md',`${root}/README.md`];for(const file of docs){const body=fs.readFileSync(file,'utf8');assert.ok(!body.includes('\uFFFD'));for(const m of body.matchAll(/\]\(([^)]+)\)/g))if(!/^https?:|^#/.test(m[1]))assert.ok(fs.existsSync(path.resolve(path.dirname(file),m[1])),m[1]);}
const backup='.verifier-tmp/evidence-upgrade-batch60';for(const f of changed){const name=path.basename(f),source=f==='scripts/verify-all.mjs'?`${root}/native-lifecycle-v1/arms/full/source-snapshot/${f}`:null;const bytes=fs.readFileSync(`${backup}/${name}`);assert.equal(hash(bytes),source?hash(fs.readFileSync(source)):baseline.find(x=>x.file===f).sha256);}
const code=['scripts/run-file-finite-lifecycle.mjs','scripts/lib/file-finite-lifecycle-audit.mjs','scripts/score-file-finite-lifecycle.mjs','scripts/verify-file-lifecycle-audit.mjs','scripts/run-file-lifecycle-score-faults.mjs','scripts/replay-file-lifecycle-batch57.mjs','scripts/finalize-file-lifecycle-batch57.mjs',...changed];
const files=[...docs,...code,...fs.readdirSync(root).filter(f=>f.endsWith('.json')).map(f=>`${root}/${f}`)];
const summary={version:'file-finite-lifecycle-validation.v1',status:'independent-learning-lifetimes-delivery-recovery-and-native-scoring-verified',
 nativeArms:6,records:240,originalOutcomeEvents:400,businessCompletions:120,verifiedGoals:businessGoals,lostAcknowledgements:6,duplicateDeliveries:6,
 checksPerRuntime:{consumer:8,score:9},nodeVersions:[n22,n24],crossRuntimeNumericFields:numericFields,maxAbsoluteDifference:0,
 wholeStateAndRawBytesRecovery:true,typecheck:'passed',verifierRegistry:313,fullRegistryExecuted:false,productionFilesUnchanged:production.length,existingFilesChanged:changed,
 native:{runs:a.runs.map(r=>({id:r.id,evaluationGoals:r.run.evaluationGoals,allGoals:r.run.goals,cost:r.cost,extraBeyondWorker:r.extraBeyondWorker})),contrasts:a.contrasts,fullSystemCostsMeasured:false,cacheBaselineIncluded:false,policyPromoted:false,populationAdvantageIdentifiable:false},
 activeGoalComplete:false,files:files.map(file=>({file,sha256:hash(fs.readFileSync(file))}))};
fs.writeFileSync(`${root}/validation-summary.json`,JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
fs.writeFileSync(`${root}/progress.json`,JSON.stringify({status:summary.status,activeGoalComplete:false,next:[
 'Meter or conservatively bind external orchestration and post-exit budget settlement; retain the distinction between algorithm and apparatus costs.',
 'Profile measured delivery, source-archive and audit overhead without weakening original receipts, deduplication or restart guarantees.',
 'Add a real cache control and independent temporal task streams; integrate candidate compilation and actual-version promotion within the same budget before claiming complete persistent-learning benefit.'
 ],limitations:['One paired synthetic file stream, no LLM calls or generalization claim.','No-query is not a cache baseline.','Durable consumer is an audit consumer; no new canary promotion or generation compilation in this experiment.'],rollback:'Stop new studies; never relaunch claimed attempts. Preserve states, consumers, operation facts and budgets. Existing worker and registry backups: .verifier-tmp/evidence-upgrade-batch60.'},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:summary.status,numericFields,nativeArms:6,records:240,events:400,verifiedGoals:businessGoals,fullSystemCostsMeasured:false,activeGoalComplete:false}));
