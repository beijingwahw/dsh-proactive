import fs from 'node:fs';import assert from 'node:assert/strict';
let replay=fs.readFileSync('.verifier-tmp/replay-collection-budget-batch46.mjs','utf8').replace('./evidence-upgrade-batch55/dist/index.mjs','./evidence-upgrade-batch56/dist/index.mjs').replace("assert.deepEqual(added,['FileCollectionBudget'])",'assert.deepEqual(added,[])');
const extra=`
const failureRows=[];
const newRoots=['fixtures-source-final','fixtures-built-node22'].flatMap(parent=>Array.from({length:10},(_,i)=>parent+'/'+i+'/suite')).concat('native-failed-complete-v1');
for(const relative of newRoots){
 const dir=path.resolve(base,'phase3-batch48',relative),p=JSON.parse(fs.readFileSync(path.join(dir,'plan.json'))),releaseDir=p.series.releaseRoot,file=path.join(releaseDir,'release.json'),bytes=fs.readFileSync(file),saved=JSON.parse(bytes);
 const c=new api.FileFiniteReleaseController({root:releaseDir,programs:Object.values(p.programs),initialPolicyId:saved.initialPolicyId,limits:saved.limits,actionDraw:()=>{throw Error('restore consumed entropy');}});assert.deepEqual(c.snapshot(),saved);
 for(const run of saved.runs){const child=path.join(releaseDir,'run-'+hash(JSON.stringify(run.id))),state=await c.withRun(run.id,d=>d.snapshot());assert.deepEqual(state,JSON.parse(fs.readFileSync(path.join(child,'state.json'))));replay(child);}
 assert.deepEqual(fs.readFileSync(file),bytes);releases.push({root:'batch48/'+relative,runs:saved.runs.length,fullStateEqual:true,bytesUnchanged:true});
 if(relative==='native-failed-complete-v1')replay(p.programs.baseline.source.root);
 const costFile=path.join(p.series.root,'costs.json'),costBytes=fs.readFileSync(costFile),cost=JSON.parse(costBytes),entry=cost.entries[0],provider=new api.FileFiniteGoalEvidenceProvider({admission:dir,promotion:dir},{now:()=>entry.receipt?.at??260000});
 if(entry.receipt){assert.equal(entry.receipt.verdict.status,'rejected');assert.equal(provider.revalidate(entry.receipt.verdict,p.programs.candidate.policy,p.programs.baseline.policy),true);}
 assert.deepEqual(fs.readFileSync(costFile),costBytes);
 const budgetFile=path.join(p.collection.budgetRoot,'budget.json'),budgetBytes=fs.readFileSync(budgetFile),budget=api.FileCollectionBudget.open(p.collection.budgetRoot);assert.deepEqual(budget.snapshot(),JSON.parse(budgetBytes));assert.deepEqual(fs.readFileSync(budgetFile),budgetBytes);assert.throws(()=>budget.claimLaunch(p.collection.attemptId));
 collectionRows.push({root:'batch48/'+relative,fullStateEqual:true,bytesUnchanged:true,attempts:budget.snapshot().attempts.length,liability:budget.liability()});
 const policyFile=path.join(p.series.root,'policy.json');if(fs.existsSync(policyFile)){const policyBytes=fs.readFileSync(policyFile),expected=JSON.parse(policyBytes),e=new api.PolicyEvolver({goalEvidence:provider,...c.deploymentPorts(),persistPath:policyFile},p.programs.baseline.policy);assert.equal(e.getStatus().stablePolicy.id,'baseline');assert.deepEqual(e.goalEvidenceHistory(),expected.goalAudits);assert.deepEqual(fs.readFileSync(policyFile),policyBytes);}
 failureRows.push({root:relative,status:entry.status,fullStateEqual:true,bytesUnchanged:true});
}
`;
assert.ok(replay.includes('assert.equal(rows.length,179)'));replay=replay.replace('assert.equal(rows.length,179)',extra+'\nassert.equal(rows.length,222)').replace('4566','4738').replace('assert.equal(releases.length,22)','assert.equal(releases.length,43)').replace('seriesRows,collectionRows,passed:true','seriesRows,collectionRows,failureRows,passed:true');
fs.writeFileSync('.verifier-tmp/replay-failed-collection-batch48.mjs',replay,{flag:'wx'});
let related=fs.readFileSync('.verifier-tmp/related-collection-budget-batch46.mjs','utf8').replaceAll('phase3-batch46','phase3-batch48').replace("'verify-file-finite-continuation.mjs'","'verify-file-finite-continuation.mjs','verify-file-collection-budget.mjs','verify-file-budgeted-evidence.mjs'");
fs.writeFileSync('.verifier-tmp/related-failed-collection-batch48.mjs',related,{flag:'wx'});console.log(JSON.stringify({prepared:true}));
