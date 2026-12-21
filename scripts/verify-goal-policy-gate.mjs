// node --import tsx scripts/verify-goal-policy-gate.mjs
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const {PolicyEvolver: RealPolicyEvolver,goalPolicyFingerprint}=process.argv.includes('--dist')
  ? await import('../dist/index.mjs')
  : {...await import('../src/policy/policy-evolver.ts'),...await import('../src/policy/goal-evidence.ts')};
class PolicyEvolver extends RealPolicyEvolver {constructor(options){let actual='policy-baseline';super({...options,onDeploy:p=>{options?.onDeploy?.(p);actual=p.id;},deploymentState:options?.deploymentState??(()=>({id:actual,confirmed:true}))});}}
const results=[];async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
const metric={id:'test-fixed-goal.v1',unit:'test-credit',aggregation:'sum-per-fixed-suite',negativeValue:'measured costs exceed verified benefits'};
// Test-only verifier double. Actual file evidence is covered by its independent
// verifier integration suite; these rows are NOT empirical policy advantage.
function provider(state){return {metric,evaluate(candidate,baseline,phase){const status=state[phase]??'unidentifiable';return {evidenceId:`${phase}-${state.id??'test'}`,phase,status,candidateFingerprint:goalPolicyFingerprint(candidate),baselineFingerprint:goalPolicyFingerprint(baseline),metric,scope:'fixed-task-suite',evidenceDigest:'a'.repeat(64),reason:'test-only lifecycle evidence',window:{start:state.start??Date.now(),end:Date.now()},decisionIds:status==='unidentifiable'?[]:[`${phase}/one`,`${phase}/two`],budgetVerified:status!=='unidentifiable',...(status==='unidentifiable'?{}:{comparison:{candidate:status==='accepted'?20:-10,baseline:0,difference:status==='accepted'?20:-10,minimum:1}})};},revalidate(){return state.valid!==false;}};}
const candidate=e=>({...e.getCurrentPolicy(),id:'goal-candidate',version:2,origin:'manual'});
await check('goal-gated deployment cannot claim activation without an authoritative actuator query',async()=>{const e=new RealPolicyEvolver({goalEvidence:provider({admission:'accepted'})});await assert.rejects(e.deployPolicy(candidate(e)));assert.notEqual(e.getCurrentPolicy().id,'goal-candidate');});
await check('unidentifiable goal evidence blocks deployment before the actuator runs',async()=>{let calls=0;const e=new PolicyEvolver({requireOutcomeProvenance:true,goalEvidence:provider({}),onDeploy:()=>calls++}),old=e.getCurrentPolicy();await assert.rejects(e.deployPolicy(candidate(e)));assert.equal(calls,0);assert.deepEqual(e.getCurrentPolicy(),old);assert.equal(e.goalEvidenceHistory()[0].verdict.status,'unidentifiable');});
await check('a changed policy cannot consume another candidate fingerprint',async()=>{const p=provider({admission:'accepted'}),evaluate=p.evaluate;p.evaluate=(c,b,phase)=>({...evaluate(c,b,phase),candidateFingerprint:'f'.repeat(64)});const e=new PolicyEvolver({goalEvidence:p});await assert.rejects(e.deployPolicy(candidate(e)));assert.equal(e.getStatus().canary,undefined);});
await check('tool completion and admission evidence cannot promote a policy without a new goal holdout',async()=>{const state={admission:'accepted'},e=new PolicyEvolver({requireOutcomeProvenance:true,goalEvidence:provider(state)});await e.deployPolicy(candidate(e));assert.equal(typeof e.promoteWithGoalEvidence,'function');const r=e.promoteWithGoalEvidence();assert.equal(r.status,'active');assert.notEqual(e.getStatus().stablePolicy.id,'goal-candidate');state.promotion='accepted';state.start=e.getStatus().canary.deployedAt;assert.equal(e.promoteWithGoalEvidence().status,'promoted');assert.equal(e.getStatus().stablePolicy.id,'goal-candidate');});
await check('goal holdout degradation rolls back through the actual deployment callback',async()=>{const state={admission:'accepted',promotion:'rejected'},actual=[];const e=new PolicyEvolver({requireOutcomeProvenance:true,goalEvidence:provider(state),onDeploy:p=>actual.push(p.id)}),base=e.getCurrentPolicy().id;await e.deployPolicy(candidate(e));assert.equal(typeof e.promoteWithGoalEvidence,'function');state.start=e.getStatus().canary.deployedAt;assert.equal(e.promoteWithGoalEvidence().status,'rolled-back');assert.equal(actual.at(-1),base);assert.equal(e.getCurrentPolicy().id,base);});
await check('promotion may not recycle admission decisions or predeployment measurements',async()=>{const state={admission:'accepted',promotion:'accepted'},p=provider(state),evaluate=p.evaluate;p.evaluate=(c,b,phase)=>{const v=evaluate(c,b,phase);if(phase==='promotion')v.decisionIds=['admission/one','new'];return v;};const e=new PolicyEvolver({goalEvidence:p});await e.deployPolicy(candidate(e));assert.equal(typeof e.promoteWithGoalEvidence,'function');assert.throws(()=>e.promoteWithGoalEvidence());assert.equal(e.getStatus().canary.status,'active');});
await check('restart revalidates accepted evidence and refuses removing the required verifier',async()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'goal-gate-'));try{const persistPath=path.join(dir,'policy.json'),state={admission:'accepted'},p=provider(state),e=new PolicyEvolver({persistPath,requireOutcomeProvenance:true,goalEvidence:p});await e.deployPolicy(candidate(e));assert.throws(()=>new PolicyEvolver({persistPath}));state.valid=false;assert.throws(()=>new PolicyEvolver({persistPath,goalEvidence:p}));state.valid=true;const restored=new PolicyEvolver({persistPath,goalEvidence:p});assert.equal(restored.getCurrentPolicy().id,'goal-candidate');assert.deepEqual(restored.goalEvidenceHistory(),e.goalEvidenceHistory());}finally{assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(dir,{recursive:true,force:true});}});
await check('admission alone cannot authorize a forged stable policy during recovery',async()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'goal-stable-'));try{const persistPath=path.join(dir,'p.json'),p=provider({admission:'accepted'}),e=new PolicyEvolver({persistPath,goalEvidence:p});await e.deployPolicy(candidate(e));const s=JSON.parse(fs.readFileSync(persistPath));s.stablePolicy=s.currentPolicy;fs.writeFileSync(persistPath,JSON.stringify(s));assert.throws(()=>new PolicyEvolver({persistPath,goalEvidence:p}));}finally{assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(dir,{recursive:true,force:true});}});
await check('a callback that throws after changing the actuator must actually restore the baseline',async()=>{let actual='policy-baseline';const e=new PolicyEvolver({goalEvidence:provider({admission:'accepted'}),onDeploy:p=>{actual=p.id;if(p.id==='goal-candidate')throw new Error('after effect');},deploymentState:()=>({id:actual,confirmed:true})});const base=e.getCurrentPolicy().id;await assert.rejects(e.deployPolicy(candidate(e)));assert.equal(actual,base);assert.equal(e.getCurrentPolicy().id,base);});
await check('failed compensation stays unresolved until the real actuator confirms rollback',async()=>{let actual='policy-baseline',repair=false;const e=new PolicyEvolver({goalEvidence:provider({admission:'accepted'}),onDeploy:p=>{if(p.id==='goal-candidate'){actual=p.id;throw new Error('after effect');}if(!repair)throw new Error('rollback unavailable');actual=p.id;},deploymentState:()=>({id:actual,confirmed:true})});const base=e.getCurrentPolicy().id;await assert.rejects(e.deployPolicy(candidate(e)));assert.equal(e.getStatus().canary.status,'rollback-failed');assert.equal(actual,'goal-candidate');await assert.rejects(e.deployPolicy({...candidate(e),id:'another'}));repair=true;assert.equal(e.retryFailedRollback().status,'rolled-back');assert.equal(actual,base);});
// These are boundary faults in host adapters. Verify the selected policy,
// the actuator and admitted audit rows, not just the thrown exception.
for(const [name,comparison] of [
  ['tie with a positive rounding residue',{candidate:-2,baseline:-2,difference:1e-9,minimum:0}],
  ['gain exactly at the minimum',{candidate:2,baseline:1,difference:1+1e-9,minimum:1}],
  ['loss reported as a small gain',{candidate:-1e-9,baseline:0,difference:1e-9,minimum:0}],
]){
  await check('admission recomputes '+name,async()=>{
    const p=provider({admission:'accepted'}),original=p.evaluate;
    p.evaluate=(...args)=>({...original(...args),comparison});
    let effects=0;
    const e=new PolicyEvolver({goalEvidence:p,onDeploy:()=>effects++});
    await assert.rejects(e.deployPolicy(candidate(e)));
    assert.equal(effects,0);assert.equal(e.getCurrentPolicy().id,'policy-baseline');
    assert.equal(e.goalEvidenceHistory().length,0);
  });
}
await check('a real sub-nanounit gain is eligible under a zero minimum',async()=>{
  const p=provider({admission:'accepted'}),original=p.evaluate;
  p.evaluate=(...args)=>({...original(...args),comparison:{candidate:-1e-9,baseline:-2e-9,difference:1e-9,minimum:0}});
  const e=new PolicyEvolver({goalEvidence:p});await e.deployPolicy(candidate(e));
  assert.equal(e.getCurrentPolicy().id,'goal-candidate');assert.equal(e.getStatus().stablePolicy.id,'policy-baseline');
});
for(const [name,result] of [['pending confirmation',()=>Promise.resolve(false)],['structured negative',()=>({verified:false})]]){
  await check(name+' cannot graduate a canary',async()=>{
    const p=provider({admission:'accepted',promotion:'accepted'});
    const e=new PolicyEvolver({goalEvidence:p});await e.deployPolicy(candidate(e));
    p.revalidate=result;
    assert.throws(()=>e.promoteWithGoalEvidence());assert.equal(e.getStatus().canary.status,'active');
    assert.equal(e.getStatus().stablePolicy.id,'policy-baseline');assert.equal(e.goalEvidenceHistory().length,1);
  });
}
await check('restart requires synchronous positive revalidation before touching the actuator',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'goal-revalidation-'));
  try{
    const persistPath=path.join(dir,'policy.json'),p=provider({admission:'accepted'});
    const e=new PolicyEvolver({goalEvidence:p,persistPath});await e.deployPolicy(candidate(e));
    const snapshot=fs.readFileSync(persistPath);
    let effects=0;p.revalidate=()=>Promise.resolve(false);
    assert.throws(()=>new PolicyEvolver({goalEvidence:p,persistPath,onDeploy:()=>effects++}));
    assert.equal(effects,0);assert.deepEqual(fs.readFileSync(persistPath),snapshot);
    p.revalidate=()=>true;
    assert.equal(new PolicyEvolver({goalEvidence:p,persistPath}).getCurrentPolicy().id,'goal-candidate');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
await check('ambiguous actuator readback cannot establish candidate activation',async()=>{
  let actual='policy-baseline';
  const e=new RealPolicyEvolver({goalEvidence:provider({admission:'accepted'}),onDeploy:p=>{actual=p.id;},
    deploymentState:()=>({id:actual,confirmed:actual==='policy-baseline'?true:'unknown'})});
  await assert.rejects(e.deployPolicy(candidate(e)));assert.equal(actual,'policy-baseline');
  assert.equal(e.getCurrentPolicy().id,'policy-baseline');
});
await check('a configured readback must confirm even without a goal verifier',async()=>{
  let actual='policy-baseline';
  const e=new RealPolicyEvolver({onDeploy:p=>{actual=p.id;},deploymentState:()=>actual==='policy-baseline'?{id:actual,confirmed:true}:null});
  await assert.rejects(e.deployPolicy(candidate(e)));assert.equal(actual,'policy-baseline');
  assert.equal(e.getCurrentPolicy().id,'policy-baseline');
});
const report={suite:'goal-policy-gate',results},i=process.argv.indexOf('--report');if(i>=0){fs.mkdirSync(path.dirname(process.argv[i+1]),{recursive:true});fs.writeFileSync(process.argv[i+1],JSON.stringify(report,null,2));}console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
