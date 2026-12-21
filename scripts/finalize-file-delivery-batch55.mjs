import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
const root='benchmarks/proactive/evidence-upgrade/phase3-batch55',read=p=>JSON.parse(fs.readFileSync(p)),hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
for(const name of ['validation-summary.json','progress.json'])assert.ok(!fs.existsSync(`${root}/${name}`));
const baseline=read('.verifier-tmp/evidence-upgrade-batch59/baseline.json'),changed=baseline.filter(f=>hash(f.file)!==f.sha256).map(f=>f.file).sort();assert.equal(baseline.length,225);
assert.deepEqual(changed,['src/runtime/counterfactual-decision-ledger.ts','src/runtime/file-change-domain.ts','src/runtime/file-finite-release.ts','scripts/verify-all.mjs','dist/index.mjs','dist/index.d.mts'].sort());
const source=read(`${root}/after-source-v4.json`),built=read(`${root}/after-built-node22-v2.json`);assert.deepEqual(source,built);assert.ok(source.passed&&source.results.every(r=>r.passed));assert.equal(source.results.length,11);
assert.match(read(`${root}/before.json`).results[0].error,/0 !== 12/);assert.equal(read(`${root}/cost-integrity-source.json`).passed,true);
const related=read(`${root}/related-summary.json`);assert.ok(related.passed&&related.results.every(r=>r.passed));assert.equal(related.results.reduce((n,r)=>n+r.checks,0),195);
const strip=r=>{const {node,...rest}=r;return rest;},recovered={};
for(const kind of ['historical','generation','nonexecution','delivery','consumer']){
 const a=read(`${root}/${kind}-recovery-node22.json`),b=read(`${root}/${kind}-recovery-node24${kind==='delivery'?'-final':''}.json`);assert.equal(a.passed,true);assert.deepEqual(strip(a),strip(b));recovered[kind]=a;
}
assert.equal(recovered.historical.newExports,1270);assert.equal(recovered.delivery.states.length,114);assert.equal(recovered.delivery.records,487);assert.equal(recovered.delivery.releases.length,23);assert.equal(recovered.consumer.rows.length,5);
const recovery={states:recovered.historical.states+recovered.generation.states+recovered.nonexecution.states.length+recovered.delivery.states.length,
 records:recovered.historical.records+recovered.generation.records+recovered.nonexecution.records+recovered.delivery.records,
 releases:recovered.historical.releases.length+recovered.generation.releases+recovered.nonexecution.releases+recovered.delivery.releases.length,
 newQueuedEvents:recovered.delivery.queued,newAcknowledgedEvents:recovered.delivery.acknowledged,goalGatedConsumers:recovered.consumer.rows.length,consumerBusinessEvents:10,
 numericallyEqualAcrossNode22And24:true,fullStateEqual:true,originalBytesUnchanged:true};
assert.equal(recovery.states,408);assert.equal(recovery.records,5513);assert.equal(recovery.releases,97);
const tsc=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','--noEmit'],{encoding:'utf8',timeout:120000});assert.equal(tsc.status,0,tsc.stdout+tsc.stderr);
const registry=fs.readdirSync('scripts').filter(f=>/^verify-.*\.mjs$/.test(f)&&!['verify-all.mjs','verify-information-value-review.mjs'].includes(f)).length;assert.equal(registry,312);assert.ok(fs.readFileSync('scripts/verify-all.mjs','utf8').includes('expectedVerifierCount = 312'));
const docs=['docs/file-outcome-delivery.md',`${root}/README.md`];for(const file of docs){const body=fs.readFileSync(file,'utf8');assert.ok(!body.includes('\uFFFD'));for(const m of body.matchAll(/\]\(([^)]+)\)/g))if(!/^https?:|^#/.test(m[1]))assert.ok(fs.existsSync(path.resolve(path.dirname(file),m[1])),m[1]);}
const files=[...changed,...docs,'scripts/verify-file-outcome-delivery.mjs','scripts/replay-file-delivery-batch55.mjs','scripts/replay-file-delivery-consumers-batch55.mjs','scripts/finalize-file-delivery-batch55.mjs','.verifier-tmp/related-delivery-batch55.mjs','.verifier-tmp/recovery-delivery-batch55.mjs',...fs.readdirSync(root).filter(f=>f.endsWith('.json')).map(f=>`${root}/${f}`)];
const summary={version:'file-outcome-delivery-validation.v1',status:'operational-outcome-delivery-and-consumer-recovery-verified',sourceChecks:11,builtNode22Checks:11,relatedChecks:195,typecheck:true,esmDtsBuild:true,runtimeExports:1270,verifierRegistry:registry,fullRegistryExecuted:false,recovery,
 actualEntry:'FileFiniteReleaseController explicit future-run outbox -> durable synchronous consumer -> domain acknowledgement',
 guarantees:{originalDecisionAndExecutedVersion:true,displayTrimmingDoesNotDropPendingDelivery:true,unknownThenResolvedWithoutActionReplay:true,consumerReplayDeduplicatedInTest:true,toolCompletionCannotPromoteGoalPolicy:true,sourceCompilationRequiresDeliveryClosure:true},
 limits:{deliveryEnabledByDefault:false,arbitraryConsumerDurabilityProved:false,arbitraryExactlyOnce:false,fullSystemCostsMeasured:false,newNativeUtilityTrial:false,fullLearningProcessImprovementEstablished:false},
 changedProductionFiles:changed,files:files.map(file=>({file,sha256:hash(file)})),activeGoalComplete:false};
fs.writeFileSync(`${root}/validation-summary.json`,JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
fs.writeFileSync(`${root}/progress.json`,JSON.stringify({status:summary.status,activeGoalComplete:false,next:['Integrate metered durable consumers into independently budgeted learning-process runs before source compilation.','Close outer launcher and final certification cost accounting, then compare learning, frozen, reset, shuffled, static and cache under identical temporal task streams.','Retain negative results and admit scoped candidates only through independent held-out goal and cost evidence.'],rollback:'Stop new outbox-enabled runs and consumers. Keep a compatible reader; preserve pending events, acknowledgement anchors, consumer effects, original operations and costs. Backup .verifier-tmp/evidence-upgrade-batch59.'},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:summary.status,sourceChecks:11,builtNode22Checks:11,relatedChecks:195,recovery,changed,activeGoalComplete:false}));
