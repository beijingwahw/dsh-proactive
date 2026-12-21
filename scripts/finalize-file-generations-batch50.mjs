import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
const root='benchmarks/proactive/evidence-upgrade/phase3-batch50',read=p=>JSON.parse(fs.readFileSync(p)),hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
for(const name of ['validation-summary.json','progress.json'])assert.ok(!fs.existsSync(`${root}/${name}`));
const baseline=read('.verifier-tmp/evidence-upgrade-batch57/baseline.json'),changed=baseline.filter(f=>hash(f.file)!==f.sha256).map(f=>f.file).sort();
assert.equal(baseline.length,224);assert.deepEqual(changed,['dist/index.d.mts','dist/index.mjs','scripts/verify-all.mjs','src/index.ts','src/runtime/file-finite-release.ts'].sort());
const source=read(`${root}/after-source-v3.json`),built=read(`${root}/after-built-node22-v3.json`);assert.deepEqual(source,built);assert.equal(source.results.length,14);assert.ok(source.results.every(r=>r.passed));
assert.ok(read(`${root}/before-semantic.json`).results.every(r=>!r.passed));assert.ok(read(`${root}/before-registration-counterexample.json`).results[0].error.includes('appendProgram is not a function'));
const withoutNode=r=>{const {node,...rest}=r;return rest;};
const old=read(`${root}/historical-recovery-node22.json`),fresh=read(`${root}/generation-recovery-node22.json`);
assert.deepEqual(withoutNode(old),withoutNode(read(`${root}/historical-recovery-node24.json`)));assert.equal(old.states,222);assert.equal(old.records,4738);assert.equal(old.newExports,1270);
assert.deepEqual(withoutNode(fresh),withoutNode(read(`${root}/generation-recovery-node24.json`)));assert.equal(fresh.passed,true);
const related=read(`${root}/related-summary.json`);assert.ok(related.passed&&related.results.every(r=>r.passed));
assert.deepEqual(read(`${root}/native-preflight-node22.json`),read(`${root}/native-preflight-node24.json`));
const failed=read(`${root}/native-start-failure-audit.json`);assert.equal(failed.passed,true);assert.equal(failed.automaticRetryAuthorized,false);assert.equal(failed.costs.collector.cost,2.3306073);assert.equal(failed.liability.credits,35.3306073);
const tsc=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','--noEmit'],{encoding:'utf8',timeout:120000});assert.equal(tsc.status,0,tsc.stdout+tsc.stderr);
const registry=fs.readdirSync('scripts').filter(f=>/^verify-.*\.mjs$/.test(f)&&!['verify-all.mjs','verify-information-value-review.mjs'].includes(f)).length;assert.equal(registry,310);assert.ok(fs.readFileSync('scripts/verify-all.mjs','utf8').includes('expectedVerifierCount = 310'));
const docs=['docs/file-finite-generations.md',`${root}/README.md`];for(const file of docs){const body=fs.readFileSync(file,'utf8');assert.ok(!body.includes('\uFFFD'));for(const m of body.matchAll(/\]\(([^)]+)\)/g))if(!/^https?:|^#/.test(m[1]))assert.ok(fs.existsSync(path.resolve(path.dirname(file),m[1])),m[1]);}
const files=[...changed,'scripts/verify-file-finite-generations.mjs','scripts/lib/finite-generation-reference.mjs','scripts/run-file-generation-native.mjs','scripts/finalize-file-generations-batch50.mjs',...docs,
 '.verifier-tmp/replay-generations-batch50.mjs','.verifier-tmp/replay-failed-collection-batch48.mjs','.verifier-tmp/related-generations-batch50.mjs','.verifier-tmp/inspect-generation-start-failure.mjs',
 ...fs.readdirSync(root).filter(f=>f.endsWith('.json')).map(f=>`${root}/${f}`)];
const summary={version:'file-finite-generations-validation.v1',status:'code-and-recovery-verified-native-collection-incomplete',sourceChecks:14,builtNode22Checks:14,typecheck:true,esmDtsBuild:true,
 verifierRegistry:registry,fullRegistryExecuted:false,runtimeExports:1270,relatedChecks:related.results.reduce((n,r)=>n+r.checks,0),
 recovery:{oldStates:old.states,newStates:fresh.states,states:old.states+fresh.states,records:old.records+fresh.records,releases:old.releases.length+fresh.releases,additions:fresh.additions,numericallyEqualAcrossRuntimes:true,fullStateEqual:true,originalBytesUnchanged:true},
 native:{status:'failed-before-business-state',measuredProcessCost:failed.costs.collector.cost,liability:failed.liability,businessCostsClosed:false,retryAuthorized:false,policyImprovementEstablished:false},
 changedProductionFiles:changed,files:files.map(file=>({file,sha256:hash(file)}))};
fs.writeFileSync(`${root}/validation-summary.json`,JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
fs.writeFileSync(`${root}/progress.json`,JSON.stringify({status:summary.status,activeGoalComplete:false,productionImprovementEstablished:false,
 next:['Prove and reconcile failed construction before any business execution without erasing original process expense.',
 'Complete the fixed native generation trial under the continuing collection budget; no automatic replay of uncertain effects.',
 'Bind dynamic generations to durable cost ownership and eventual delivery; compare the full learning process against frozen, reset, shuffled, cache and static controls.'],
 rollback:'Stop new additions and dispatch. Preserve all added programs, source facts, effects, journals and budget reservations. Old runtime cannot dispatch states containing additions; keep a compatible reader. Code backup: .verifier-tmp/evidence-upgrade-batch57.'},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:summary.status,checks:14,relatedChecks:summary.relatedChecks,recovery:summary.recovery,native:summary.native,changed}));
