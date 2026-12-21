import fs from 'node:fs';import assert from 'node:assert/strict';
let replay=fs.readFileSync('.verifier-tmp/replay-finite-goal-batch44.mjs','utf8').replace('./evidence-upgrade-batch53/dist/index.mjs','./evidence-upgrade-batch54/dist/index.mjs');
replay=replay.replace("assert.deepEqual(added,['FILE_FINITE_SUITE_METRIC','FileFiniteGoalEvidenceProvider'])","assert.deepEqual(added,[])");
const extra=`
const seriesRows=[];
for(const relative of ['fixtures-source-complete/01','fixtures-source-complete/15','fixtures-built-node22/01','fixtures-built-node22/15','native-admission-v1']){
 const dir=path.resolve(base,'phase3-batch45',relative),p=JSON.parse(fs.readFileSync(path.join(dir,'plan.json'))),releaseDir=p.series.releaseRoot,file=path.join(releaseDir,'release.json'),bytes=fs.readFileSync(file),saved=JSON.parse(bytes);
 const c=new api.FileFiniteReleaseController({root:releaseDir,programs:Object.values(p.programs),initialPolicyId:saved.initialPolicyId,limits:saved.limits,actionDraw:()=>{throw Error('restore consumed entropy');}});
 assert.deepEqual(c.snapshot(),saved);
 for(const run of saved.runs){const child=path.join(releaseDir,'run-'+hash(JSON.stringify(run.id))),state=await c.withRun(run.id,d=>d.snapshot());assert.deepEqual(state,JSON.parse(fs.readFileSync(path.join(child,'state.json'))));replay(child);}
 assert.deepEqual(fs.readFileSync(file),bytes);releases.push({root:relative,runs:saved.runs.length,fullStateEqual:true,bytesUnchanged:true});
 if(relative==='native-admission-v1')replay(p.programs.baseline.source.root);
 const ledgerFile=path.join(p.series.root,'costs.json'),ledgerBytes=fs.readFileSync(ledgerFile),ledger=JSON.parse(ledgerBytes),last=ledger.entries.at(-1);
 const provider=new api.FileFiniteGoalEvidenceProvider({admission:dir,promotion:last.root},{now:()=>last.receipt.at});
 for(const e of ledger.entries)assert.equal(provider.revalidate(e.receipt.verdict,p.programs.candidate.policy,p.programs.baseline.policy),true);
 assert.deepEqual(fs.readFileSync(ledgerFile),ledgerBytes);
 seriesRows.push({root:relative,entries:ledger.entries.length,actual:ledger.entries.map(e=>e.actual),verdicts:ledger.entries.map(e=>e.receipt.verdict),fullStateEqual:true,bytesUnchanged:true});
 const policyFile=path.join(p.series.root,'policy.json'),fixturePolicy=path.join(dir,'evolver.json'),activeFile=fs.existsSync(policyFile)?policyFile:fs.existsSync(fixturePolicy)?fixturePolicy:null;
 if(activeFile){const policyBytes=fs.readFileSync(activeFile),e=new api.PolicyEvolver({goalEvidence:provider,...c.deploymentPorts(),persistPath:activeFile},p.programs.baseline.policy);assert.equal(e.getStatus().stablePolicy.id,'candidate');assert.equal(e.getCurrentPolicy().id,'candidate');assert.deepEqual(e.goalEvidenceHistory(),JSON.parse(policyBytes).goalAudits);assert.deepEqual(fs.readFileSync(activeFile),policyBytes);}
}
`;
assert.ok(replay.includes('assert.equal(rows.length,143)'));replay=replay.replace('assert.equal(rows.length,143)',extra+'\nassert.equal(rows.length,168)').replace('4422','4522').replace('assert.equal(releases.length,14)','assert.equal(releases.length,19)');
replay=replay.replace('releases,rows,passed:true','releases,rows,seriesRows,passed:true');
fs.writeFileSync('.verifier-tmp/replay-finite-series-batch45.mjs',replay,{flag:'wx'});
let related=fs.readFileSync('.verifier-tmp/related-finite-goal-batch44.mjs','utf8').replaceAll('phase3-batch44','phase3-batch45');
related=related.replace("'verify-process-tree-cost.mjs'","'verify-process-tree-cost.mjs','verify-file-finite-release.mjs','verify-file-finite-goal-evidence.mjs'");
fs.writeFileSync('.verifier-tmp/related-finite-series-batch45.mjs',related,{flag:'wx'});
console.log(JSON.stringify({recoveryPrepared:true,relatedPrepared:true}));
