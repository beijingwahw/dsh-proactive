import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const root='benchmarks/proactive/evidence-upgrade/phase3-batch51';
const read=f=>JSON.parse(fs.readFileSync(f));
const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
if(process.argv.includes('--baseline')){
  fs.mkdirSync(root,{recursive:true});
  const paths=read('benchmarks/proactive/evidence-upgrade/phase3-batch49/baseline.json').map(f=>f.file);
  paths.push('scripts/verify-file-finite-generations.mjs','benchmarks/proactive/evidence-upgrade/phase3-batch50/after-source-v2.json');
  fs.writeFileSync(`${root}/baseline.json`,JSON.stringify(paths.map(file=>({file,sha256:hash(file)})),null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({baselineFiles:paths.length}));
}else{
  const baseline=read(`${root}/baseline.json`);for(const f of baseline)assert.equal(hash(f.file),f.sha256,f.file);
  const a=read(`${root}/mechanism-v2-node22.json`),b=read(`${root}/mechanism-v2-node24.json`);
  assert.deepEqual(a,b);assert.equal(a.passed,true);assert.equal(a.cases.length,7);
  assert.equal(a.scope.productionImprovementEstablished,false);
  assert.deepEqual(a.cases[0].actualValues.map(v=>v.alwaysAct),[8,3]);
  assert.ok(a.cases[0].unsupported.every(s=>s.value===null));
  const sources=read(`${root}/sources.json`);assert.equal(sources.sources.length,7);
  const docs=['docs/proactive-action-learning-review-2026-12-06.md',`${root}/README.md`];
  for(const file of docs){const body=fs.readFileSync(file,'utf8');assert.ok(!body.includes('\uFFFD'));
    for(const m of body.matchAll(/\]\(([^)]+)\)/g)){if(!/^https?:|^#/.test(m[1]))assert.ok(fs.existsSync(path.resolve(path.dirname(file),m[1])),m[1]);}}
  const files=['scripts/run-action-identification-review.mjs','scripts/finalize-action-research-batch51.mjs',...docs,
    ...['baseline.json','sources.json','mechanism-node22.json','mechanism-node24.json','mechanism-v2-node22.json','mechanism-v2-node24.json'].map(f=>`${root}/${f}`)];
  const summary={version:'action-learning-research-validation.v1',date:'2026-12-06',
    casesPerRuntime:7,numericallyEqual:true,unchangedBaselineFiles:baseline.length,productionFilesUnchanged:224,
    sources:7,scope:a.scope,batch50:{status:'in-progress',existingSourceRegressionCases:12,builtRecoveryAndBudgetValidationPending:true},
    files:files.map(file=>({file,sha256:hash(file)}))};
  fs.writeFileSync(`${root}/validation-summary.json`,JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
  fs.writeFileSync(`${root}/progress.json`,JSON.stringify({status:'research-complete-goal-active',
    next:['Finish batch50 independent posterior, built runtime and historical semantic recovery checks.',
      'Bind successor execution and all generation costs to a predeclared fixed experimental budget.',
      'Test actionable contrasts and scope-valid memory on future tasks against simple cache/static controls.'],
    rollback:'Withdraw only this research proposal; preserve batch50 working changes and all historical effects and evidence.',
    productionImprovementEstablished:false,activeGoalComplete:false},null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(summary));
}
