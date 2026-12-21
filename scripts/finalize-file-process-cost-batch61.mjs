import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';
const root=path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch61'),read=n=>JSON.parse(fs.readFileSync(path.join(root,n))),hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const write=(name,value)=>fs.writeFileSync(path.join(root,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'}),count=v=>Array.isArray(v)?v.length:typeof v==='number'?v:0;
const checks={};for(const name of ['source-v6','built-node22-v2','built-node24-v2']){const r=read(name+'.json');assert.ok(r.passed&&r.results.length===11&&r.results.every(x=>x.passed));checks[name]=r.results.length;}
assert.deepEqual(read('built-node22-v2.json'),read('built-node24-v2.json'));
const before=read('before.json');assert.ok(!before.passed&&before.results.length===8&&before.results.every(r=>!r.passed));
const related=read('related-summary.json');assert.ok(related.passed&&related.results.every(r=>r.status===0&&r.passed));
const recoveries=[];for(const name of ['historical-recovery','generation-recovery','nonexecution-recovery','delivery-recovery','batch-recovery','lifecycle-recovery','envelope-recovery','new-recovery']){
 const a=read(name+'-node22.json'),b=read(name+'-node24.json');assert.ok(a.passed&&b.passed);delete a.node;delete b.node;assert.deepEqual(a,b);
 recoveries.push({name,states:count(a.states??a.runs),records:a.records,releases:count(a.releases),passed:true});
}
const baseline=read('baseline.json').files,changed=Object.keys(baseline).filter(f=>!fs.existsSync(f)||hash(f)!==baseline[f]);
const expected=['dist/index.d.mts','dist/index.mjs','scripts/verify-all.mjs','src/runtime/file-change-domain.ts','src/runtime/file-finite-binding.ts','src/runtime/file-finite-evidence.ts','src/runtime/file-finite-goal-evidence.ts','src/runtime/file-finite-policy.ts','src/runtime/file-finite-release.ts','src/runtime/finite-evidence-audit/file-finite-control-audit.mjs','src/runtime/finite-evidence-audit/file-finite-reference.mjs'];
assert.deepEqual(changed.sort(),expected.sort());for(const f of changed)assert.equal(hash(path.join('.verifier-tmp/evidence-upgrade-batch63',f)),baseline[f]);
const registry=JSON.parse(execFileSync(process.execPath,['scripts/verify-all.mjs','--list'],{encoding:'utf8',maxBuffer:2**20}));assert.equal(registry.status,'PASS');assert.equal(registry.scriptCount,316);
let links=0;for(const file of ['docs/file-finite-process-cost.md',path.join(root,'README.md')])for(const [,target]of fs.readFileSync(file,'utf8').matchAll(/\]\(([^)]+)\)/g)){if(/^https?:/.test(target)||target.endsWith('validation-summary.json'))continue;assert.ok(fs.existsSync(path.resolve(path.dirname(file),target)));links++;}
const added=['src/runtime/file-finite-process-cost.ts','src/runtime/finite-evidence-audit/file-process-cost-audit.mjs','scripts/verify-file-finite-process-cost.mjs','scripts/replay-file-process-cost-batch61.mjs'];
const report={version:'file-process-cost-validation.v1',status:'branch-forecast-original-receipt-and-recovery-verified',checks,relatedScripts:related.results.length,relatedChecks:related.results.reduce((n,r)=>n+r.checks,0),
 recoveries,recoveryPerRuntime:{states:recoveries.reduce((n,r)=>n+r.states,0),records:recoveries.reduce((n,r)=>n+r.records,0),releases:recoveries.reduce((n,r)=>n+r.releases,0)},
 builtChecksExactlyEqualAcrossRuntimes:true,exportsUnchanged:read('new-recovery-node24.json').exportsUnchanged,oldReaderRejectsV6:true,
 typecheckPassed:true,esmAndDeclarationsBuilt:true,registryCount:registry.scriptCount,fullVerifierRegistryExecuted:false,
 existingFilesChanged:changed,newImplementationAndCheckFiles:added,codeDigests:Object.fromEntries([...changed,...added].map(f=>[f,hash(f)])),backup:'.verifier-tmp/evidence-upgrade-batch63',checkedLocalLinks:links,
 costProfileSource:'declared host estimates; evidence references are not automatically authenticated measurements',costProfileScope:'pair-processing-excluding-domain-tariff',
 actualFilesExecuted:true,nativePerformanceMeasured:false,fullSystemCostsMeasured:false,llmCalls:0,policyPromoted:false,learningGainClaimed:false,
 limitations:['No effective-cache arm yet','No temporal cost fitting or calibration interval','No new v6 promotion experiment','Legacy rollback must retain a v6 reader for existing v6 runs']};
write('validation-summary.json',report);write('progress.json',{version:'file-process-cost-progress.v1',stage:'batch-complete',overallResearchGoalComplete:false,next:['Implement a revision-bound effective cache in the existing domain','Fit and test cost predictions on later actual process measurements','Compare coherent consultation value and independent controls under matched total budgets']});
console.log(JSON.stringify({checks,relatedChecks:report.relatedChecks,recoveryPerRuntime:report.recoveryPerRuntime,exportsUnchanged:report.exportsUnchanged,complete:true}));
