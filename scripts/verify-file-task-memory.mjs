// Run: node --import tsx scripts/verify-file-task-memory.mjs
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';
import {FileChangeLearner} from '../src/runtime/file-change-learner.ts';
import {FILE_TASK_DISCOUNTS} from '../src/runtime/file-task-discounts.ts';
const api=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts');
const config={version:'discounted-task-evidence.v1',halfLifeTasks:4},scopes=['s0','s1'],results=[],close=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-12,`${a} != ${b}`);
let counterexample;
const base=JSON.parse(fs.readFileSync('benchmarks/proactive/evidence-upgrade/phase3-batch18/experiment-v1/full-none/state.json')).records[0];
const make=(mode='full',memory=config)=>new FileChangeLearner(scopes,mode,17,'valid-config','task-window',mode==='shuffled'?'observed-scope-permutation.v1':undefined,memory??undefined);
const switching={version:'switching-task-evidence.v1',halfLifeTasks:8};
async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
function step(l,i,scope,success,phase='eval'){
 const r=structuredClone(base),at=10000+i*3000,p=l.choose(at,phase);r.task={id:'unit-'+i,phase,windowStart:at,windowEnd:at+1000,deadlineAt:at+2000};
 const prior={...r.priorDecision,id:'unit-prior-'+i,at,nodeId:r.task.id,chosenModel:scope,predictions:p.predictions,behaviorProbabilities:p.probabilities,context:{...r.priorDecision.context,conditionalPredictions:p.conditionalPredictions,rawPredictions:p.rawPredictions}};
 r.priorDecision=prior;r.decision={...prior,id:'unit-action-'+i,context:{...prior.context,priorDecisionId:prior.id}};r.information.observation=undefined;r.observation.at=at+1000;
 r.verdict={...r.verdict,goalAchieved:success,conditionalEligible:true,changed:{s0:true,s1:true},accepted:{[scope]:success}};
 Object.defineProperty(r.verdict.accepted,scopes.find(s=>s!==scope),{get(){throw new Error('unacquired label read');}});
 l.capture(prior);l.capture(r.decision);l.learn(r);return {p,r};
}
await test('one observation loses task-relative weight without fabricating a new label',()=>{const l=make('full',{...config,halfLifeTasks:1});step(l,0,'s0',true);l.choose(13000,'eval');const p=l.choose(16000,'eval');close(p.conditionalPredictions.s0,5/9);close(p.conditionalPredictions.s1,.5);assert.equal(l.events().length,1);assert.equal(l.snapshot().conditionalMemory.tick,3);});
await test('native Node 22 original evidence replays exactly on another V8 version',()=>{const l=make();step(l,0,'s0',false);const p=l.choose(13000,'eval');assert.equal(p.conditionalEvidence.arms.s0.failures,.8408964152537146);});
await test('every pinned coefficient brackets the mathematical half-life root within one binary64 step',()=>{assert.equal(FILE_TASK_DISCOUNTS.length,128);const d=2n**53n;for(let i=0;i<128;i++){const n=BigInt(FILE_TASK_DISCOUNTS[i]*2**53),h=BigInt(i+1),target=d**h;assert.ok(2n*(n-1n)**h<=target&&2n*(n+1n)**h>=target);}});
await test('independent two-regime counterexample lets recent evidence reverse obsolete ranking',()=>{const recent=make(),legacy=make('full',null);for(const l of [recent,legacy]){for(let i=0;i<24;i++)step(l,i,i%2?'s1':'s0',i%2===0);for(let i=24;i<32;i++)step(l,i,'s0',false);step(l,32,'s1',true);}const a=recent.choose(109000,'eval'),b=legacy.choose(109000,'eval');assert.ok(a.conditionalPredictions.s1>a.conditionalPredictions.s0);assert.ok(b.conditionalPredictions.s1<b.conditionalPredictions.s0);counterexample={classification:"synthetic-mechanism-only",history:"24 alternating s0 success/s1 failure, then 8 observed s0 failures, then 1 observed s1 success",legacy:b.conditionalPredictions,taskRelative:a.conditionalPredictions,verifiedPolicyBenefit:false};});
await test('posterior is independently recomputed from only acquired labels and task age',()=>{const l=make(),labels=[];for(let i=0;i<19;i++){const scope=scopes[i%2],yes=i%3!==0;step(l,i,scope,yes);labels.push({tick:i+1,scope,yes});}const p=l.choose(67000,'eval');for(const scope of scopes){const xs=labels.filter(x=>x.scope===scope),s=xs.reduce((n,x)=>n+Number(x.yes)*2**(-(20-x.tick)/4),0),f=xs.reduce((n,x)=>n+Number(!x.yes)*2**(-(20-x.tick)/4),0);close(p.conditionalEvidence.arms[scope].successes,s);close(p.conditionalEvidence.arms[scope].failures,f);close(p.conditionalPredictions[scope],(1+s)/(2+s+f));}});
await test('frozen and static retain the complete learned evidence clock and weights',()=>{for(const mode of ['frozen','static']){const l=make(mode);step(l,0,'s1',true,'train');const before=l.snapshot().conditionalMemory;assert.ok(before);for(let i=1;i<5;i++)step(l,i,'s0',false);assert.deepEqual(l.snapshot().conditionalMemory,before);}});
await test('reset removes conditional memory together with the existing learner',()=>{const l=make('reset');step(l,0,'s0',true,'train');const p=l.choose(13000,'eval');assert.deepEqual(p.conditionalPredictions,{s0:.5,s1:.5});assert.equal(p.conditionalEvidence.tick,1);});
await test('acquired-only permutation updates the destination without reading the unavailable label',()=>{const l=make('shuffled');step(l,0,'s0',true);assert.deepEqual(l.snapshot().conditionalMemory.arms,{s0:{successes:0,failures:0},s1:{successes:1,failures:0}});});
await test('invalid task-memory contracts fail instead of silently changing the clock',()=>{for(const c of [{...config,halfLifeTasks:0},{...config,halfLifeTasks:129},{...config,halfLifeTasks:NaN},{...config,halfLifeTasks:2.5},{...config,version:'unknown'},{...config,extra:true}])assert.throws(()=>make('full',c));});
await test('task-relative memory cannot opt into the legacy hidden-label shuffled control',()=>{assert.throws(()=>new FileChangeLearner(scopes,'shuffled',17,'valid-config','task-window',undefined,config));});
await test('repeated acquired evidence is deduplicated; unseen scopes remain without mass',()=>{const l=make(),{r}=step(l,0,'s0',true),before=l.snapshot().conditionalMemory;l.learn(r);assert.deepEqual(l.snapshot().conditionalMemory,before);assert.deepEqual(before.arms.s1,{successes:0,failures:0});});
await test('task-memory restore rejects missing clock, foreign contract and fabricated label counts atomically',()=>{const l=make();step(l,0,'s0',true);const before=l.snapshot();for(const mutate of [s=>delete s.conditionalMemory,s=>s.conditionalMemory.halfLifeTasks=8,s=>s.conditionalMemory.arms.s0.successes=-1,s=>s.conditionalMemory.arms.s0.successes=0,s=>s.conditionalMemory.taskAt=null]){const bad=structuredClone(before);mutate(bad);assert.throws(()=>l.restore(bad));assert.deepEqual(l.snapshot(),before);}});
async function fixture(fn,patch={}){const root=fs.mkdtempSync(path.join(os.tmpdir(),'task-memory-'));let now=10000;fs.mkdirSync(path.join(root,'input'));const write=i=>{for(const [j,s]of scopes.entries())fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:i,value:(i+j)%3?-1:42,unit:'ms'}));};write(0);const options={root,scopes,tenantId:'task-memory',seed:17,mode:'full',objective:'valid-config',forecast:'task-window',information:'none',conditionalMemory:config,now:()=>now,...patch};try{await fn({root,options,domain:new api.FileChangeDomain(options),write,time:n=>now=n});}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}}
const task=i=>({id:'memory-'+i,phase:'eval',windowStart:10000+i*3000,windowEnd:11000+i*3000,deadlineAt:12000+i*3000});
await test('real domain freezes memory identity and numerical state before executing',()=>fixture(async f=>{const r=await f.domain.plan(task(0));assert.deepEqual(f.domain.snapshot().config.conditionalMemory,config);assert.deepEqual(r.decision.context.conditionalMemory,config);assert.equal(r.decision.context.conditionalEvidence.tick,1);assert.ok(r.decision.policyVersion.includes('discounted-task-evidence.v1/half-life.4'));await f.domain.plan(task(0));assert.equal(f.domain.learner.snapshot().conditionalMemory.tick,1);assert.throws(()=>new api.FileChangeDomain({...f.options,forecast:'calendar'}));}));
await test('clipped logs and restart preserve numerical state and refuse altered memory',()=>fixture(async f=>{for(let i=0;i<17;i++){const t=task(i);f.time(t.windowStart);await f.domain.plan(t);f.write(i+1);f.time(t.windowEnd);await f.domain.execute(t.id,i%2?'prospective':'ordinary');f.domain.settle(t.id);}const s=f.domain.snapshot();assert.equal(s.learner.conditionalMemory.tick,17);assert.equal(s.learner.plasticity.events.length,10);assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),s);assert.throws(()=>new api.FileChangeDomain({...f.options,conditionalMemory:undefined}));s.learner.conditionalMemory.arms.s0.successes+=1;fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));assert.throws(()=>new api.FileChangeDomain(f.options));}));
await test('failed application rolls back discounted state while retaining actual execution',()=>fixture(async f=>{const t=task(0);await f.domain.plan(t);f.write(1);f.time(t.windowEnd);await f.domain.execute(t.id);const before=f.domain.learner.snapshot(),learn=f.domain.learner.learn.bind(f.domain.learner);f.domain.learner.learn=r=>{learn(r);throw new Error('after task memory');};assert.throws(()=>f.domain.settle(t.id),/after task memory/);assert.deepEqual(f.domain.learner.snapshot(),before);const recovered=new api.FileChangeDomain(f.options);recovered.resumeLearning();assert.equal(recovered.records()[0].applied,true);assert.equal(recovered.operations.get(recovered.records()[0].operationId).attempts.length,1);assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),recovered.snapshot());}));
await test('verified skill compilation and import retain task clock without aging through unrelated host time',async()=>{let skill;await fixture(async f=>{for(let i=0;i<4;i++){const t={...task(i),phase:'train'};f.time(t.windowStart);await f.domain.plan(t);f.write(i+1);f.time(t.windowEnd);await f.domain.execute(t.id);f.domain.settle(t.id);}skill=api.compileFileChangeSkill(f.domain.snapshot(),{id:'task-memory-source',createdAt:30000,validUntil:200000});},{tenantId:'memory-training',information:'always'});await fixture(async f=>{assert.deepEqual(f.domain.learner.snapshot().conditionalMemory,skill.source.learner.conditionalMemory);const t={...task(30),id:'transfer-task',remainingTasks:2};f.time(t.windowStart);const r=await f.domain.plan(t);assert.equal(r.decision.context.conditionalEvidence.tick,5);assert.equal(f.domain.operations.list().length,0);assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.domain.snapshot());assert.throws(()=>new api.FileChangeDomain({...f.options,conditionalMemory:{...config,halfLifeTasks:8}}));},{tenantId:'memory-target',skill,information:'always',informationLookahead:'two-task-learning.v1',informationBudget:1});});
await test('failed information preparation restores task clock and all learner channels',()=>fixture(async f=>{const before=f.domain.snapshot();await assert.rejects(f.domain.plan({...task(0),remainingTasks:2}),/entropy/);assert.deepEqual(f.domain.snapshot(),before);},{information:'always',informationLookahead:'two-task-learning.v1',informationBudget:1,informationTiming:'budget-paced.v1',informationEntropy:{method:'host-uniform-48.v1',sourceId:'memory-fault',draw:()=>{throw new Error('entropy unavailable');}}}));
await test('admitted but unexecuted tasks advance age without creating a failure label or refunding age on restart',()=>fixture(async f=>{const t=task(0);await f.domain.plan(t);f.time(t.deadlineAt+1);f.domain.settle(t.id);f.domain.closeUnexecuted(t.id,'deadline');const restored=new api.FileChangeDomain(f.options),memory=restored.learner.snapshot().conditionalMemory;assert.equal(memory.tick,1);assert.deepEqual(memory.arms,{s0:{successes:0,failures:0},s1:{successes:0,failures:0}});assert.equal(restored.learner.events().length,0);f.time(task(1).windowStart);const r=await restored.plan(task(1));assert.equal(r.decision.context.conditionalEvidence.tick,2);assert.deepEqual(r.decision.context.conditionalPredictions,{s0:.5,s1:.5});assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),restored.snapshot());}));
await test('a single success cannot distinguish staying from alternating, while the second label resolves the direction',()=>{
  for (const first of [true,false]) {
    const learner=make('full',switching);
    step(learner,0,'s0',first);
    const next=step(learner,1,'s0',true);
    close(next.p.conditionalPredictions.s0,.5);
    const forecast=learner.choose(16000,'eval');
    close(forecast.conditionalPredictions.s0,.5+(first?1:-1)*2**(-1/8)*961/3072);
    close(forecast.conditionalPredictions.s1,.5);
  }
});
await test('frozen dynamics project the next task once without replaying the last verified label',()=>{
  const learner=make('frozen',switching);
  step(learner,0,'s0',false,'train');
  step(learner,1,'s0',true,'train');
  const original=learner.snapshot().conditionalMemory;
  for(const t of [16000,19000])close(learner.choose(t,'eval').conditionalPredictions.s0,.5-2**(-1/8)*961/3072);
  assert.deepEqual(learner.snapshot().conditionalMemory,original);
});
await test('a one-read budget keeps the opportunity cost of later decision changes',async()=>{
  const {reserveInspection}=await import('../src/runtime/file-acquisition-return.ts');
  // Two future i.i.d. opportunities with gains 0 or 2. Waiting for the last
  // opportunity if the first is zero gives 1.5, not the mean of 1.
  close(reserveInspection([0,2],3,1),1.5);
  close(reserveInspection([0,2],3,2),.5);
  close(reserveInspection([0,2],3,3),0);
  close(reserveInspection([0,2],1,1),0);
  assert.throws(()=>reserveInspection([Number.NaN],3,1));
});
const reserveOptions={information:'value',trainingInformation:'none',conditionalMemory:switching,
  actionSampling:'epsilon-uniform-48.v1',acquisitionRule:'forecast-reserve.v1',informationBudget:1,
  actionEntropy:{method:'host-uniform-48.v1',sourceId:'memory-test',draw:()=>2**47}};
await test('reservation spends once, survives restart and rejects a rewritten quota or decision',()=>fixture(async f=>{
  await assert.rejects(f.domain.plan(task(0)),/quota/);
  const first=await f.domain.plan({...task(0),remainingTasks:2});
  assert.equal(first.decision.context.remainingTasks,2);
  assert.ok(first.information.decision.chosenModel.startsWith('inspect:'));
  const reserve=first.information.decision.context.inspectionReserve;
  assert.deepEqual(reserve.sources,[]);
  assert.equal(reserve.reservationValue,0);
  f.write(1);f.time(task(0).windowEnd);
  await f.domain.prepareAction(task(0).id);
  const retry=new api.FileChangeDomain(f.options);
  const prepared=await retry.prepareAction(task(0).id);
  assert.equal(prepared.information.attempts,1);
  await retry.execute(task(0).id);retry.settle(task(0).id);
  f.time(task(1).windowStart);
  await assert.rejects(retry.plan({...task(1),remainingTasks:2}),/quota/);
  await assert.rejects(retry.plan({...task(1),phase:'train'}));
  const next=await retry.plan({...task(1),remainingTasks:1});
  assert.deepEqual(next.information.decision.behaviorProbabilities,{none:1});
  assert.equal(next.information.decision.context.informationAllowance.remaining,0);
  const checkpoint=retry.snapshot();
  assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),checkpoint);
  for(const mutate of [
    s=>s.records[0].information.decision.context.inspectionReserve.reservationValue=1,
    s=>s.records[1].task.remainingTasks=2,
    s=>s.learner.conditionalMemory.arms.s0[0]=-1,
    s=>s.records[0].priorDecision.context.actionRandomization.numerator=0,
  ]){
    const bad=structuredClone(checkpoint);mutate(bad);
    fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));
    assert.throws(()=>new api.FileChangeDomain(f.options));
  }
},reserveOptions));
await test('a valid probability vector with false dynamics cannot replace the learned posterior after log clipping',()=>fixture(async f=>{
  for(let i=0;i<15;i++){
    const t={...task(i),remainingTasks:15-i};
    f.time(t.windowStart);await f.domain.plan(t);
    f.time(t.windowEnd);f.write(i+1);
    await f.domain.execute(t.id);f.domain.settle(t.id);
  }
  const checkpoint=f.domain.snapshot();
  assert.equal(checkpoint.learner.plasticity.events.length,10);
  assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),checkpoint);
  const posterior=checkpoint.learner.conditionalMemory.arms.s0;
  const index=posterior[0]>0?0:1;
  const shift=posterior[index]/2;
  assert.ok(shift>0);
  posterior[index]-=shift;posterior[index+2]+=shift;
  fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(checkpoint));
  assert.throws(()=>new api.FileChangeDomain(f.options));
},reserveOptions));
const probeOptions={...reserveOptions,acquisitionRule:'next-task-evidence.v1'};
await test('a label can change tomorrow’s choice while having exactly zero immediate action gain',async()=>{
  const {chooseFutureLabel}=await import('../src/runtime/file-acquisition-return.ts');
  const input={predictions:{s0:.5,s1:.5},probabilities:{s0:.95,s1:.05},change:{s0:1,s1:1},
    acceptance:{s0:.5,s1:.5},baselineAccepted:{s0:false,s1:false},remainingTasks:2,mode:'value'};
  const project=({observedScopes,accepted})=>{
    const s1=observedScopes.includes('s1')?(accepted.s1?.9:.1):.5;
    return {predictions:{s0:.5,s1},probabilities:s1>.5?{s0:.05,s1:.95}:{s0:.95,s1:.05}};
  };
  const q=chooseFutureLabel(input,project);
  assert.equal(q.selected,'inspect:s1');
  close(q.predictedGain['inspect:s1'],.95*.5*.9*.4*10.5-.4);
  close(q.predictedGain['inspect:s0'],-.4);
  assert.deepEqual(q.predictions,{none:.5,'inspect:s0':.5,'inspect:s1':.5});
  assert.throws(()=>chooseFutureLabel({...input,probabilities:null},project));
  const terminal=chooseFutureLabel({...input,remainingTasks:1},()=>{throw Error('no successor');});
  assert.equal(terminal.selected,'none');
  close(terminal.predictedGain['inspect:s1'],-.4);
});
await test('higher confidence cannot earn future value if both projected policies take the same actions',async()=>{
  const {chooseFutureLabel}=await import('../src/runtime/file-acquisition-return.ts');
  const q=chooseFutureLabel({predictions:{s0:.5,s1:.5},probabilities:{s0:.95,s1:.05},
    change:{s0:1,s1:1},acceptance:{s0:.5,s1:.5},baselineAccepted:{s0:false,s1:false},remainingTasks:2,mode:'value'},
    ({observedScopes})=>({predictions:{s0:observedScopes.length===2?.99:.5,s1:.1},probabilities:{s0:.95,s1:.05}}));
  assert.equal(q.selected,'none');
  close(q.predictedGain['inspect:s0'],-.4);
  close(q.predictedGain['inspect:s1'],-.4);
});
await test('a paid probe must retain the pre-query law even when the inspected file qualifies',()=>fixture(async f=>{
  const t={...task(0),remainingTasks:2};
  const r=await f.domain.plan(t);
  assert.equal(r.information.decision.chosenModel,'inspect:s0');
  f.write(3);f.time(t.windowEnd);
  const a=await f.domain.prepareAction(t.id);
  assert.equal(a.information.observation.qualifies,true);
  assert.deepEqual(a.decision.behaviorProbabilities,r.decision.behaviorProbabilities);
  assert.equal(a.decision.chosenModel,'s1');
  assert.equal(a.decision.predictions.s0,1);
  assert.equal(a.decision.context.actionLawSource,r.decision.id);
  const retry=new api.FileChangeDomain(f.options);
  await retry.execute(t.id);retry.settle(t.id);
  assert.equal(retry.learner.events().length,2);
  assert.equal(retry.records()[0].information.attempts,1);
  const next={...task(1),remainingTasks:1};f.time(next.windowStart);
  await assert.rejects(retry.plan({...next,remainingTasks:2}),/quota/);
  const last=await retry.plan(next);
  assert.deepEqual(last.information.decision.behaviorProbabilities,{none:1});
  const cp=retry.snapshot();
  assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),cp);
  cp.records[0].information.decision.context.futureLabel.nextGoalLift['inspect:s0']=.9;
  fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(cp));
  assert.throws(()=>new api.FileChangeDomain(f.options));
},{...probeOptions,information:'always',actionEntropy:{method:'host-uniform-48.v1',sourceId:'probe-test',draw:()=>2**48-1}}));
await test('a reachable positive extra-label margin changes only the next action across restart',async()=>{
  // Synthetic reachability witness, discovered independently of the evaluation paths.
  // a is a verified s0 miss, c/d are a verified s1 miss/hit.
  const path='dcdccdcccacc';
  async function replay(masked){
    let outcome;
    await fixture(async f=>{
      for(let i=0;i<path.length;i++){
        const t={...task(i),phase:'train'};
        f.time(t.windowStart);await f.domain.plan(t);
        f.write(3*i+(path[i]==='d'?2:1));f.time(t.windowEnd);
        await f.domain.execute(t.id);
        const row=f.domain.settle(t.id);
        assert.equal(row.decision.chosenModel,path[i]==='a'?'s0':'s1');
        assert.equal(row.verdict.goalAchieved,path[i]==='d');
      }
      const t={...task(12),remainingTasks:2};
      f.time(t.windowStart);
      const planned=await f.domain.plan(t);
      const q=planned.information.decision;
      assert.equal(q.chosenModel,'inspect:s1');
      // With 12 past changes, the next raw rate is 13/15 on an
      // unchanged branch and 14/15 on a changed one.
      close(q.context.predictedGain['inspect:s1'],.00127045078476018);
      assert.equal(q.context.futureLabel.projections,24);
      assert.equal(f.domain.learner.snapshot().plasticity.received.length,12);
      f.write(38);f.time(t.windowEnd);
      const prepared=await f.domain.prepareAction(t.id);
      assert.equal(prepared.information.observation.qualifies,true);
      assert.equal(prepared.decision.predictions.s1,1);
      assert.equal(prepared.decision.chosenModel,'s0');
      assert.deepEqual(prepared.decision.behaviorProbabilities,planned.decision.behaviorProbabilities);
      await f.domain.execute(t.id,'prospective');
      assert.equal(f.domain.settle(t.id).verdict.goalAchieved,false);
      const restored=new api.FileChangeDomain(f.options);
      assert.deepEqual(restored.snapshot(),f.domain.snapshot());
      assert.equal(restored.learner.snapshot().plasticity.received.length,masked?13:14);
      const next={...task(13),remainingTasks:1};
      f.time(next.windowStart);await restored.plan(next);
      f.write(41);f.time(next.windowEnd);await restored.execute(next.id);
      const final=restored.settle(next.id);
      assert.equal(final.information.attempts,0);
      assert.equal(final.decision.chosenModel,masked?'s0':'s1');
      assert.equal(final.verdict.goalAchieved,!masked);
      outcome=final.verdict.netValue;
    },{...probeOptions,...(masked?{informationLearning:'action-only-feedback.v1'}:{}),
      actionEntropy:{method:'host-uniform-48.v1',sourceId:'delayed-witness',draw:id=>{
        const code=path[Number(id.slice(7))];return !code?2**47:code==='a'?0:2**48-1;
      }}});
    return outcome;
  }
  close(await replay(false)-await replay(true),10.5);
});
await test('cached future projections match full learner replay in both orders after clipping',()=>fixture(async f=>{
  for(let i=0;i<12;i++){
    const t={...task(i),phase:'train'};
    f.time(t.windowStart);await f.domain.plan(t);f.write(i+1);
    f.time(t.windowEnd);await f.domain.execute(t.id);f.domain.settle(t.id);
  }
  const t={...task(12),remainingTasks:2};f.time(t.windowStart);
  const p=(await f.domain.plan(t)).decision,l=f.domain.learner,original=l.snapshot();
  const full=l.informationProjector(t,p,t.windowStart+3000);
  const compact=l.informationProjector(t,p,t.windowStart+3000,'full-label-learning');
  const cases=[];
  for(let i=0;i<9;i++)for(const actionScope of scopes){
    const changed={s0:i%3!==0,s1:i>=3},accepted={s0:i%3===2,s1:i>=6};
    const observedScopes=changed[actionScope]?[actionScope]:[];
    const other=scopes.find(s=>s!==actionScope);
    cases.push({changed,accepted,actionScope,observedScopes});
    if(changed[other])cases.push({changed,accepted,actionScope,observedScopes:[other,...observedScopes]});
  }
  const inputs=structuredClone(cases),expected=cases.map(full);
  for(const i of [...cases.keys(),...Array.from(cases.keys()).reverse()]){
    const next=compact(cases[i]);assert.deepEqual(next,expected[i]);
    next.predictions.s0=-1;next.probabilities.s0=0;
  }
  assert.deepEqual(cases,inputs);
  assert.deepEqual(l.snapshot(),original);
  assert.equal(original.plasticity.events.length,10);
},probeOptions));
await test('a policy revision may stop delayed acquisition but cannot inject an unsupported lottery',()=>fixture(async f=>{
  const d=f.domain,initial=d.currentInformationPolicy(),request={id:'unexpected-lottery',information:'randomized',expectedPreviousId:initial.id};
  assert.throws(()=>d.describeInformationPolicy('randomized'),/information program/);
  assert.throws(()=>d.activateInformationPolicy(request),/future-label/);
  assert.deepEqual(d.currentInformationPolicy(),initial);
  d.activateInformationPolicy({...request,id:'disable-future-query',information:'none'});
  const p=await d.plan({...task(0),remainingTasks:3});
  assert.deepEqual(p.information.decision.candidates,['none']);
  assert.deepEqual(p.information.decision.behaviorProbabilities,{none:1});
  assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),d.snapshot());
  const cp=d.snapshot(),revision=cp.policyRevisions[0];
  revision.information='randomized';
  revision.definitionHash=d.definitionHash('randomized');
  fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(cp));
  assert.throws(()=>new api.FileChangeDomain(f.options));
},probeOptions));
const multiOptions={...probeOptions,acquisitionRule:'four-successor-evidence.v1'};
async function delayedWitness(f,sequence,remainingTasks){
  for(const [i,code] of Array.from(sequence).entries()){
    const t={...task(i),phase:'train'};
    f.time(t.windowStart);await f.domain.plan(t);
    f.write(i*3+(code==='d'?2:1));f.time(t.windowEnd);
    await f.domain.execute(t.id);const row=f.domain.settle(t.id);
    assert.equal(row.decision.chosenModel,code==='a'?'s0':'s1');
    assert.equal(row.verdict.goalAchieved,code==='d');
  }
  const t={...task(sequence.length),remainingTasks};
  f.time(t.windowStart);return f.domain.plan(t);
}
const witnessEntropy=sequence=>({method:'host-uniform-48.v1',sourceId:'four-test',
  draw:id=>{const ch=sequence[Number(id.slice(7))];return ch?(ch==='a'?0:2**48-1):2**47;}});
await test('positive information value appears only on the second successor after a locked miss',async()=>{
  const sequence='dcddcccddc';
  const trial=async masked=>{
    let outcomes=[];
    await fixture(async f=>{
      const first=await delayedWitness(f,sequence,5),q=first.information.decision;
      const plan=q.context.futureLabel;
      assert.equal(q.chosenModel,'inspect:s0');
      assert.equal(plan.horizon,4);
      const lift=plan.stepGoalLift['inspect:s0'];
      [0,.07989121680702126,.00008044170268251158,.02758904712497276].forEach((x,i)=>close(lift[i],x));
      assert.ok(plan.stepGoalLift['inspect:s1'][2]<0);
      close(q.context.predictedGain['inspect:s0'],10.5*lift.reduce((a,b)=>a+b,0)-.4);
      let d=f.domain;
      for(let i=0;i<5;i++){
        const t={...task(10+i),remainingTasks:5-i};
        f.time(t.windowStart);const row=await d.plan(t);
        if(i)assert.deepEqual(row.information.decision.behaviorProbabilities,{none:1});
        f.write((i+10)*3+(i===2?2:1));f.time(t.windowEnd);
        const a=await d.prepareAction(t.id);
        assert.deepEqual(a.decision.behaviorProbabilities,row.decision.behaviorProbabilities);
        assert.equal(a.information.attempts,i?0:1);
        await d.execute(t.id,i%2?'ordinary':'prospective');
        const v=d.settle(t.id);outcomes.push([v.decision.chosenModel,+v.verdict.goalAchieved]);
        if(!i){
          const original=d.snapshot();
          d=new api.FileChangeDomain(f.options);assert.deepEqual(d.snapshot(),original);
        }
      }
      const bad=d.snapshot();
      bad.records[10].information.decision.context.futureLabel.stepGoalLift['inspect:s0'][1]=0;
      fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));
      assert.throws(()=>new api.FileChangeDomain(f.options));
    },{...multiOptions,...(masked?{informationLearning:'action-only-feedback.v1'}:{}),actionEntropy:witnessEntropy(sequence)});
    return outcomes;
  };
  assert.deepEqual(await trial(false),[['s1',0],['s0',0],['s1',1],['s1',0],['s1',0]]);
  assert.deepEqual(await trial(true),[['s1',0],['s0',0],['s0',0],['s1',0],['s1',0]]);
});
await test('the remaining quota truncates the return before the gate and retains negative later effects',async()=>{
  const path='dccacc';
  for(const remaining of [1,2,3,4,5])await fixture(async f=>{
    const q=(await delayedWitness(f,path,remaining)).information.decision;
    const gains=[.026050601761759655,.009848254553566757,.008980342857838464,.004457351443993745].slice(0,remaining-1);
    assert.equal(q.context.futureLabel.horizon,remaining-1);
    assert.equal(q.chosenModel,remaining<4?'none':'inspect:s1');
    close(q.context.predictedGain['inspect:s1'],10.5*gains.reduce((n,v)=>n+v,0)-.4);
  },{...multiOptions,actionEntropy:witnessEntropy(path)});
});
await test('rolling changes with identical current means have different four-task values when the oldest bit expires',async()=>{
  const {chooseMultiWindowEvidence}=await import('../src/runtime/file-multi-window.ts');
  const n=Math.floor(19*2**48/20)/2**48,prior={at:110000,candidates:scopes,predictions:{s0:33/68,s1:32/68},behaviorProbabilities:{s0:n,s1:1-n},
    context:{conditionalEvidence:{version:switching.version,halfLifeTasks:8,tick:33,taskAt:110000,observed:{},arms:{s0:Array(6).fill(1/6),s1:Array(6).fill(1/6)}},
      rawPredictions:{s0:33/34,s1:32/34},conditionalPredictions:{s0:.5,s1:.5}}};
  for(const oldest of [true,false]){
    const rows=Array.from({length:32},(_,i)=>({id:'w'+i,context:'file-task/1000',windowStart:10000+3000*i,windowEnd:11000+3000*i,
      observedAt:11000+3000*i,changes:{s0:true,s1:i!==(oldest?0:31)}}));
    const q=chooseMultiWindowEvidence(prior,rows,5,'value');
    close(q.plan.stepGoalLift['inspect:s1'][1],oldest?.0032767166108062613:.0044299065993772535);
    assert.throws(()=>chooseMultiWindowEvidence({...prior,behaviorProbabilities:null},rows,5,'value'));
    assert.throws(()=>chooseMultiWindowEvidence(prior,rows.slice(1),5,'value'));
  }
});
const stopOptions=(sequence='',rule='one-read-stopping.v1')=>({...probeOptions,acquisitionRule:rule,actionEntropy:witnessEntropy(sequence)});
await test('saving one read dominates a profitable immediate inspection after two observed misses',async()=>{
  for(const priced of [true,false])await fixture(async f=>{
    const r=await delayedWitness(f,'cc',3),q=r.information.decision,p=q.context.stopping;
    close(p.noReadGoals,1.1052217708851921);
    close(p.waitOption,.7209254122563813);
    close(p.waitSpendProbability,1);
    close(p.buyGain['inspect:s0'],.7019393929018776);
    close(p.buyGain['inspect:s1'],.6356755303861288);
    close(q.context.predictedGain['inspect:s0'],.7019393929018776-(priced?p.waitOption:0));
    assert.equal(q.chosenModel,priced?'none':'inspect:s0');
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.domain.snapshot());
    if(priced){
      const cp=f.domain.snapshot();
      cp.records.at(-1).information.decision.context.stopping.waitOption=0;
      fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(cp));
      assert.throws(()=>new api.FileChangeDomain(f.options));
    }
  },stopOptions('cc',priced?'one-read-stopping.v1':'one-read-consume.v1'));
});
await test('inspection breaks an immediate tie by its future learning effect, with a finite stopping horizon',async()=>{
  await fixture(async f=>{
    const q=(await delayedWitness(f,'dd',3)).information.decision;
    const x=q.context.stopping;
    assert.equal(x.horizon,3);
    close(q.predictions['inspect:s0'],.7177148540968783);
    close(q.predictions['inspect:s1'],.7177148540968783);
    close(x.buyGain['inspect:s1'],1.2390265514185685);
    close(x.buyGain['inspect:s0'],1.2378812810185558);
    assert.equal(q.chosenModel,'inspect:s1');
  },stopOptions('dd'));
  await fixture(async f=>{
    const p=(await delayedWitness(f,'dccacc',14)).information.decision.context.stopping;
    assert.equal(p.horizon,5);
    close(p.waitOption,1.4990532610966305);
    close(p.buyGain['inspect:s0'],1.193042247343712);
  },stopOptions('dccacc'));
});
await test('a last-window read may redirect the actual action and never promises a later task',()=>fixture(async f=>{
  const t=task(0),r=await delayedWitness(f,'',1),q=r.information.decision;
  assert.equal(r.decision.chosenModel,'s0');
  assert.equal(q.chosenModel,'inspect:s0');
  close(q.context.stopping.waitOption,0);
  close(q.context.stopping.waitSpendProbability,0);
  close(q.context.predictedGain['inspect:s0'],1.371875);
  f.write(2);f.time(t.windowEnd);
  await f.domain.execute(t.id);
  const done=f.domain.settle(t.id);
  assert.equal(done.decision.chosenModel,'s1');
  assert.equal(done.verdict.goalAchieved,true);
  close(done.verdict.netValue,7.9);
  assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.domain.snapshot());
},stopOptions()));
await test('waiting may also expire unused and the action budget cannot finance another query',async()=>{
  await fixture(async f=>{
    const q=(await delayedWitness(f,'cccc',3)).information.decision;
    close(q.context.stopping.waitSpendProbability,.9989756184794855);
    close(q.context.stopping.waitOption,.4605919574241444);
  },stopOptions('cccc'));
  await fixture(async f=>{
    const q=(await delayedWitness(f,'cccccccc',1)).information.decision;
    assert.equal(q.chosenModel,'none');
    close(q.context.predictedGain['inspect:s0'],-.06075886280283527);
    assert.throws(()=>new api.FileChangeDomain({...f.options,informationBudget:2}));
  },stopOptions('cccccccc'));
});
await test('stopping can be disabled at settlement and restart cannot reissue or refund a used read',()=>fixture(async f=>{
  let d=f.domain;
  const revision=(id,information)=>({id,information,expectedPreviousId:d.currentInformationPolicy().id});
  assert.throws(()=>d.describeInformationPolicy('always'));
  assert.throws(()=>d.activateInformationPolicy(revision('lottery','randomized')));
  for(let i=0;i<3;i++){
    const t=task(i);
    f.time(t.windowStart);
    if(i)d.activateInformationPolicy(revision('rev-'+i,i===1?'none':'value'));
    const r=await d.plan({...t,remainingTasks:3-i});
    if(!i){
      assert.equal(r.information.decision.chosenModel,'inspect:s0');
      assert.throws(()=>d.activateInformationPolicy(revision('in-flight','none')));
    }else{
      assert.deepEqual(r.information.decision.candidates,['none']);
      assert.equal(r.decision.policyVersion,'rev-'+i);
    }
    f.write(i+2);f.time(t.windowEnd);await d.execute(t.id);d.settle(t.id);
    const cp=d.snapshot();d=new api.FileChangeDomain(f.options);
    assert.deepEqual(d.snapshot(),cp);
    assert.equal(d.informationAllowance().remaining,0);
    assert.equal(cp.records.reduce((n,row)=>n+row.information.attempts,0),1);
  }
},stopOptions()));
const refOptions=(seq='',rule='reference-read.v1')=>({...probeOptions,acquisitionRule:rule,actionEntropy:witnessEntropy(seq)});
await test('redirect a verified miss but keep the no-read posterior and both genuine learning facts',async()=>{
  const trial=async rule=>{
    let result;
    await fixture(async f=>{
      const p=await delayedWitness(f,'c',3),q=p.information.decision;
      if(rule){
        assert.deepEqual(q.candidates,['none','inspect:s0']);
        assert.equal(q.chosenModel,'inspect:s0');
        close(q.context.referencePlan.waitOption,.8657027923261963);
        close(q.context.predictedGain['inspect:s0'],1.7-.8657027923261963);
      }
      const t=task(1);f.write(2);f.time(t.windowEnd);await f.domain.execute(t.id);
      const z=f.domain.settle(t.id);
      assert.equal(z.decision.chosenModel,rule?'s1':'s0');
      assert.equal(z.verdict.goalAchieved,!!rule);
      const cp=f.domain.snapshot(),memory=cp.learner.conditionalMemory;
      if(rule){
        const ref=z.decision.context.referenceAction;
        assert.equal(ref.scope,'s0');
        assert.equal(ref.priorId,z.priorDecision.id);
        assert.deepEqual(cp.learner.plasticity.events.slice(-2).map(e=>[e.evidenceKind,e.success]),
          [['verified-observation',false],['verified-goal',true]]);
      }
      const restored=new api.FileChangeDomain(f.options);
      assert.deepEqual(restored.snapshot(),cp);
      f.time(task(2).windowStart);
      const next=await restored.plan({...task(2),remainingTasks:2});
      assert.equal(next.decision.chosenModel,'s0');
      f.write(3);f.time(task(2).windowEnd);await restored.execute(task(2).id);restored.settle(task(2).id);
      f.time(task(3).windowStart);
      const later=await restored.plan({...task(3),remainingTasks:1});
      result={memory,predictions:next.decision.predictions,later:later.decision.predictions};
    },rule?refOptions('c',rule):{...refOptions('c'),acquisitionRule:undefined,information:'none'});
    return result;
  };
  const plain=await trial(null),reference=await trial('reference-read.v1'),all=await trial('reference-all.v1');
  assert.deepEqual(reference,plain);
  assert.deepEqual(reference.memory.observed,{s0:false});
  assert.deepEqual(all.memory.observed,{s0:false,s1:true});
  // Symmetry of the repeat/alternate prior hides the effect for one step.
  // The two posterior masses already differ and the next projection separates.
  assert.deepEqual(reference.predictions,all.predictions);
  close(reference.predictions.s1,.15985329943366966);
  close(reference.later.s1,.4);
  close(all.later.s1,.6294898139374191);
});
await test('the action draw, never the provisional choice, identifies the reference feedback at the exact cutoff',async()=>{
  const cut=Math.floor(19*2**48/20);
  for(const n of [cut-1,cut])await fixture(async f=>{
    const r=await delayedWitness(f,'c',1);
    assert.equal(r.decision.chosenModel,'s0');
    f.write(2);f.time(task(1).windowEnd);await f.domain.execute(task(1).id);
    const z=f.domain.settle(task(1).id),ref=z.decision.context.referenceAction;
    assert.equal(z.decision.chosenModel,'s1');
    assert.equal(ref.scope,n<cut?'s0':'s1');
    const cp=f.domain.snapshot();
    assert.deepEqual(cp.learner.conditionalMemory.observed,n<cut?{s0:false}:{s1:true});
    cp.records.at(-1).decision.context.referenceAction.scope=n<cut?'s1':'s0';
    fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(cp));
    assert.throws(()=>new api.FileChangeDomain(f.options));
  },{...refOptions('c'),actionEntropy:{...witnessEntropy('c'),draw:(id,stage)=>id==='memory-0'?2**48-1:stage==='prior'?0:n}});
});
await test('prior successes do not unlock a paid read, and a verified miss can still favor waiting',async()=>{
  for(const gate of [true,false])await fixture(async f=>{
    const q=(await delayedWitness(f,'dd',1)).information.decision;
    assert.equal(q.chosenModel,gate?'none':'inspect:s1');
    assert.equal(q.context.referencePlan.missDecisionId,null);
    assert.equal(q.context.referencePlan.enabled,!gate);
    if(!gate)close(q.context.predictedGain['inspect:s1'],1.0524176298680703);
  },refOptions('dd',gate?'reference-read.v1':'reference-ungated.v1'));
  await fixture(async f=>{
    const q=(await delayedWitness(f,'dccacc',10)).information.decision;
    assert.equal(q.chosenModel,'none');
    assert.equal(q.context.referencePlan.horizon,5);
    close(q.context.referencePlan.waitOption,1.2227338009344573);
    close(q.context.referencePlan.buyGain,.8815587293129293);
    assert.throws(()=>new api.FileChangeDomain({...f.options,informationLearning:'action-only-feedback.v1'}));
  },refOptions('dccacc'));
});
await test('a superseded inspected revision cannot stand in for the unexecuted reference action',()=>fixture(async f=>{
  await delayedWitness(f,'c',1);
  const t=task(1);f.write(2);f.time(t.windowEnd);await f.domain.prepareAction(t.id);
  f.write(5);await f.domain.execute(t.id);const z=f.domain.settle(t.id);
  assert.equal(z.decision.chosenModel,'s1');
  assert.equal(z.verdict.goalAchieved,true);
  assert.notEqual(z.information.observation.bytes,z.observation.files.s0);
  const cp=f.domain.snapshot();
  assert.deepEqual(cp.learner.conditionalMemory.observed,{});
  assert.equal(cp.learner.plasticity.events.at(-1).evidenceKind,'verified-goal');
  assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),cp);
},refOptions('c')));
const tracking={version:'tracking-task-evidence.v1',halfLifeTasks:8};
const pooled={version:'pooled-task-evidence.v1',halfLifeTasks:8};
await test('a stable bias, alternating process and a genuine reversal earn different prequential weights',async()=>{
  const {FileTaskMemory}=await import('../src/runtime/file-task-memory.ts');
  for(const [history,weight,forecast] of [['1101110111',.77982660157805,.71101160601039],
    ['10101010',.08967223012311958,.8891448313602901],['111111110000',.12073675003265474,.21073402030669525]]){
    const m=new FileTaskMemory(scopes,tracking);
    for(const [i,v] of [...history].entries()){
      m.advance(i);m.observe('s0',v==='1',i);
      const cp=m.snapshot();m.observe('s0',v==='1',i);assert.deepEqual(m.snapshot(),cp);
      assert.throws(()=>m.observe('s0',v!=='1',i));
    }
    const restored=new FileTaskMemory(scopes,tracking);restored.restore(m.snapshot());
    close(restored.predict('s0',true),forecast);
    m.advance(history.length);
    close(m.predict('s0'),forecast);
    close(m.snapshot().arms.s0.weight,weight);
    close(m.predict('s1'),.5);
  }
});
await test('missing labels carry no likelihood and pooling never decays actual counts',async()=>{
  const {FileTaskMemory}=await import('../src/runtime/file-task-memory.ts');
  for(const config of [tracking,pooled]){
    const m=new FileTaskMemory(scopes,config);
    m.advance(0);m.observe('s0',true,0);m.advance(1);m.observe('s0',false,1);
    m.advance(2);m.advance(3);
    const cp=m.snapshot(),a=cp.arms.s0;
    assert.equal(a.successes,1);assert.equal(a.failures,1);
    close(m.predict('s0'),config===tracking?.3324467210544609:.5);
    if(config===tracking)close(a.weight,.41591035847462854);
    for(const patch of [{successes:2.5},{failures:4},{weight:1.2},{mass:[]}]) {
      const bad=structuredClone(cp);Object.assign(bad.arms.s0,patch);
      assert.throws(()=>m.restore(bad));assert.deepEqual(m.snapshot(),cp);
    }
  }
});
await test('the paid planner advances the actual mixture, not the switching specialist alone',async()=>{
  for(const [seq,buy,wait,selected] of [['c',1.35,1.0104801745623917,'inspect:s0'],
     ['cc',.6364731448496833,.7980452148774698,'none'],
     ['dccacc',1.080417492613177,1.1988414503944915,'none']])await fixture(async f=>{
    const p=await delayedWitness(f,seq,8),q=p.information.decision;
    close(q.context.referencePlan.buyGain,buy);
    close(q.context.referencePlan.waitOption,wait);
    assert.equal(q.chosenModel,selected);
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.domain.snapshot());
    const bad=f.domain.snapshot();bad.learner.conditionalMemory.arms.s1.weight=.123;
    fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));
    assert.throws(()=>new api.FileChangeDomain(f.options));
  },{...refOptions(seq),conditionalMemory:tracking});
});
await test('frozen tracking forecasts project once and never read hidden evaluation labels',()=>{
  const l=make('frozen',tracking);const sequence='1101110111';
  for(const [i,c] of [...sequence].entries())step(l,i,'s0',c==='1','train');
  const original=l.snapshot().conditionalMemory;
  for(const i of [10,11,12]){
    const next=step(l,i,'s0',i%2===0);
    close(next.p.conditionalPredictions.s0,.71101160601039);
    assert.deepEqual(l.snapshot().conditionalMemory,original);
  }
});
const diagnosticOptions=seq=>({...refOptions(seq,'neglected-evidence.v1'),conditionalMemory:tracking});
await test('diagnostic waits despite positive four-step gain when a later conditional read is worth more',()=>fixture(async f=>{
  const q=(await delayedWitness(f,'dcdddd',9)).information.decision;
  const v=q.context.futureLabel;
  close(v.buyGain,.02053774038753725);
  close(v.waitOption,.04191019253157717);
  close(v.waitSpendProbability,.18541843452171614);
  close(q.context.predictedGain['inspect:s0'],v.buyGain-v.waitOption);
  assert.equal(q.chosenModel,'none');
  assert.equal(v.sources.length,4);
  const bad=f.domain.snapshot();
  bad.records.at(-1).information.decision.context.futureLabel.waitOption=0;
  fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));
  assert.throws(()=>new api.FileChangeDomain(f.options));
},diagnosticOptions('dcdddd')));
await test('four verified consecutive incumbent actions and a successor are necessary even for the first-read control',async()=>{
  for(const [seq,n] of [['ddd',5],['ddaddd',5],['dddd',1],['cccc',7]])await fixture(async f=>{
    const q=(await delayedWitness(f,seq,n)).information.decision;
    assert.deepEqual(q.candidates,['none']);
    assert.equal(q.context.futureLabel.buyGain,null);
    assert.equal(q.context.futureLabel.enabled,false);
  },{...diagnosticOptions(seq),information:'always'});
  await fixture(async f=>{
    const q=(await delayedWitness(f,'dddd',8)).information.decision;
    close(q.context.futureLabel.buyGain,-.18829311338335059);
    assert.equal(q.chosenModel,'none');
  },diagnosticOptions('dddd'));
});
await test('negative successor contributions survive and the chosen action law stays locked',()=>fixture(async f=>{
  const r=await delayedWitness(f,'ccdd',5),q=r.information.decision,v=q.context.futureLabel;
  assert.equal(q.chosenModel,'inspect:s0');
  [.008103769178643139,.041500930993556895,-.005781421172566581,.022660616131432387]
    .forEach((x,i)=>close(v.stepGoalLift[i],x));
  close(v.waitOption,.09264693366645832);
  close(v.extraLabelProbability,(1-Math.floor(2**48/20)/2**48)*5/6);
  assert.deepEqual(v.sources,f.domain.snapshot().records.slice(0,4).map(x=>x.decision.id));
},diagnosticOptions('ccdd')));
await test('verified diagnostic affects only later actions across restart, masked read cannot earn a hit',async()=>{
  for(const mask of [true,false])await fixture(async f=>{
    const first=await delayedWitness(f,'cddd',5);
    assert.equal(first.information.decision.chosenModel,'inspect:s0');
    let d=f.domain;
    for(let i=4;i<=5;i++){
      const t={...task(i),remainingTasks:9-i};f.time(t.windowStart);
      const r=await d.plan(t);
      f.write(3*(i+1));f.time(t.windowEnd);
      const a=await d.prepareAction(t.id);
      assert.deepEqual(a.decision.behaviorProbabilities,r.decision.behaviorProbabilities);
      assert.equal(a.decision.context.actionLawSource,r.decision.id);
      assert.equal(a.information.attempts,Number(i===4));
      assert.equal(a.decision.chosenModel,i===4||mask?'s1':'s0');
      await d.execute(t.id,'prospective');
      const row=d.settle(t.id);
      assert.equal(row.verdict.goalAchieved,i===5&&!mask);
      const cp=d.snapshot();d=new api.FileChangeDomain(f.options);assert.deepEqual(d.snapshot(),cp);
    }
  },{...diagnosticOptions('cddd'),...(mask?{informationLearning:'action-only-feedback.v1'}:{})});
});
const reviewed=(seq,rule='audited-read.v1',forced={})=>({...diagnosticOptions(seq),acquisitionRule:rule,
  actionEntropy:{...witnessEntropy(seq),draw:id=>forced[Number(id.slice(7))]??witnessEntropy(seq).draw(id)}});
async function reviewStep(f,i,revision){
  const t={...task(i),remainingTasks:12-i};
  f.time(t.windowStart);const p=await f.domain.plan(t);
  f.write(3*(i+1)+revision);f.time(t.windowEnd);
  const a=await f.domain.prepareAction(t.id);
  assert.equal(a.information.attempts,Number(i===4));
  assert.deepEqual(a.decision.behaviorProbabilities,p.decision.behaviorProbabilities);
  await f.domain.execute(t.id,i%2?'ordinary':'prospective');
  const r=f.domain.settle(t.id),cp=f.domain.snapshot();
  f.domain=new api.FileChangeDomain(f.options);
  assert.deepEqual(f.domain.snapshot(),cp);
  return r;
}
await test('a negative extra label must not suppress its own first independent verification',async()=>{
  for(const rule of ['audited-read.v1','validate-read.v1'])await fixture(async f=>{
    await delayedWitness(f,'ccdd',8);
    const source=await reviewStep(f,4,1);
    assert.equal(source.information.observation.qualifies,false);
    const r=await reviewStep(f,5,1),v=r.priorDecision.context.readReview;
    assert.equal(v.source,source.information.decision.id);
    assert.equal(v.scope,'s0');assert.deepEqual(v.followUps,[]);
    close(v.fullP,5/12);close(v.shadowP,.5);
    close(r.priorDecision.context.conditionalPredictions.s1,.4705848400142898);
    const guarded=rule==='audited-read.v1';
    assert.equal(v.reason,guarded?'preserve-exposure':'use');
    assert.equal(r.decision.chosenModel,guarded?'s0':'s1');
    const next=(await reviewStep(f,6,0)).priorDecision.context.readReview;
    assert.deepEqual(next.followUps,guarded?[r.decision.id]:[]);
    close(next.fullLikelihood,guarded?7/12:1);
    close(next.shadowLikelihood,guarded?.5:1);
  },reviewed('ccdd',rule));
});
await test('one contradicted read loses influence permanently while every later verified action still updates memory',()=>fixture(async f=>{
  await delayedWitness(f,'cddd',8);
  await reviewStep(f,4,0);
  const y=await reviewStep(f,5,1);
  assert.equal(y.decision.chosenModel,'s0');assert.equal(y.verdict.goalAchieved,false);
  const z=await reviewStep(f,6,0),v=z.priorDecision.context.readReview;
  assert.equal(v.reason,'contradicted');assert.equal(v.defeatAt,1);
  close(v.fullLikelihood,5/12);close(v.shadowLikelihood,.5);
  close(v.fullP,.6697365196177495);close(v.shadowP,5/12);
  close(z.priorDecision.context.conditionalPredictions.s0,5/12);
  const a=await reviewStep(f,7,0),w=a.priorDecision.context.readReview;
  assert.deepEqual(w.followUps,[y.decision.id,z.decision.id]);
  assert.ok(w.fullLikelihood>w.shadowLikelihood);
  assert.equal(w.reason,'contradicted');assert.equal(w.defeatAt,1);
  close(a.priorDecision.context.conditionalPredictions.s0,.3302634803822505);
  const cp=f.domain.snapshot(),s=cp.learner.conditionalMemory.arms.s0;
  assert.equal(s.successes,w.shadow.successes+Number(a.decision.chosenModel==='s0')+1);
  cp.records[6].priorDecision.context.readReview.shadow.weight=.91;
  fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(cp));
  assert.throws(()=>new api.FileChangeDomain(f.options));
},reviewed('cddd','audited-read.v1',{6:0})));
await test('four-successor expiry advances through missing target labels without inventing evidence',()=>fixture(async f=>{
  await delayedWitness(f,'cddd',8);
  await reviewStep(f,4,0);
  for(let i=5;i<=10;i++){
    const r=await reviewStep(f,i,2),v=r.priorDecision.context.readReview;
    assert.equal(v.age,i-4);assert.equal(v.reason,i<9?'use':'expired');
    assert.equal(v.fullLikelihood,1);assert.equal(v.shadowLikelihood,1);assert.deepEqual(v.followUps,[]);
    assert.equal(v.shadow.successes+v.shadow.failures,0);
    if(i>=9)close(r.priorDecision.context.conditionalPredictions.s0,.5);
  }
},reviewed('cddd','expire-read.v1',Object.fromEntries([5,6,7,8,9,10].map(n=>[n,2**48-1])))));
await test('a duplicate read cannot create a second source or a review',()=>fixture(async f=>{
  await delayedWitness(f,'cddd',8);
  const r=await reviewStep(f,4,0);
  assert.equal(r.decision.chosenModel,r.information.observation.scope);
  assert.equal((await reviewStep(f,5,1)).priorDecision.context.readReview,undefined);
},reviewed('cddd','audited-read.v1',{4:0})));
const responseOptions=(seq='',rule='responsive-audit.v1')=>({...stopOptions(seq,rule),conditionalMemory:tracking});
await test('pricing the audited actor defers a purchase that would pay under unrestricted learning',()=>fixture(async f=>{
  const q=(await delayedWitness(f,'cc',3)).information.decision,v=q.context.stopping;
  close(v.noReadGoals,1.099290574083144);
  close(v.buyGain['inspect:s0'],.7239139775741922);
  close(v.waitOption,.7407287666367002);
  close(v.omissionGoals['inspect:s0'],1.205640602986698);
  assert.equal(q.chosenModel,'none');
  assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.domain.snapshot());
  const bad=f.domain.snapshot();
  bad.records.at(-1).information.decision.context.stopping.omissionGoals['inspect:s0']+=.1;
  fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));
  assert.throws(()=>new api.FileChangeDomain(f.options));
},responseOptions('cc')));
await test('two reads tied today differ in later action feedback and label value',()=>fixture(async f=>{
  const q=(await delayedWitness(f,'cddd',8)).information.decision,v=q.context.stopping;
  assert.equal(q.chosenModel,'inspect:s0');
  close(q.predictions['inspect:s0'],.71126681357196);
  close(q.predictions['inspect:s1'],.71126681357196);
  close(v.waitOption,1.6496077638942332);
  close(v.expectedGoals['inspect:s0'],2.9267154743274553);
  close(v.omissionGoals['inspect:s0'],2.9246087122540514);
  const u=v.creditComponents['inspect:s0'];
  close(u.current,10.5*(.71126681357196-.5419843006841067));
  close(u.label,10.5*(2.9267154743274553-2.9246087122540514));
  assert.ok(u.actionFeedback>0);
  close(u.current+u.label+u.actionFeedback-.4,v.buyGain['inspect:s0']);
},responseOptions('cddd')));
await test('a common diagnosis can redirect now with independent feedback controls and one action draw',async()=>{
  for(const [rule,mask] of [['responsive-audit.v1',false],['responsive-lock.v1',false],
      ['responsive-retain.v1',false],['responsive-retain.v1',true]])await fixture(async f=>{
    const first=await delayedWitness(f,'c',3),t=task(1);
    assert.equal(first.information.decision.chosenModel,'inspect:s0');
    const locked=rule==='responsive-lock.v1';
    close(first.information.decision.predictions['inspect:s0'],locked?.33055555555555555:.4972222222222225);
    f.write(5);f.time(t.windowEnd);
    const prepared=await f.domain.prepareAction(t.id);
    const a=prepared.decision;
    assert.equal(a.context.response.reference,'s0');
    assert.equal(a.context.response.redirected,!locked);
    assert.equal(a.chosenModel,locked?'s0':'s1');
    close(a.behaviorProbabilities.s0,Math.floor(2**48*(locked?19:1)/20)/2**48);
    const d=new api.FileChangeDomain(f.options);
    assert.deepEqual(d.snapshot(),f.domain.snapshot());
    await d.execute(t.id,'prospective');
    const v=d.settle(t.id);
    assert.equal(v.verdict.goalAchieved,!locked);
    close(v.verdict.netValue,locked?-2.6:7.9);
    const cp=d.snapshot();
    assert.equal(cp.learner.conditionalMemory.arms.s0.failures,mask?0:1);
    const n={...task(2),remainingTasks:2};f.time(n.windowStart);
    const next=await d.plan(n);
    assert.deepEqual(next.information.decision.candidates,['none']);
    assert.equal(!!next.decision.context.readReview,rule==='responsive-audit.v1');
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),d.snapshot());
  },{...responseOptions('c',rule),...(mask?{informationLearning:'action-only-feedback.v1'}:{})});
});
await test('terminal redirection has exactly zero future effect and preserves the action draw for recovery',()=>fixture(async f=>{
  const p=await delayedWitness(f,'',1),v=p.information.decision.context.stopping;
  const c=v.creditComponents['inspect:s0'];close(c.current,1.771875);close(c.label,0);close(c.actionFeedback,0);
  close(v.waitOption,0);
  f.write(2);f.time(task(0).windowEnd);
  const a=(await f.domain.prepareAction(task(0).id)).decision;
  assert.equal(a.context.response.reference,'s1');
  assert.equal(a.context.response.redirected,false);
  assert.equal(a.chosenModel,'s1');
  const bad=f.domain.snapshot();bad.records[0].decision.context.response.reference='s0';
  fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));
  assert.throws(()=>new api.FileChangeDomain(f.options));
},{...responseOptions(''),actionEntropy:{...witnessEntropy(''),draw:(id,s)=>s==='prior'?0:2**48-1}}));
const jointOptions=(seq='',rule='joint-horizon.v1')=>({...responseOptions(seq,rule)});
await test('a sixteen-window continuation can reverse a five-window purchase',async()=>{
  for(const short of [false,true])await fixture(async f=>{
    const row=await delayedWitness(f,'cc',16),q=row.information.decision,p=q.context.jointPlan;
    assert.equal(p.horizon,short?5:16);
    close(p.waitOption,short?.27729093833705554:.36265642214145805);
    close(p.buyGain['inspect:s0'],short?.2877792898437529:.34622778811335475);
    close(p.waitSpendProbability,short?.8865847098214286:.9077403697705201);
    assert.equal(q.chosenModel,short?'inspect:s0':'none');
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.domain.snapshot());
    const bad=f.domain.snapshot();
    bad.records.at(-1).information.decision.context.jointPlan.horizon=1;
    fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));
    assert.throws(()=>new api.FileChangeDomain(f.options));
  },jointOptions('cc',short?'joint-short.v1':'joint-horizon.v1'));
});
await test('a shared outcome process makes an otherwise profitable last read wasteful',async()=>{
  for(const independent of [false,true])await fixture(async f=>{
    const r=await delayedWitness(f,'aaaa',1),q=r.information.decision;
    close(q.context.jointPlan.buyGain['inspect:s0'],independent?.3875:-.00625);
    close(r.decision.context.jointGoal.commonProbability,independent?0:.5);
    assert.equal(q.chosenModel,independent?'inspect:s0':'none');
    assert.equal(q.context.jointPlan.waitOption,0);
  },jointOptions('aaaa',independent?'joint-independent.v1':'joint-horizon.v1'));
});
await test('same-turn conditional forecast and paired evidence distinguish agreement, disagreement and masking',async()=>{
  for(const kind of ['agree','disagree','masked','superseded'])await fixture(async f=>{
    const row=await delayedWitness(f,'',4),q=row.information.decision;
    const inspected=q.chosenModel.slice(8);
    assert.ok(scopes.includes(inspected));
    const t=task(0);
    const revise=(s,i,value)=>fs.writeFileSync(path.join(f.root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:i,value,unit:'ms'}));
    for(const s of scopes)revise(s,1,s===inspected||kind==='agree'?-1:17);
    f.time(t.windowEnd);
    const a=(await f.domain.prepareAction(t.id)).decision;
    assert.notEqual(a.chosenModel,inspected);
    close(a.predictions[a.chosenModel],.25);
    if(kind==='superseded')revise(inspected,2,79);
    await f.domain.execute(t.id,'prospective');
    const settled=f.domain.settle(t.id);
    assert.equal(settled.verdict.goalAchieved,kind!=='agree');
    const d=new api.FileChangeDomain(f.options);
    f.time(task(1).windowStart);
    const p=await d.plan({...task(1),remainingTasks:3});
    const j=p.decision.context.jointGoal;
    close(j.commonProbability,kind==='agree'?2/3:kind==='disagree'?0:.5);
    assert.equal(j.pair,kind==='agree'?'miss':kind==='disagree'?'different':'none');
    assert.equal(j.counts.reduce((n,x)=>n+x,0),kind==='agree'||kind==='disagree'?2:1);
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),d.snapshot());
    const bad=d.snapshot();bad.records.at(-1).decision.context.jointGoal.commonProbability=.999;
    fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));
    assert.throws(()=>new api.FileChangeDomain(f.options));
  },{...jointOptions(),...(kind==='masked'?{informationLearning:'action-only-feedback.v1'}:{})});
});
await test('joint planning treats unchanged revisions as goal misses without inventing conditional labels',()=>fixture(async f=>{
  const r=await delayedWitness(f,'',2);
  assert.equal(r.information.decision.chosenModel,'inspect:s0');
  f.time(task(0).windowEnd);
  await f.domain.execute(task(0).id,'ordinary');
  const v=f.domain.settle(task(0).id);
  assert.equal(v.verdict.reason,'unchanged-file');
  assert.deepEqual(f.domain.snapshot().learner.conditionalMemory.observed,{});
  f.time(task(1).windowStart);
  const p=await f.domain.plan({...task(1),remainingTasks:1});
  assert.deepEqual(p.decision.context.jointGoal.counts,[0,1,0,1]);
  close(p.decision.context.jointGoal.commonProbability,2/3);
  assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.domain.snapshot());
},jointOptions()));
await test('the joint finite solver refuses out-of-contract horizons without spending a draw',()=>fixture(async f=>{
  await assert.rejects(f.domain.plan({...task(0),remainingTasks:17}),/joint.*16/);
  assert.equal(f.domain.records().length,0);
  await f.domain.plan({...task(0),remainingTasks:1});
  assert.throws(()=>new api.FileChangeDomain({...f.options,information:'always'}));
},jointOptions()));
await test('joint policy ids separate passive and paid runs even when they both abstain',async()=>{
  const ids=[];
  for(const information of ['none','value'])await fixture(async f=>{
    const d=f.domain, r=await delayedWitness(f,'aaaa',1);
    assert.equal(r.information.decision.chosenModel,'none');
    assert.equal(r.decision.policyVersion,d.currentInformationPolicy().id);
    ids.push(r.decision.policyVersion);
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),d.snapshot());
  },{...jointOptions('aaaa'),information});
  assert.notEqual(ids[0],ids[1]);
});
const temporalOpts=(seq,rule='temporal-safe.v1')=>({...jointOptions('',rule),
  actionEntropy:{...witnessEntropy(''),draw:id=>{
    const ch=seq[Number(id.slice(7))];
    return ch?('ab'.includes(ch)?0:2**48-1):2**47;
  }}});
async function temporalHistory(f,seq,n){
  for(const [i,c] of Array.from(seq).entries()){
    const t={...task(i),phase:'train'};
    f.time(t.windowStart);await f.domain.plan(t);
    f.write(3*i+({a:1,b:3,c:1,d:2})[c]);f.time(t.windowEnd);
    await f.domain.execute(t.id);
    const r=f.domain.settle(t.id);
    assert.equal(r.decision.chosenModel,'ab'.includes(c)?'s0':'s1');
    assert.equal(r.verdict.goalAchieved,'bd'.includes(c));
  }
  const t={...task(seq.length),remainingTasks:n};
  f.time(t.windowStart);return f.domain.plan(t);
}
await test('temporal evidence distinguishes order at equal counts and remembers a past crossing',async()=>{
  for(const [seq,e,p,first] of [['cdcdcdcd',40.73604965209961,.06250000512117053,6],
    ['ccccdddd',2.715740203857422,.5,null],['cdcdcdcdcc',7.806255687583822,.9374999948788295,6]])
    await fixture(async f=>{
      const r=await temporalHistory(f,seq,2);
      const a=r.decision.context.temporalGoal.arms[1];
      close(a.e,e);close(r.decision.predictions.s1,p);assert.equal(a.first,first);
      assert.equal(a.active,first!==null);
      assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.domain.snapshot());
    },temporalOpts(seq));
});
await test('unobserved task gaps propagate both Markov chains without a fabricated negative',()=>fixture(async f=>{
  const r=await temporalHistory(f,'cdaacdc',2),a=r.decision.context.temporalGoal.arms[1];
  assert.equal(a.n,5);close(a.temporal,.9374487576036266);close(a.e,4.977046477573889);
  close(a.forecast,3/7);
},temporalOpts('cdaacdc')));
await test('positive product-coupling price does not imply a positive minimum',async()=>{
  for(const rule of ['temporal-safe.v1','temporal-product.v1'])await fixture(async f=>{
    const q=(await temporalHistory(f,'ccddd',2)).information.decision;
    const v=q.context.temporalPlan.netByScope[0];
    close(v[0],-.37328125);close(v[1],.42828125);close(v[2],.0275);
    assert.equal(q.chosenModel,rule==='temporal-safe.v1'?'none':'inspect:s0');
  },temporalOpts('ccddd',rule));
});
await test('a paid seventh label moves only the successor action across restart',async()=>{
  const seq='bcdcdcd';
  for(const mask of [false,true])await fixture(async f=>{
    const t=task(7),r=await temporalHistory(f,seq,2),q=r.information.decision;
    assert.equal(q.chosenModel,'inspect:s1');
    close(q.context.predictedGain['inspect:s1'],.607890280185217);
    f.time(t.windowEnd);f.write(27);
    const act=(await f.domain.prepareAction(t.id)).decision;
    assert.equal(act.chosenModel,'s0');assert.deepEqual(act.behaviorProbabilities,r.decision.behaviorProbabilities);
    await f.domain.execute(t.id,'prospective');
    assert.equal(f.domain.settle(t.id).verdict.goalAchieved,true);
    f.time(task(8).windowStart);
    const d=new api.FileChangeDomain(f.options);
    const next=await d.plan({...task(8),remainingTasks:1});
    const g=next.decision.context.temporalGoal;
    assert.equal(g.arms[1].first,mask?null:7);assert.equal(g.sources.includes(q.id),!mask);
    assert.equal(next.decision.chosenModel,mask?'s0':'s1');
    assert.equal(next.information.decision.chosenModel,'none');
    f.time(task(8).windowEnd);f.write(29);
    await d.execute(task(8).id,'ordinary');
    assert.equal(d.settle(task(8).id).verdict.goalAchieved,!mask);
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),d.snapshot());
    const bad=d.snapshot();bad.records.at(-1).decision.context.temporalGoal.arms[1].peak=123;
    fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));
    assert.throws(()=>new api.FileChangeDomain(f.options));
  },{...temporalOpts(seq),...(mask?{informationLearning:'action-only-feedback.v1'}:{})});
});
await test('no terminal purchase, no reward for a closed action and no learning from a superseded inspection',async()=>{
  const seq='bcdcdcd';
  for(const kind of ['terminal','closed','superseded','same'])await fixture(async f=>{
    const t=task(7),r=await temporalHistory(f,seq,kind==='terminal'?1:2);
    const q=r.information.decision;
    if(kind==='terminal'){
      assert.equal(q.chosenModel,'none');assert.equal(q.context.temporalPlan.horizon,1);
      close(q.context.predictedGain['inspect:s1'],-.4);return;
    }
    if(kind==='closed'){
      f.time(t.deadlineAt+1);f.domain.settle(t.id);f.domain.closeUnexecuted(t.id,'deadline');
    }else{
      f.time(t.windowEnd);f.write(27);
      await f.domain.prepareAction(t.id);
      if(kind==='superseded')f.write(29);
      await f.domain.execute(t.id);f.domain.settle(t.id);
    }
    f.time(task(8).windowStart);
    const d=new api.FileChangeDomain(f.options);
    const p=(await d.plan({...task(8),remainingTasks:1})).decision.context.temporalGoal;
    assert.equal(p.tick,8);assert.equal(p.arms[1].n,kind==='same'?7:6);
    assert.equal(p.arms[0].n,kind==='same'||kind==='closed'?1:2);
    assert.equal(p.sources.includes(q.id),false);
  },kind==='same'?{...temporalOpts(seq),actionEntropy:{...temporalOpts(seq).actionEntropy,
    draw:(id,s)=>id==='memory-7'?2**48-1:temporalOpts(seq).actionEntropy.draw(id,s)}}:temporalOpts(seq));
});
const archiveHistory='acacacac';
const archiveOptions=(seq=archiveHistory,rule='archived-value.v1')=>temporalOpts(seq,rule);
await test('archived paired returns price a different file without changing current action or sampling law',async()=>{
  for(const [rule,selected,net] of [['archived-value.v1','inspect:s1',3.023991599440991],
    ['archived-shift.v1','none',-.35735703085937687],['temporal-safe.v1','none',null]]){
    await fixture(async f=>{
      const r=await temporalHistory(f,archiveHistory,16),q=r.information.decision;
      assert.equal(q.chosenModel,selected);
      if(net===null)return;
      const p=q.context.temporalPlan;
      assert.equal(p.horizon,16);assert.equal(p.currentActionLocked,true);
      assert.equal(p.archive.kind,'empty');
      assert.equal(p.archive.cells[1].blocks,2);assert.equal(p.archive.cells[1].samples,14);
      close(p.archive.cells[1].net,net);close(q.context.predictedGain['inspect:s1'],net);
      if(selected!=='none'){
        close(q.context.predictedGain['inspect:s0'],-.2876631587655073);
        close(p.archive.cells[1].minimum,3.7579782207031385);
        assert.equal(p.archive.digest,'2a7dce7d72f070e845dd145b04c6529412d1b21480d37ef193703979d6d8edb4');
      }
      assert.deepEqual(q.behaviorProbabilities,{none:Number(selected==='none'),'inspect:s0':0,'inspect:s1':Number(selected!=='none')});
      assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.domain.snapshot());
    },archiveOptions(archiveHistory,rule));
  }
});
await test('archive has no authority outside a complete supported history or on the final task',async()=>{
  for(const [seq,h,reason] of [['acac',16,'clock'],['acacacacacacacac',8,'clock'],
      ['acacacacacacacacacacaca',1,'terminal'],['cdcdcdcd',16,'temporal'],['acacacbd',16,'value']]){
    await fixture(async f=>{
      const q=(await temporalHistory(f,seq,h)).information.decision;
      assert.equal(q.chosenModel,'none');
      assert.equal(q.context.temporalPlan.archive.reason,reason);
    },archiveOptions(seq));
  }
  await fixture(async f=>{
    const t={...task(0),phase:'train'};
    await f.domain.plan(t);f.time(t.deadlineAt+1);f.domain.settle(t.id);f.domain.closeUnexecuted(t.id,'deadline');
    for(let i=1;i<8;i++){
      const w={...task(i),phase:'train'};
      f.time(w.windowStart);await f.domain.plan(w);f.write(i*3+1);
      f.time(w.windowEnd);await f.domain.execute(w.id);f.domain.settle(w.id);
    }
    f.time(task(8).windowStart);
    const q=(await f.domain.plan({...task(8),remainingTasks:16})).information.decision;
    assert.equal(q.chosenModel,'none');assert.equal(q.context.temporalPlan.archive.reason,'incomplete');
  },archiveOptions());
});
await test('archive declines a late bin backed by only one time block',()=>fixture(async f=>{
  const d=f.domain;
  await temporalHistory(f,archiveHistory,16);
  for(let i=8;i<16;i++){
    const w=task(i);
    f.time(w.windowStart);
    if(i>8)await d.plan({...w,remainingTasks:24-i});
    f.write(i*3+1);f.time(w.windowEnd);
    await d.execute(w.id);d.settle(w.id);
  }
  d.activateInformationPolicy({id:'late-read',information:'value',expectedPreviousId:d.currentInformationPolicy().id});
  f.time(task(16).windowStart);
  const q=(await d.plan({...task(16),remainingTasks:8})).information.decision;
  assert.equal(q.chosenModel,'none');
  assert.equal(q.context.temporalPlan.archive.cells[1].blocks,1);
  assert.equal(q.context.temporalPlan.archive.reason,'support');
  assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),d.snapshot());
},{...archiveOptions(),information:'none'}));
await test('archived credit respects the earlier action distribution, additional evidence and recovery',async()=>{
  for(const masked of [false,true])await fixture(async f=>{
    const r=await temporalHistory(f,archiveHistory,16),q=r.information.decision;
    const w=task(8);
    f.time(w.windowEnd);f.write(26);
    const a=(await f.domain.prepareAction(w.id)).decision;
    assert.equal(a.chosenModel,'s0');assert.deepEqual(a.behaviorProbabilities,r.decision.behaviorProbabilities);
    assert.equal(a.context.response.redirected,false);
    await f.domain.execute(w.id,'ordinary');
    assert.equal(f.domain.settle(w.id).verdict.goalAchieved,false);
    const d=new api.FileChangeDomain(f.options);
    f.time(task(9).windowStart);
    const p=(await d.plan({...task(9),remainingTasks:15})).decision;
    assert.equal(p.context.temporalGoal.sources.includes(q.id),!masked);
    close(p.predictions.s1,masked?1/6:2/7);
    const cp=d.snapshot();
    cp.records[8].information.decision.context.temporalPlan.archive.cells[1].net=-4;
    fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(cp));
    assert.throws(()=>new api.FileChangeDomain(f.options));
  },{...archiveOptions(),...(masked?{informationLearning:'action-only-feedback.v1'}:{})});
});
await test('learned return symmetrically follows candidate role and first-read control ignores the price',async()=>{
  for(const [seq,rule,buy] of [['aaacaaaa','archived-value.v1','inspect:s0'],
    ['aaaaaadd','archived-value.v1','none'],['aaaaaadd','archived-first.v1','inspect:s0']]){
    await fixture(async f=>{
      const q=(await temporalHistory(f,seq,16)).information.decision;
      assert.equal(q.chosenModel,buy);
      if(rule==='archived-first.v1')assert.equal(q.context.temporalPlan.archive.reason,'scheduled');
    },archiveOptions(seq,rule));
  }
});

// B118. With one rescued goal the final two actions can still lose two.
// The no-read controller stays on s0, even after the paid redirect.
async function suffixWitness(rule,penultimate,finish,inspect=-1,stale=false,corrupt=false){
  let result;
  await fixture(async f=>{
    let domain=f.domain;
    const out=[],suffix=[],decisions=[];
    const write=(i,x,y)=>[x,y].forEach((value,j)=>fs.writeFileSync(path.join(f.root,'input','s'+j+'.txt'),
      JSON.stringify({schema:'config.v1',revision:i,value,unit:'ms'})));
    for(let i=0;i<7;i++){
      const w=i<4?{...task(i),phase:'train'}:{...task(i),remainingTasks:7-i};
      f.time(w.windowStart);
      const r=await domain.plan(w);
      if(i>=4){
        decisions.push(r.decision);
        suffix.push(r.decision.context.suffix);
        if(i===4){
          assert.equal(r.information.decision.chosenModel,'inspect:s0');
          close(r.information.decision.context.referencePlan.buyGain,1.377466385322459);
        }
      }
      f.time(w.windowEnd);
      const bits=i<4?[i?42:-1,-1]:i===4?[inspect,42]:i===5?penultimate:finish;
      write(i+1,...bits);
      await domain.prepareAction(w.id);
      if(i===4&&stale)write(99,42,42);
      await domain.execute(w.id,i%2?'ordinary':'prospective');
      const row=domain.settle(w.id);
      if(i>=4)out.push([row.decision.chosenModel,row.verdict.goalAchieved]);
      if(i>=4){
        const state=domain.snapshot();
        domain=new api.FileChangeDomain(f.options);
        assert.deepEqual(domain.snapshot(),state);
      }
    }
    if(corrupt){
      const state=domain.snapshot();
      for(const field of ['priorDecision','decision'])
        state.records[6][field].context.suffix.reason='use';
      fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(state));
      assert.throws(()=>new api.FileChangeDomain(f.options));
    }
    result={out,suffix,decisions};
  },{...refOptions('aaaa',rule),conditionalMemory:tracking});
  return result;
}
await test('terminal deviation can erase a verified rescue twice without a guard',async()=>{
  const bad=[[42,-1],[42,-1]];
  const base=await suffixWitness('reference-ungated.v1',...bad);
  assert.deepEqual(base.out,[['s1',true],['s0',true],['s0',true]]);
  const free=await suffixWitness('suffix-free.v1',...bad);
  assert.deepEqual(free.out,[['s1',true],['s1',false],['s1',false]]);
});
await test('terminal protection follows the possible reference success without reading its hidden label',async()=>{
  for(const hidden of [-1,42]){
    const {out,suffix,decisions}=await suffixWitness('reference-suffix.v1',[hidden,-1],[42,-1],-1,false,true);
    assert.deepEqual(out,[['s1',true],['s1',false],['s0',true]]);
    assert.equal(suffix[1].reason,'use');
    assert.equal(suffix[2].reason,'protect');
    assert.equal(suffix[2].assumedSuccess,'s0');
    assert.equal(suffix[2].priorDecisionId,decisions[1].id);
    assert.equal(decisions[2].context.actionDistribution.preferred,'s0');
    assert.equal(suffix[2].applied,false);
  }
});
await test('a verified successful deviation permits the last experiment',async()=>{
  const {out,suffix}=await suffixWitness('reference-suffix.v1',[-1,42],[-1,42]);
  assert.deepEqual(out,[['s1',true],['s1',true],['s1',true]]);
  assert.equal(suffix[2].reason,'use');
});
await test('superseded or duplicate reads cannot finance a suffix change',async()=>{
  for(const stale of [false,true]){
    const {suffix}=await suffixWitness('reference-suffix.v1',[42,-1],[42,-1],stale?-1:42,stale);
    assert.deepEqual(suffix,[undefined,undefined,undefined]);
  }
});
await test('missing penultimate execution leaves no fictitious reference outcome and does not block recovery',async()=>{
  await fixture(async f=>{
    const d=f.domain;
    const a={...task(0),remainingTasks:3};
    await d.plan(a);f.time(a.windowEnd);f.write(2);
    const first=await d.prepareAction(a.id);
    assert.equal(first.decision.chosenModel,'s1');
    await d.execute(a.id);
    assert.equal(d.settle(a.id).verdict.goalAchieved,true);
    const b={...task(1),remainingTasks:2};
    f.time(b.windowStart);await d.plan(b);f.time(b.deadlineAt+1);d.closeUnexecuted(b.id,'deadline');
    f.time(task(2).windowStart);
    const p=(await d.plan({...task(2),remainingTasks:1})).decision;
    assert.equal(p.context.suffix.reason,'unresolved');
    assert.equal(p.context.suffix.assumedSuccess,null);
    assert.equal(p.context.suffix.applied,false);
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),d.snapshot());
  },{...refOptions('','reference-suffix.v1'),conditionalMemory:tracking});
});

// A verified gain is a pathwise constraint. The first unsafe action even
// succeeds in the four-window witness. Its hidden alternative changes the
// future no-read ranking. See phase3-batch119/counter.py.
async function viabilityWitness(rule, windows, corrupt=false){
  const rows=[],proofs=[];
  await fixture(async f=>{
    let d=f.domain;
    const stream=[[0,0],[1,0],[1,0],[0,1],...windows];
    for(const [i,bits] of stream.entries()){
      const w=i<3?{...task(i),phase:'train'}:{...task(i),remainingTasks:stream.length-i};
      f.time(w.windowStart);
      const p=await d.plan(w);
      if(i>=4)proofs.push(p.decision.context.suffix);
      f.time(w.windowEnd);
      bits.forEach((hit,j)=>fs.writeFileSync(path.join(f.root,'input','s'+j+'.txt'),
        JSON.stringify({schema:'config.v1',revision:i+1,value:hit?42:-1,unit:'ms'})));
      await d.prepareAction(w.id);
      await d.execute(w.id,i%2?'ordinary':'prospective');
      const row=d.settle(w.id);
      if(i>=3)rows.push([row.decision.chosenModel,Number(row.verdict.goalAchieved)]);
      if(i>=3){
        const state=d.snapshot();
        d=new api.FileChangeDomain(f.options);
        assert.deepEqual(d.snapshot(),state);
      }
    }
    if(corrupt){
      const state=d.snapshot();
      for(const key of ['priorDecision','decision'])
        state.records[4][key].context.suffix.viability.safe=['s0','s1'];
      fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(state));
      assert.throws(()=>new api.FileChangeDomain(f.options));
    }
  },{...refOptions('aaa',rule),conditionalMemory:tracking});
  return {rows,proofs};
}
await test('four decisions left: an immediate hit can make future protection impossible',async()=>{
  const tape=[[1,1],[0,0],[1,0],[1,0]];
  const base=await viabilityWitness('reference-ungated.v1',tape);
  assert.deepEqual(base.rows,[['s1',1],['s0',1],['s1',0],['s0',1],['s0',1]]);
  const free=await viabilityWitness('viable-free.v1',tape);
  assert.deepEqual(free.rows,[['s1',1],['s1',1],['s1',0],['s1',0],['s1',0]]);
  const guard=await viabilityWitness('reference-viable.v1',tape,true);
  assert.deepEqual(guard.rows,base.rows);
  assert.deepEqual(guard.proofs[0].viability,{remaining:4,worlds:1,minimum:1,maximum:1,safe:['s0']});
  assert.equal(guard.proofs[0].reason,'protect');
});
await test('three decisions left: an early deviation can add a later goal without using the hidden outcome',async()=>{
  const pairs=[];
  for(const hidden of [0,1]){
    const tape=[[hidden,0],[0,1],[1,0]];
    const {rows,proofs}=await viabilityWitness('reference-viable.v1',tape);
    assert.deepEqual(rows,[['s1',1],['s1',0],['s1',1],['s0',1]]);
    assert.deepEqual(proofs[0].viability.safe,['s0','s1']);
    assert.equal(proofs[1].viability.worlds,2);
    assert.equal(proofs[1].viability.minimum,0);
    pairs.push(proofs.map(p=>p.viability));
    if(!hidden)assert.deepEqual((await viabilityWitness('reference-ungated.v1',tape)).rows,
      [['s1',1],['s0',0],['s1',1],['s1',0]]);
  }
  assert.deepEqual(pairs[0],pairs[1]);
});
await test('a content mismatch cannot become a hypothetical invalid configuration',async()=>{
  await fixture(async f=>{
    const d=f.domain;
    const a={...task(0),remainingTasks:3};
    await d.plan(a);f.time(a.windowEnd);f.write(2);
    await d.prepareAction(a.id);
    await d.execute(a.id);
    assert.equal(d.settle(a.id).verdict.goalAchieved,true);
    const b={...task(1),remainingTasks:2};
    f.time(b.windowStart);await d.plan(b);f.time(b.windowEnd);f.write(3);
    await d.execute(b.id);
    f.write(4); // Change both files between the tool and its verifier.
    const result=d.settle(b.id);
    assert.equal(result.verdict.reason,'artifact-content-mismatch');
    assert.equal(result.verdict.goalAchieved,false);
    assert.equal(result.verdict.conditionalEligible,false);
    f.time(task(2).windowStart);
    const p=(await d.plan({...task(2),remainingTasks:1})).decision;
    assert.equal(p.context.suffix.reason,'unresolved');
    assert.equal(p.context.suffix.viability,undefined);
    assert.equal(p.context.suffix.applied,false);
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),d.snapshot());
  },{...refOptions('','reference-viable.v1'),conditionalMemory:tracking});
});

await test('audit lottery freezes the 48-bit stopping hazard before file arrival, including no purchase',async()=>{
  const G=2**48;
  for(const buy of [true,false]){
    let n=0;
    await fixture(async f=>{
      let domain=f.domain;
      for(let i=0;i<24;i++){
        const w=i<8?{...task(i),phase:'train'}:{...task(i),remainingTasks:24-i};
        f.time(w.windowStart);
        const a=await domain.plan(w),q=a.information.decision;
        if(i>=8&&(!buy||i<=9)){
          const cut=Math.floor(G/(25-i)),p=cut/G;
          const key='inspect:'+a.decision.context.actionDistribution.preferred;
          assert.deepEqual(q.behaviorProbabilities,{none:1-p,[key]:p});
          assert.equal(q.context.randomization.numerator,cut-Number(buy&&i===9));
          assert.equal(q.context.auditOffer.cut,cut);
          assert.equal(q.chosenModel,buy&&i===9?key:'none');
          assert.equal(q.context.auditOffer.cell,(a.decision.context.actionDistribution.preferred===domain.snapshot().records[i-1].decision.chosenModel?'stay':'switch')+
            (domain.snapshot().records[i-1].verdict.goalAchieved?'-hit':'-miss'));
        }else assert.equal(q.context.randomization,undefined);
        f.time(w.windowEnd);f.write(i+1);
        await domain.prepareAction(w.id);
        await domain.execute(w.id,i%2?'prospective':'ordinary');
        domain.settle(w.id);
        if(i===8||i===9||i===23){
          const state=domain.snapshot(),before=n;
          domain=new api.FileChangeDomain(f.options);
          assert.equal(n,before);
          assert.deepEqual(domain.snapshot(),state);
        }
      }
      assert.equal(n,buy?2:16);
      const state=domain.snapshot();
      assert.equal(state.records.reduce((sum,r)=>sum+r.information.attempts,0),Number(buy));
      state.records[8].information.decision.context.auditOffer.cut++;
      fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(state));
      assert.throws(()=>new api.FileChangeDomain(f.options));
    },{...refOptions('','audit-lottery.v1'),conditionalMemory:tracking,
      informationEntropy:{method:'host-uniform-48.v1',sourceId:'audit-test',draw:id=>{
        const i=Number(id.slice(7));n++;
        return Math.floor(G/(25-i))-Number(buy&&i===9);
      }}});
  }
});

await test('timing offers are bound to the previous verified result and remaining quota',async()=>{
  await fixture(async f=>{
    const d=f.domain;
    for(let i=0;i<24;i++){
      const w=i<8?{...task(i),phase:'train'}:{...task(i),remainingTasks:24-i};
      f.time(w.windowStart);
      const row=await d.plan(w);
      if(i>=8){
        const q=row.information.decision,offer=q.context.auditOffer;
        assert.equal(offer.cell,'stay-hit');
        assert.equal(offer.previousDecisionId,d.snapshot().records[i-1].decision.id);
        close(offer.rawForecast,0.189572192513369);
        const z=row.decision.predictions;
        const grid=2**48,middle=(Math.floor(grid*19/20)-Math.floor(grid/20))/grid;
        const bound=middle*Math.min(1-z.s0,z.s1);
        close(offer.forecast,bound);
        close(offer.upper,bound);
        if(i===8)close(offer.forecast,0.15946130903563935);
        if(i===23)close(offer.forecast,0.08266514259528357);
        close(offer.buyGain,10.5*bound-.4);
        assert.equal(q.chosenModel,i===23?'inspect:s0':'none');
        assert.equal(offer.reason,i===23?'buy':'wait');
        if(i===18)assert.ok(Math.abs(offer.waitOption-1.598034)<1e-6);
        assert.equal(q.context.randomization,undefined);
      }
      f.time(w.windowEnd);
      for(const [j,s] of scopes.entries())fs.writeFileSync(path.join(f.root,'input',s+'.txt'),
        JSON.stringify({schema:'config.v1',revision:i+1,value:j?-1:42,unit:'ms'}));
      await d.prepareAction(w.id);await d.execute(w.id);
      assert.equal(d.settle(w.id).verdict.goalAchieved,true);
    }
    const state=d.snapshot();
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),state);
    state.records[23].information.decision.context.auditOffer.previousDecisionId=state.records[17].decision.id;
    fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(state));
    assert.throws(()=>new api.FileChangeDomain(f.options));
  },{...refOptions('aaaaaaaa','audit-learned.v1'),conditionalMemory:tracking});
});
await test('out-of-contract audit histories explicitly abstain',async()=>{
  await fixture(async f=>{
    const r=await f.domain.plan({...task(0),remainingTasks:16});
    const q=r.information.decision;
    assert.equal(q.context.auditOffer.reason,'unsupported');
    assert.deepEqual(q.candidates,['none']);assert.deepEqual(q.behaviorProbabilities,{none:1});
    assert.equal(q.context.randomization,undefined);
  },{...refOptions('','audit-lottery.v1'),conditionalMemory:tracking,
    informationEntropy:{method:'host-uniform-48.v1',sourceId:'unused',draw:()=>{throw Error('unexpected draw');}}});
});
// The first target stop is 13. If the logger passes there, all target
// mass is spent even though the physical quota is still available.
for(const rule of ['audit-mixture.v1','audit-uniform-viable.v1']){
  await test(rule+' commits a single target, retains wait support, and never redraws',async()=>{
    const grid=2**48, targeted=rule==='audit-mixture.v1';
    const successes=['10','01','11','11','11','00','10','10','01','11','01','01','11','11','11','10'];
    const cut=i=>{
      const n=1+(targeted&&i===13?51:0),d=25-i+(targeted&&i<=13?51:0);
      return Number(BigInt(n)*BigInt(grid)/BigInt(d));
    };
    let draws=0;
    await fixture(async f=>{
      let d=f.domain;
      for(let i=0;i<16;i++){
        const w=i<8?{...task(i),phase:'train'}:{...task(i),remainingTasks:24-i};
        f.time(w.windowStart);
        const r=await d.plan(w),q=r.information.decision;
        if(i>=8&&i<=14){
          const offer=q.context.auditOffer;
          assert.equal(offer.pending,i<=13);
          assert.equal(offer.proposal,i===13);
          assert.equal(offer.cut,cut(i));
          assert.equal(offer.suffixWindows,4);
          const key='inspect:'+offer.preferred;
          assert.deepEqual(q.behaviorProbabilities,{none:1-cut(i)/grid,[key]:cut(i)/grid});
          assert.equal(q.chosenModel,i===14?key:'none');
        }else assert.equal(q.context.randomization,undefined);
        f.time(w.windowEnd);
        for(const [j,s] of scopes.entries())fs.writeFileSync(path.join(f.root,'input',s+'.txt'),
          JSON.stringify({schema:'config.v1',revision:i+1,value:successes[i][j]==='1'?42:-1,unit:'ms'}));
        await d.prepareAction(w.id);
        await d.execute(w.id,i%2?'ordinary':'prospective');
        d.settle(w.id);
        if(i===13||i===14){
          const state=d.snapshot(),before=draws;
          d=new api.FileChangeDomain(f.options);
          assert.equal(draws,before);
          assert.deepEqual(d.snapshot(),state);
        }
      }
      assert.equal(draws,7);
      const state=d.snapshot();
      state.records[13].information.decision.context.auditOffer.proposal=false;
      fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(state));
      assert.throws(()=>new api.FileChangeDomain(f.options));
    },{...refOptions('',rule),conditionalMemory:tracking,
      actionEntropy:{...witnessEntropy(''),draw:id=>id==='memory-6'?0:id==='memory-12'?grid-1:grid/2},
      informationEntropy:{method:'host-uniform-48.v1',sourceId:'mixture-test',draw:id=>{
        const i=Number(id.slice(7));draws++;
        return cut(i)-Number(i===14);
      }}});
  });
}
await test('margin forecast distinguishes two accepted configurations and never reads an unselected label',async()=>{
  const trial=async(value,hidden)=>{
    let result;
    await fixture(async f=>{
      const d=f.domain,w={...task(0),phase:'train'};
      f.time(w.windowStart);await d.plan(w);f.time(w.windowEnd);
      for(const [j,s] of scopes.entries())fs.writeFileSync(path.join(f.root,'input',s+'.txt'),
        JSON.stringify({schema:'config.v1',revision:1,value:j?hidden:value,unit:'ms'}));
      await d.execute(w.id);assert.equal(d.settle(w.id).verdict.goalAchieved,true);
      f.time(task(1).windowStart);
      const p=(await d.plan({...task(1),remainingTasks:2})).decision;
      result=p.predictions;
      const g=p.context.temporalGoal;
      assert.equal(g.version,'margin-goal.v1');assert.equal(g.sources.length,1);
      assert.deepEqual(g.counts[1],[0,0,0,0]);
      const k=value<=800?0:1,a=[80,108][k]/508,b=[185,184][k]/580;
      close(result.s0,(a*188/508+b*369/580)/(a+b));
      close(result.s1,(188/508+369/580)/2);
    },temporalOpts('b','margin-probe.v1'));
    return result;
  };
  const x=await trial(800,700),y=await trial(801,700);
  assert.ok(x.s0>y.s0);assert.deepEqual(x,await trial(800,1337));
});
await test('margin probe charges the full price and values changes on separate successor windows',async()=>{
  for(const long of [false,true])await fixture(async f=>{
    const r=await temporalHistory(f,'',16),q=r.information.decision;
    const p=q.context.temporalPlan;
    assert.equal(q.chosenModel,'none');
    assert.equal(p.horizon,long?15:2);
    assert.equal(p.currentActionLocked,true);assert.equal(p.returnBoundClaimed,false);
    close(q.context.predictedGain['inspect:s1'],10.5*(long?.028061172483611695:.007512834468454276)-.4);
    assert.deepEqual(q.behaviorProbabilities,{none:1,'inspect:s0':0,'inspect:s1':0});
  },temporalOpts('',long?'margin-horizon.v1':'margin-probe.v1'));
});
await test('the paid margin can affect only later actions and must agree with the settled revision',async()=>{
  for(const mask of [false,true])await fixture(async f=>{
    const r=await temporalHistory(f,'bbbbbbbb',16);
    const q=r.information.decision,d=f.domain;
    assert.equal(q.chosenModel,'inspect:s1');
    const w=task(8);f.time(w.windowEnd);
    for(const [j,s] of scopes.entries())fs.writeFileSync(path.join(f.root,'input',s+'.txt'),
      JSON.stringify({schema:'config.v1',revision:88,value:j?600:1450,unit:'ms'}));
    const a=await d.prepareAction(w.id);
    assert.deepEqual(a.decision.behaviorProbabilities,r.decision.behaviorProbabilities);
    await d.execute(w.id,'prospective');d.settle(w.id);
    const restored=new api.FileChangeDomain(f.options);assert.deepEqual(restored.snapshot(),d.snapshot());
    f.time(task(9).windowStart);
    const next=await restored.plan({...task(9),remainingTasks:15});
    const g=next.decision.context.temporalGoal;
    assert.deepEqual(g.counts[1],[Number(!mask),0,0,0]);
    assert.equal(g.sources.includes(q.id),!mask);
    const bad=restored.snapshot();bad.records.at(-1).decision.context.temporalGoal.counts[1][0]++;
    fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));
    assert.throws(()=>new api.FileChangeDomain(f.options));
  },{...temporalOpts('bbbbbbbb','margin-first.v1'),...(mask?{informationLearning:'action-only-feedback.v1'}:{})});
});
await test('margin ablations cannot activate paid learning via policy revisions',async()=>{
  for(const mode of ['frozen','reset','shuffled'])await fixture(async f=>{
    const d=f.domain,prior=d.currentInformationPolicy();
    const revision={id:'enable-paid',information:'value',expectedPreviousId:prior.id};
    assert.throws(()=>d.describeInformationPolicy('value'),/margin/);
    assert.throws(()=>d.activateInformationPolicy(revision),/margin/);
    assert.deepEqual(d.currentInformationPolicy(),prior);
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),d.snapshot());
  },{...temporalOpts('','margin-first.v1'),mode,information:'none',
    ...(mode==='shuffled'?{feedbackAblation:'observed-scope-permutation.v1'}:{})});
});
await test('a superseded margin observation cannot enter posterior counts',async()=>{
  await fixture(async f=>{
    const r=await temporalHistory(f,'bbbbbbbb',16);
    const w=task(8),d=f.domain;
    f.time(w.windowEnd);
    f.write(30);
    await d.prepareAction(w.id);
    f.write(31);
    await d.execute(w.id);
    d.settle(w.id);
    f.time(task(9).windowStart);
    const next=await d.plan({...task(9),remainingTasks:15});
    const g=next.decision.context.temporalGoal;
    assert.equal(g.sources.includes(r.information.decision.id),false);
    assert.deepEqual(g.counts[1],[0,0,0,0]);
    assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),d.snapshot());
  },temporalOpts('bbbbbbbb','margin-first.v1'));
});
await test('responsive margin price accounts for the option to wait and the first post-read update',async()=>{
  for(const h of [1,2])await fixture(async f=>{
    const row=await temporalHistory(f,'',h),q=row.information.decision;
    const p=q.context.temporalPlan;
    assert.equal(p.currentActionLocked,false);
    assert.equal(p.horizon,h);
    close(p.wait,h===1?.5031428183546023:1.193181509037478);
    close(p.base,h===1?.5031428183546023:1.0222210807250094);
    close(p.purchase[0],h===1?.7281339287781138:1.2499343176446722);
    close(q.predictions['inspect:s0'],.7281339287781138);
    close(q.context.predictedGain['inspect:s0'],h===1?1.962406659446871:.19590449037553936);
    assert.equal(q.chosenModel,'inspect:s0');
  },temporalOpts('','margin-response.v1'));
});
await test('response and masked control share the redirect, only the extra verified failure can alter future beliefs',async()=>{
  for(const mask of [false,true])await fixture(async f=>{
    const r=await temporalHistory(f,'',2),w=task(0),d=f.domain;
    const q=r.information.decision;
    f.time(w.windowEnd);
    for(const [j,s] of scopes.entries())fs.writeFileSync(path.join(f.root,'input',s+'.txt'),
      JSON.stringify({schema:'config.v1',revision:1,value:j?980:1420,unit:'ms'}));
    const a=await d.prepareAction(w.id);
    assert.equal(a.decision.chosenModel,'s1');
    assert.equal(a.decision.context.response.reference,'s0');
    assert.equal(a.decision.context.response.redirected,true);
    assert.equal(a.decision.context.actionLawSource,undefined);
    await d.execute(w.id,'ordinary');assert.equal(d.settle(w.id).verdict.goalAchieved,true);
    const restored=new api.FileChangeDomain(f.options);
    assert.deepEqual(restored.snapshot(),d.snapshot());
    f.time(task(1).windowStart);
    const next=await restored.plan({...task(1),remainingTasks:1});
    const g=next.decision.context.temporalGoal;
    assert.deepEqual(g.counts,[[0,0,0,Number(!mask)],[0,1,0,0]]);
    assert.equal(g.sources.includes(q.id),!mask);
    assert.deepEqual(next.information.decision.candidates,['none']);
    const state=restored.snapshot();state.records[0].information.decision.context.temporalPlan.wait+=.1;
    fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(state));
    assert.throws(()=>new api.FileChangeDomain(f.options));
  },{...temporalOpts('','margin-response.v1'),...(mask?{informationLearning:'action-only-feedback.v1'}:{})});
});
const report={suite:'file-task-memory',results,counterexample},arg=process.argv.indexOf('--report');if(arg>=0)fs.writeFileSync(process.argv[arg+1],JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));if(results.some(x=>!x.passed))process.exitCode=1;
