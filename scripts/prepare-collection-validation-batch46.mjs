import fs from 'node:fs';import assert from 'node:assert/strict';
let replay=fs.readFileSync('.verifier-tmp/replay-finite-series-batch45.mjs','utf8').replace('./evidence-upgrade-batch54/dist/index.mjs','./evidence-upgrade-batch55/dist/index.mjs').replace('assert.deepEqual(added,[])',"assert.deepEqual(added,['FileCollectionBudget'])");
replay=replay.replace("new api.FileFiniteGoalEvidenceProvider({admission:native,promotion:native+'-promotion'})","new api.FileFiniteGoalEvidenceProvider({admission:native,promotion:native+'-promotion'},{now:()=>JSON.parse(fs.readFileSync(path.join(native,'actuator.json'))).canary.deployedAt})");
replay=replay.replace("assert.deepEqual(provider.evaluate(plan.programs.candidate.policy,plan.programs.baseline.policy,'admission'),verdict);","assert.deepEqual(provider.evaluate(plan.programs.candidate.policy,plan.programs.baseline.policy,'admission'),verdict);if(Date.now()>plan.validUntil)assert.equal(new api.FileFiniteGoalEvidenceProvider({admission:native,promotion:native+'-promotion'}).evaluate(plan.programs.candidate.policy,plan.programs.baseline.policy,'admission').status,'unidentifiable');");
const extra=`
const collectionRows=[];
for(const relative of ['fixtures-source/0/suite','fixtures-built-node22/0/suite','native-admission-v1']){
 const dir=path.resolve(base,'phase3-batch46',relative),p=JSON.parse(fs.readFileSync(path.join(dir,'plan.json'))),releaseDir=p.series.releaseRoot,file=path.join(releaseDir,'release.json'),bytes=fs.readFileSync(file),saved=JSON.parse(bytes);
 const c=new api.FileFiniteReleaseController({root:releaseDir,programs:Object.values(p.programs),initialPolicyId:saved.initialPolicyId,limits:saved.limits,actionDraw:()=>{throw Error('restore consumed entropy');}});assert.deepEqual(c.snapshot(),saved);
 for(const run of saved.runs){const child=path.join(releaseDir,'run-'+hash(JSON.stringify(run.id))),state=await c.withRun(run.id,d=>d.snapshot());assert.deepEqual(state,JSON.parse(fs.readFileSync(path.join(child,'state.json'))));replay(child);}
 assert.deepEqual(fs.readFileSync(file),bytes);releases.push({root:relative,runs:saved.runs.length,fullStateEqual:true,bytesUnchanged:true});
 if(relative==='native-admission-v1')replay(p.programs.baseline.source.root);
 const costFile=path.join(p.series.root,'costs.json'),costBytes=fs.readFileSync(costFile),cost=JSON.parse(costBytes),last=cost.entries.at(-1),provider=new api.FileFiniteGoalEvidenceProvider({admission:dir,promotion:last.root},{now:()=>last.receipt.at});
 for(const entry of cost.entries)assert.equal(provider.revalidate(entry.receipt.verdict,p.programs.candidate.policy,p.programs.baseline.policy),true);
 assert.deepEqual(fs.readFileSync(costFile),costBytes);
 const budgetFile=path.join(p.collection.budgetRoot,'budget.json'),budgetBytes=fs.readFileSync(budgetFile),budget=api.FileCollectionBudget.open(p.collection.budgetRoot);assert.deepEqual(budget.snapshot(),JSON.parse(budgetBytes));assert.deepEqual(fs.readFileSync(budgetFile),budgetBytes);
 collectionRows.push({root:relative,fullStateEqual:true,bytesUnchanged:true,attempts:budget.snapshot().attempts.length,liability:budget.liability()});
 const policyFile=path.join(p.series.root,'policy.json'),fallback=path.join(dir,'evolver.json'),pf=fs.existsSync(policyFile)?policyFile:fallback,policyBytes=fs.readFileSync(pf),expected=JSON.parse(policyBytes),e=new api.PolicyEvolver({goalEvidence:provider,...c.deploymentPorts(),persistPath:pf},p.programs.baseline.policy);
 assert.equal(e.getCurrentPolicy().id,expected.currentPolicy.id);assert.equal(e.getStatus().stablePolicy.id,expected.stablePolicy.id);assert.deepEqual(e.goalEvidenceHistory(),expected.goalAudits);assert.deepEqual(fs.readFileSync(pf),policyBytes);
}
const faults=JSON.parse(fs.readFileSync(base+'phase3-batch46/native-faults-v1/results.json'));
for(const f of faults.results){const file=path.join(f.root,'budget.json'),bytes=fs.readFileSync(file),budget=api.FileCollectionBudget.open(f.root);assert.deepEqual(budget.snapshot(),JSON.parse(bytes));assert.deepEqual(budget.liability(),f.liability);assert.throws(()=>budget.claimLaunch(f.name));assert.deepEqual(fs.readFileSync(file),bytes);collectionRows.push({root:f.name,fullStateEqual:true,bytesUnchanged:true,attempts:1,liability:budget.liability()});}
`;
assert.ok(replay.includes('assert.equal(rows.length,168)'));replay=replay.replace('assert.equal(rows.length,168)',extra+'\nassert.equal(rows.length,179)').replace('4522','4566').replace('assert.equal(releases.length,19)','assert.equal(releases.length,22)').replace('releases,rows,seriesRows,passed:true','releases,rows,seriesRows,collectionRows,passed:true');
fs.writeFileSync('.verifier-tmp/replay-collection-budget-batch46.mjs',replay,{flag:'wx'});
let related=fs.readFileSync('.verifier-tmp/related-finite-series-batch45.mjs','utf8').replaceAll('phase3-batch45','phase3-batch46').replace("'verify-file-finite-goal-evidence.mjs'","'verify-file-finite-goal-evidence.mjs','verify-file-finite-continuation.mjs'");
fs.writeFileSync('.verifier-tmp/related-collection-budget-batch46.mjs',related,{flag:'wx'});console.log(JSON.stringify({prepared:true}));
