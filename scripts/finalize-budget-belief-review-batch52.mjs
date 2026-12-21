import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

const root='benchmarks/proactive/evidence-upgrade/phase3-batch52';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
for(const name of ['validation-summary.json','progress.json'])assert.ok(!fs.existsSync(`${root}/${name}`));
const baseline=read(`${root}/baseline.json`);
assert.equal(baseline.length,227);
for(const row of baseline)assert.equal(hash(row.file),row.sha256,`pre-existing file changed: ${row.file}`);
const a=read(`${root}/mechanism-node22.json`),b=read(`${root}/mechanism-node24.json`);
assert.ok(a.passed&&b.passed);assert.equal(a.results.length,6);assert.ok(a.results.every(x=>x.passed));
assert.equal(a.productionImprovementEstablished,false);assert.equal(a.paperReproduction,false);
let maxAbsoluteDifference=0,numericFields=0;
function compare(x,y){
  if(typeof x==='number'){
    assert.ok(typeof y==='number'&&Number.isFinite(x)&&Number.isFinite(y));
    const d=Math.abs(x-y);assert.ok(d<=1e-12,`${x} vs ${y}`);
    maxAbsoluteDifference=Math.max(maxAbsoluteDifference,d);numericFields++;return;
  }
  if(x===null||typeof x!=='object'){assert.deepEqual(x,y);return;}
  assert.equal(Array.isArray(x),Array.isArray(y));assert.deepEqual(Object.keys(x),Object.keys(y));
  for(const key of Object.keys(x))compare(x[key],y[key]);
}
compare(a,b);
const versions=[process.execPath,'C:/Users/28646/AppData/Local/Programs/cursor/resources/app/resources/helpers/node.exe'].map(executable=>{
  const result=spawnSync(executable,['--version'],{encoding:'utf8',timeout:10000});
  assert.equal(result.status,0,result.stderr);return {executable,version:result.stdout.trim()};
});
assert.deepEqual(versions.map(x=>x.version).sort(),['v22.22.1','v24.22.3']);
const prior=read('benchmarks/proactive/evidence-upgrade/phase3-batch50/validation-summary.json');
assert.equal(prior.status,'code-and-recovery-verified-native-collection-incomplete');
assert.equal(prior.native.businessCostsClosed,false);assert.equal(prior.native.retryAuthorized,false);
const source=read(`${root}/sources.json`);assert.equal(source.sources.length,4);assert.equal(source.screenedOnly.length,2);
const doc='docs/proactive-budget-belief-review-2026-12-06.md';
const paths=[doc,`${root}/README.md`];
const planned=new Set(['validation-summary.json','progress.json'].map(n=>path.resolve(root,n)));
for(const file of paths){
  const body=fs.readFileSync(file,'utf8');assert.ok(!body.includes('\uFFFD'));
  for(const match of body.matchAll(/\]\(([^)]+)\)/g)){
    if(/^https?:|^#/.test(match[1]))continue;
    const resolved=path.resolve(path.dirname(file),match[1]);
    assert.ok(fs.existsSync(resolved)||planned.has(resolved),`missing link: ${match[1]}`);
  }
}
const files=[...paths,'scripts/run-budget-belief-review.mjs','scripts/finalize-budget-belief-review-batch52.mjs',
  ...fs.readdirSync(root).filter(f=>f.endsWith('.json')).map(f=>`${root}/${f}`)];
const summary={version:'budget-belief-research-validation.v1',status:'research-and-mechanism-checks-complete',
  focusedMethodReviews:4,abstractScreenings:2,mechanismChecksPerRuntime:6,
  crossRuntime:{versions,numericFields,maxAbsoluteDifference,tolerance:1e-12,bitwiseEqual:maxAbsoluteDifference===0},
  preservedBaselineFiles:baseline.length,productionChanged:false,productionImprovementEstablished:false,
  paperReproduction:false,fullVerifierRegistryExecuted:false,newBusinessTrials:0,
  existingNativeCollectionStatus:prior.status,existingBudgetReconciled:false,
  files:files.map(file=>({file,sha256:hash(file)}))};
fs.writeFileSync(`${root}/validation-summary.json`,JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
fs.writeFileSync(`${root}/progress.json`,JSON.stringify({status:summary.status,activeGoalComplete:false,
  choice:'Test a lightweight acquisition policy over the existing joint belief, remaining horizon and durable budget; retain current execution and promotion authority.',
  next:[
    'Prove and reconcile the batch50 constructor failure without deleting measured expense or unknown business liability; a failed process alone proves neither zero effect nor permission to retry.',
    'Finish the native successor trial under the same continuing budget with actual-version attribution and independent all-cost scoring.',
    'Test temporal observation competition and causal predictability before adding a learned scheduler; charge training and rejected candidates.',
    'Run time-separated full, frozen, reset, shuffled, static and cache controls. Keep CPC experimental until its exact probability, support, stability and calibration conditions are met.'
  ],rollback:'No production mutation in this research batch. Preserve prior code, execution facts, journals, measured expenses and reservations; do not replay the failed attempt.'},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:summary.status,checks:6,numericFields,maxAbsoluteDifference,baselineFiles:baseline.length,productionChanged:false}));
