import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const root='benchmarks/proactive/evidence-upgrade/phase3-batch43';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const walk=p=>fs.readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(p,e.name)):[path.join(p,e.name)]);
const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const baseline=read('.verifier-tmp/evidence-upgrade-batch52/baseline.json');
assert.deepEqual([...walk('src'),...walk('dist'),'scripts/verify-all.mjs','package.json'].sort(),baseline.production.map(x=>x.file).sort());
for(const x of baseline.production)assert.equal(hash(x.file),x.sha256,x.file);
const a=read(`${root}/node24/independent-score.json`),b=read(`${root}/node22/independent-score.json`);
assert.deepEqual(a,b);assert.deepEqual(read(`${root}/node24/input.json`),read(`${root}/node22/input.json`));
for(const version of ['node24','node22']){const r=read(`${root}/${version}/verification.json`);assert.equal(r.groups,6);assert.equal(r.rejectedSemanticForgeries.length,14);assert.equal(r.overwriteRejected,true);assert.equal(r.unchangedProductionFiles,215);}
const old38=read('benchmarks/proactive/evidence-upgrade/phase3-batch38/native-score-node24.json');
assert.deepEqual(old38,read('benchmarks/proactive/evidence-upgrade/phase3-batch42/batch38-score-current.json'));
const old41=read('benchmarks/proactive/evidence-upgrade/phase3-batch41/score-source-v2.json');
for(const scenario of new Set(old41.comparisons.map(x=>x.scenario))){const rows=old41.comparisons.filter(x=>x.scenario===scenario);assert.equal(rows.length,2);assert.equal(rows[0].tariffNetDelta,rows[1].tariffNetDelta);}
const docs=['docs/proactive-scheme-review-2026-12-06.md','docs/proactive-research-decision-2026-12-06.md','docs/evidence-learning-upgrade.md'];
for(const doc of docs){const text=fs.readFileSync(doc,'utf8');assert.ok(!text.includes('\uFFFD'));for(const match of text.matchAll(/\]\(([^)]+\.md)\)/g)){if(!match[1].startsWith('http'))assert.ok(fs.existsSync(path.resolve(path.dirname(doc),match[1])),`${doc}: ${match[1]}`);}}
const summary={batch:43,status:'primary-research-and-six-design-counterexamples-verified',
 runtimes:['v22.22.1','v24.22.3'],counterexampleGroups:6,semanticForgeriesRejectedPerRuntime:14,
 completeValuesEqualAcrossRuntimes:true,sourceInventoriesAndBytesUnchanged:baseline.production.length,
 oldNativeNegativeScoreUnchanged:true,productionChanged:false,productionPromoted:false,activeGoalComplete:false,
 fullProcessAdvantage:null,scope:'selected synthetic finite decision problems; not production acceptance or general algorithm superiority',
 files:[...docs,...walk(root)].map(file=>({file,sha256:hash(file)}))};
const progress={batch:43,status:'research-refined-production-acceptance-priority',activeGoalComplete:false,liveProcesses:[],
 previousTurnAssessment:'progress: primary-paper checks plus executable independently scored counterexamples change the next implementation priority',
 productionBoundary:'batch42 bounded finite release remains latest implementation; no dynamic registry or finite production full-cost evidence provider yet',
 next:[
 'Implement a production finite-run GoalEvidenceProvider for existing immutable program/trial bindings, actual final outcomes and complete process/fitting/acquisition costs; fail unidentifiable on missing evidence.',
 'Freeze trial randomization unit and causal target; preserve actual conditional probabilities, original policyVersion and stable result cursor. Do not substitute marginal quota probabilities for conditional probabilities.',
 'Add append-only program registration and archived source resolution with ancestor operation ownership; preserve budgets and family history across generations.',
 'Compare an explicit temporal candidate with cumulative, frozen, reset, shuffled, static and simple-history controls on newly registered time-held-out tasks under the same total budget.',
 ],rollback:'Stop new research scripts; restore two backed-up docs from .verifier-tmp/evidence-upgrade-batch52 if needed. No production code changed; retain all source facts and study artifacts.'};
for(const [name,value]of [['validation-summary.json',summary],['progress.json',progress]])fs.writeFileSync(`${root}/${name}`,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({groups:6,forgeriesPerRuntime:14,unchangedProductionFiles:baseline.production.length,activeGoalComplete:false}));
