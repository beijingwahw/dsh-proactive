import fs from 'node:fs';import assert from 'node:assert/strict';
let replay=fs.readFileSync('.verifier-tmp/replay-finite-release-batch42.mjs','utf8').replace("./evidence-upgrade-batch51/dist/index.mjs","./evidence-upgrade-batch53/dist/index.mjs");
replay=replay.replace("['FileFiniteReleaseController','compileFileFiniteProgram','recoverAbandonedFileFiniteLease','validateFileFiniteProgram']","['FILE_FINITE_SUITE_METRIC','FileFiniteGoalEvidenceProvider']");
const extra=`
for(const name of ['native-pilot-v2','native-envelope-v1']){
 const dir=path.resolve(base,'phase3-batch44',name),p=JSON.parse(fs.readFileSync(path.join(dir,'plan.json'))),releaseDir=path.join(dir,'release'),file=path.join(releaseDir,'release.json'),bytes=fs.readFileSync(file),saved=JSON.parse(bytes);
 replay(path.join(dir,'source'));
 const c=new api.FileFiniteReleaseController({root:releaseDir,programs:Object.values(p.programs),initialPolicyId:saved.initialPolicyId,limits:saved.limits,actionDraw:()=>{throw Error('restore drew entropy');}});
 assert.deepEqual(c.snapshot(),saved);for(const run of saved.runs){const s=await c.withRun(run.id,d=>d.snapshot()),child=path.join(releaseDir,'run-'+hash(JSON.stringify(run.id)));assert.deepEqual(s,JSON.parse(fs.readFileSync(path.join(child,'state.json'))));replay(child);}
 assert.deepEqual(fs.readFileSync(file),bytes);releases.push({root:name,runs:saved.runs.length,fullStateEqual:true,bytesUnchanged:true});
}
const native=path.resolve(base,'phase3-batch44/native-envelope-v1'),plan=JSON.parse(fs.readFileSync(path.join(native,'plan.json'))),verdict=JSON.parse(fs.readFileSync(path.join(native,'verdict.json'))),provider=new api.FileFiniteGoalEvidenceProvider({admission:native,promotion:native+'-promotion'});
assert.deepEqual(provider.evaluate(plan.programs.candidate.policy,plan.programs.baseline.policy,'admission'),verdict);
`;
assert.ok(replay.includes('assert.equal(rows.length,137)'));replay=replay.replace('assert.equal(rows.length,137)',extra+'\nassert.equal(rows.length,143)').replace('4398','4422').replace('assert.equal(releases.length,12)','assert.equal(releases.length,14)');
fs.writeFileSync('.verifier-tmp/replay-finite-goal-batch44.mjs',replay,{flag:'wx'});
let related=fs.readFileSync('.verifier-tmp/related-finite-release-batch42.mjs','utf8').replaceAll('phase3-batch42','phase3-batch44');
related=related.replace("'verify-file-finite-controls.mjs'","'verify-file-finite-controls.mjs','verify-process-tree-cost.mjs'");
fs.writeFileSync('.verifier-tmp/related-finite-goal-batch44.mjs',related,{flag:'wx'});
