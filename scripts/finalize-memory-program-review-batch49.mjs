import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const root='benchmarks/proactive/evidence-upgrade/phase3-batch49';
const read=p=>JSON.parse(fs.readFileSync(p)),hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
for(const name of ['validation-summary.json','progress.json'])assert.ok(!fs.existsSync(`${root}/${name}`));
const baseline=read(`${root}/baseline.json`);assert.equal(baseline.length,224);
for(const f of baseline)assert.equal(hash(f.file),f.sha256,f.file);
const report=read(`${root}/proxy-counterexamples-node22.json`);
assert.deepEqual(report,read(`${root}/proxy-counterexamples-node24.json`));assert.equal(report.cases.length,5);assert.equal(report.passed,true);
const [constant,reversed,control,dependent,swapped]=report.cases;
assert.equal(constant.conditionalIndependenceExact,true);assert.equal(constant.constantMarginalAnswer,true);
assert.equal(constant.equation6.lhs,0);assert.ok(Math.abs(constant.equation6.rhs-Math.log(4))<1e-12);
assert.equal(constant.inequality14.claimedBound,0);assert.equal(constant.inequality14.violated,true);
assert.equal(reversed.strictRankingReversal,true);assert.equal(control.inequality14.violated,false);
assert.equal(dependent.conditionalIndependenceExact,false);assert.equal(swapped.inequality14.violated,true);
assert.equal(report.conclusions.empiricalRetrievalResultsRefuted,false);
const sources=read(`${root}/sources.json`);assert.equal(sources.sources.length,8);assert.equal(sources.productionImprovementEstablished,false);
const previous=read('benchmarks/proactive/evidence-upgrade/phase3-batch48/validation-summary.json');
for(const f of previous.files)assert.equal(hash(f.file),f.sha256,`batch48 file changed: ${f.file}`);
const docs=['docs/proactive-memory-program-review-2026-12-06.md',`${root}/README.md`];
for(const f of docs){const text=fs.readFileSync(f,'utf8');assert.ok(!text.includes('\uFFFD'));for(const match of text.matchAll(/\]\(([^)]+\.md)\)/g))if(!match[1].startsWith('http'))assert.ok(fs.existsSync(path.resolve(path.dirname(f),match[1])),match[1]);}
const node22='C:/Users/28646/AppData/Local/Programs/cursor/resources/app/resources/helpers/node.exe';
const version=spawnSync(node22,['--version'],{encoding:'utf8',windowsHide:true});assert.equal(version.status,0);assert.equal(version.stdout.trim(),'v22.22.1');assert.equal(process.version,'v24.22.3');
const sourcePdf='C:/s/.research-inputs/dsh-proactive-batch49/preference-v1.pdf';
const files=[...baseline.map(f=>f.file),...docs,`${root}/baseline.json`,`${root}/sources.json`,`${root}/proxy-counterexamples-node22.json`,`${root}/proxy-counterexamples-node24.json`,'scripts/run-memory-proxy-review.mjs','scripts/finalize-memory-program-review-batch49.mjs'];
const summary={batch:49,status:'primary-literature-reviewed-and-proxy-guarantee-counterexamples-verified',runtimes:[version.stdout.trim(),process.version],
  probabilityCasesPerRuntime:5,completeValuesEqual:true,unchangedProductionFiles:224,productionFilesChanged:[],previousBatch48ManifestVerified:true,
  formulaReview:{version:'2606.02976v1',equations:[6,14],printedPagesVisuallyChecked:[4,14,15],pdfSource:'https://arxiv.org/pdf/2606.02976v1',localSource:sourcePdf,sha256:hash(sourcePdf),
    constantAnswerCase:{equation6Lhs:constant.equation6.lhs,equation6Rhs:constant.equation6.rhs,inequality14Lhs:constant.inequality14.lhs,inequality14Bound:constant.inequality14.claimedBound},
    sourceConferenceFinalVersionAudited:false,allEmpiricalResultsRefuted:false},
  externalModelTrainingRun:false,newBusinessCollectionRun:false,fullRepositorySuiteRun:false,productionLearningAdvantage:null,activeGoalComplete:false,
  files:[...new Set(files)].map(file=>({file,sha256:hash(file)}))};
const progress={batch:49,status:summary.status,activeGoalComplete:false,liveProcesses:[],
  previousTurnAssessment:'progress: finished batch48 recovery closure, reviewed primary methods and cost boundaries, independently invalidated two formulas in a specifically identified author version, and narrowed the executable next design',
  next:['Adapt verified file-domain events to the existing durable delivery protocol with idempotent cross-generation consumption; do not duplicate the generic ledger.',
    'Add append-only executable generations, source cursors and budget ancestry before claiming diagnostics improve later tasks.',
    'Compare temporal models and bounded memory-program search on untouched future trajectories against full, frozen, reset, shuffled, static and recent-history controls under the same model, permissions and total budget.'],
  rollback:'Research-only additions can be withdrawn without production state changes. Preserve batch48 original effects, costs and reconciliation records; do not undo effects or replay business occurrences.'};
for(const [name,value]of [['validation-summary.json',summary],['progress.json',progress]])fs.writeFileSync(`${root}/${name}`,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({batch:49,casesPerRuntime:5,valuesEqual:true,unchangedProductionFiles:224,batch48ManifestVerified:true,equation6Error:constant.equation6.absoluteError,activeGoalComplete:false}));
