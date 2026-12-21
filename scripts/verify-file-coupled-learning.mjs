// node --import tsx scripts/verify-file-coupled-learning.mjs
import assert from 'node:assert/strict';
import { FileTaskMemory } from '../src/runtime/file-task-memory.ts';
import { FileChangeLearner } from '../src/runtime/file-change-learner.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {FileChangeDomain} from '../src/runtime/file-change-domain.ts';
import {compileFileChangeSkill} from '../src/runtime/file-change-skill.ts';
import {exportFileTrajectory} from '../src/runtime/file-trajectory-bridge.ts';
import {scoreFileTrajectory,compareFileTrajectories} from './score-file-trajectory.mjs';

const scopes = ['a', 'b'];
const memory = { version: 'coupled-task-evidence.v1', halfLifeTasks: 4 };
const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-12, a+' differs from '+b);

// A -> B -> A counterexample. The v1 gate sticks to b even after all
// the new local observations say that b no longer works.
const legacy = new FileChangeLearner(scopes,'adaptive',11,'valid-config','task-window',undefined,
  {version:'discounted-task-evidence.v1',halfLifeTasks:4},'epsilon-uniform-48.v1');
const stuck = legacy.snapshot();
stuck.adaptiveRegime = { version:'adaptive-regime.v1', window:2, observations:2, failures:2, active:true,
  reason:'prequential-brier-gate.v1', openedAt:1, preferred:'b' };
Object.assign(stuck.conditionalMemory, {tick:10, taskAt:2, arms:{a:{successes:5,failures:0},b:{successes:0,failures:5}}});
legacy.restore(stuck);
const old = legacy.choose(3,'eval',2**47);
assert.ok(old.predictions.a > old.predictions.b);
assert.equal(old.chosen, 'b');

const filter = new FileTaskMemory(scopes, memory);
filter.advance(1);
close(filter.predict('a'), .5);
filter.observe('a',true,1);
close(filter.predict('b'), .5);
filter.observe('b',false,1);
const one = filter.snapshot();
filter.observe('b',false,1);
assert.deepEqual(filter.snapshot(), one);
assert.throws(()=>filter.observe('b',true,1));
const frozen = filter.predict('a',true);
filter.advance(2);
close(filter.predict('a'),frozen);
close(filter.predict('b'),1-frozen);
assert.ok(frozen > .8);
filter.observe('a',false,2);
assert.ok(filter.predict('b') > .5, 'one reversal should change belief about an unobserved peer');
filter.observe('b',true,2);
filter.advance(3);
assert.ok(filter.predict('b') > filter.predict('a'));
filter.observe('a',true,3);
filter.observe('b',false,3);
filter.advance(4);
assert.ok(filter.predict('a') > filter.predict('b'));
const recovered = new FileTaskMemory(scopes,memory);
recovered.restore(filter.snapshot());
assert.deepEqual(recovered.snapshot(),filter.snapshot());
assert.throws(()=>recovered.restore({...one,observed:{a:false,b:false}}));
assert.throws(()=>new FileTaskMemory(['only'],memory));

assert.throws(()=>new FileTaskMemory(['b','a'],memory).restore(one));
assert.throws(()=>recovered.restore({...one,mass:Array(12).fill(0)}));
assert.throws(()=>recovered.restore({...one,mass:Array(12).fill(NaN)}));
close(frozen,1-2*(1-0.8408964152537146)/3);

// Independent enumeration, without the planner or the runtime transition
// kernel. Infer the full successor table from each of the twelve cells.
// The initial eight training windows have 5 changes of a and 8 of b.
function referenceGain(prior,read,reverse=false){
  const cells=prior.context.conditionalEvidence.mass;
  const keep=0.8408964152537146;
  const bit=(i,j)=>Boolean(i&(j===0?2:1));
  const grid=2**48;
  const pA=best=>Math.floor((best===0?19:1)*grid/20)/grid;
  let gain=-.4;
  for(const changed of [0,1,2,3])for(const chosen of [0,1]){
    const changeProb=(bit(changed,0)?.6:.4)*(bit(changed,1)?.9:.1);
    const nextChange=[(6+Number(bit(changed,0)))/11,(9+Number(bit(changed,1)))/11];
    const values=cells.map((p,i)=>{
      const prob=[0,0];
      for(let j=0;j<12;j++){
        const mode=Math.floor(j/4);
        const same=Number(bit(i,0)===bit(j,0))+Number(bit(i,1)===bit(j,1));
        const dynamics=mode===0?Number(same===2):mode===1?keep**same*(1-keep)**(2-same):
          same===2?keep:same===0?1-keep:0;
        const pMode=(1-keep)/3+keep*Number(Math.floor(i/4)===mode);
        for(const k of [0,1])if(bit(j,k))prob[k]+=pMode*dynamics;
      }
      return prob.map((v,k)=>v*nextChange[k]);
    });
    for(const [i,p] of cells.entries()){
      const preference=measured=>{
        const goals=[0,0];
        for(const [j,weight] of cells.entries()){
          if(measured.some(k=>bit(changed,k)&&bit(i,k)!==bit(j,k)))continue;
          for(const s of [0,1])goals[s]+=weight*values[j][s];
        }
        return Number(goals[1]>goals[0]);
      };
      const shift=pA(preference([chosen,read]))-pA(preference([chosen]));
      const goals=reverse?values[i].map((v,k)=>nextChange[k]-v):values[i];
      gain+=10.5*changeProb*prior.behaviorProbabilities[scopes[chosen]]*p*shift*(goals[0]-goals[1]);
    }
  }
  return gain;
}

const base=1_000_000, step=3000;
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'file-coupled-'));
const bytes=(revision,valid)=>JSON.stringify({schema:'config.v1',revision,unit:'ms',value:valid?42:-1});
const train=[[1,0],[1,0],[null,0],[1,0],[null,0],[1,0],[null,0],[1,0]];
const tape=(id,stage)=>createHash('sha256').update('file-coupled.v1/'+id+'/'+stage).digest().readUIntBE(0,6);
async function run(name,tasks,{mode='full',information='none',skill,training=false,restart=false,budget=1,model=memory,tenant=name,supersede=false}={}){
  const root=path.join(directory,name);
  fs.mkdirSync(path.join(root,'input'),{recursive:true});
  const input=s=>path.join(root,'input',s+'.txt');
  for(const s of scopes)fs.writeFileSync(input(s),bytes(0,true));
  let now=base+(training?0:step*train.length);
  const calls=[];
  const options={root,tenantId:'coupled/'+tenant,scopes,seed:11,mode,objective:'valid-config',forecast:'task-window',
    information,conditionalMemory:model,actionSampling:'epsilon-uniform-48.v1',
    actionEntropy:{method:'host-uniform-48.v1',sourceId:'file-coupled.v1',draw(id,stage){calls.push([id,stage]);return tape(id,stage);}},
    ...(training?{}:{informationBudget:budget,...(model===memory?{informationLookahead:'locked-successor.v1'}:{})}),
    ...(skill?{skill}:{}),...(mode==='shuffled'?{feedbackAblation:'observed-scope-permutation.v1'}:{}),
    ...(!restart?{persist:()=>{}}:{}),now:()=>now};
  let domain=new FileChangeDomain(options);
  const records=[];
  const phase=training?'train':'eval';
  for(const [i,labels] of tasks.entries()){
    const task={id:phase+'-'+i,phase,windowStart:now,windowEnd:now+1000,deadlineAt:now+2000,
      ...(!training&&model===memory?{remainingTasks:tasks.length-i}:{})};
    const planned=await domain.plan(task);
    const locked=!training&&model===memory;
    if(locked){
      assert.deepEqual(calls.slice(-2),[[task.id,'prior'],[task.id,'action']]);
      assert.equal(planned.decision.context.lockedActionDraw.numerator,tape(task.id,'action'));
      if(restart&&i===0){
        const before=domain.snapshot();
        domain=new FileChangeDomain(options);
        assert.deepEqual(domain.snapshot(),before);
        assert.equal(calls.length,2);
      }
    }
    now=task.windowEnd;
    for(const [j,s] of scopes.entries())if(labels[j]!==null)fs.writeFileSync(input(s),bytes(i+1,labels[j]));
    if(supersede&&i===0)fs.writeFileSync(input('b'),bytes(100,true));
    await domain.prepareAction(task.id);
    if(supersede&&i===0)fs.writeFileSync(input('b'),bytes(i+1,false));
    if(restart&&i===0){
      const prepared=domain.snapshot();
      assert.equal(prepared.records[0].information.attempts,1);
      domain=new FileChangeDomain(options);
      await domain.prepareAction(task.id);
      assert.deepEqual(domain.snapshot(),prepared);
    }
    await domain.execute(task.id,'ordinary');
    now=task.deadlineAt;
    const record=domain.settle(task.id);
    const {decision:d,priorDecision:p,information:info}=record;
    const hit=labels[scopes.indexOf(d.chosenModel)]===1;
    assert.equal(record.verdict.goalAchieved,hit);
    for(const [j,s] of scopes.entries())assert.equal(record.observation.files[s],labels[j]===null?record.baseline[s]:Buffer.from(bytes(i+1,labels[j])).toString('base64'));
    if(locked){
      assert.equal(d.context.actionLawSource,p.id);
      assert.deepEqual(d.behaviorProbabilities,p.behaviorProbabilities);
      assert.deepEqual(d.context.actionRandomization,p.context.lockedActionDraw);
      assert.equal(calls.length,2*(i+1));
      const q=info.decision;
      assert.equal(q.context.learningRollout.currentActionGain,0);
      if(i===tasks.length-1)assert.equal(q.chosenModel,'none');
      if(information==='value'&&q.chosenModel!=='none')assert.ok(q.context.predictedGain[q.chosenModel]>0);
    }
    records.push(record);
    if(restart&&i===0){
      const saved=domain.snapshot();
      domain=new FileChangeDomain(options);
      assert.deepEqual(domain.snapshot(),saved);
      assert.equal(calls.length,2);
    }
    now=task.windowStart+step;
  }
  const snapshot=domain.snapshot();
  if(training)return compileFileChangeSkill(snapshot,{id:'coupled-source',createdAt:now-500,validUntil:now+1_000_000});
  const exported=exportFileTrajectory(snapshot);
  const score=scoreFileTrajectory(exported,{minEss:tasks.length,minSamples:tasks.length});
  assert.equal(score.identifiable,true,score.reason);
  assert.equal(score.samples,tasks.length);
  const picks=records.map(r=>r.decision.chosenModel);
  const goals=picks.filter((s,i)=>tasks[i][scopes.indexOf(s)]===1).length;
  const reads=records.reduce((n,r)=>n+r.information.attempts,0);
  assert.ok(reads<=budget);
  assert.equal(score.verifiedGoalCount,goals);
  close(score.realizedNet,10.5*goals-2.2*tasks.length-.4*reads);
  if(restart){
    assert.equal(scoreFileTrajectory(exported,{targetAction:'b'}).reason,'precommitted-action');
    for(const forge of [
      r=>r.priorDecision.context.lockedActionDraw.numerator++,
      r=>r.decision.context.actionLawSource='other',
    ]){
      const forged=structuredClone(snapshot);
      forge(forged.records[0]);
      assert.equal(scoreFileTrajectory(exportFileTrajectory(forged)).reason,'unbound-precommitted-action');
    }
    const fakeLaw=structuredClone(snapshot);
    fakeLaw.records[0].information.decision.behaviorProbabilities.none=.25;
    assert.equal(scoreFileTrajectory(exportFileTrajectory(fakeLaw)).reason,'invalid-successor-choice');
    // Regenerate the full event chain after each mutation. Neither a valid
    // chain nor a valid manifest authenticates the pre-acquisition forecast.
    const accepted=[];
    for(const [name,forge] of Object.entries({
      'incomplete-candidates':r=>r.information.decision.candidates=['none','inspect:b'],
      'forged-gain':r=>r.information.decision.context.predictedGain['inspect:b']+=.01,
      'unpaid-continuation':r=>r.information.decision.context.learningRollout.continuationReads=1,
      'impossible-posterior':r=>r.priorDecision.context.conditionalEvidence.mass.fill(0),
      'unearned-posterior':(_r,s)=>{
        const last=s.records[1],mass=[...last.priorDecision.context.conditionalEvidence.mass];
        const i=mass.findIndex((x,j)=>j<4&&x!==mass[j+4]);
        assert.ok(i>=0);
        [mass[i],mass[i+4]]=[mass[i+4],mass[i]];
        for(const d of [last.priorDecision,last.decision])d.context.conditionalEvidence.mass=[...mass];
      },
      'perfect-hindsight':r=>r.decision.predictions.a=0,
      'different-skill':r=>r.decision.context.skill.digest='0'.repeat(64),
      'different-policy':r=>r.decision.policyVersion=r.priorDecision.policyVersion='unrelated-policy-v9',
      'wrong-next-clock':r=>r.information.decision.context.learningRollout.nextTaskAt++,
      'wrong-countdown':r=>{
        for(const d of [r.priorDecision,r.decision])d.context.remainingTasks=55;
        r.information.decision.context.learningRollout.remainingTasks=55;
      },
      'refunded-query':(_r,s)=>{
        const last=s.records[1];
        for(const d of [last.priorDecision,last.decision,last.information.decision]){
          Object.assign(d.context.informationAllowance,{spent:0,remaining:1});
          Object.assign(d.context.resourceBudget,{informationAttempts:1,total:2.6});
        }
        last.information.decision.context.learningRollout.remainingReads=1;
      },
      'reversed-clock':(_r,s)=>s.records.reverse(),
    })){
      const altered=structuredClone(snapshot);
      forge(altered.records[0],altered);
      const e=exportFileTrajectory(altered);
      if(scoreFileTrajectory(e).identifiable||compareFileTrajectories(e,exported).identifiable)accepted.push(name);
    }
    assert.deepEqual(accepted,[]);
    const differentTape=structuredClone(snapshot);
    const row=differentTape.records[0];
    for(const draw of [row.priorDecision.context.lockedActionDraw,row.decision.context.lockedActionDraw,row.decision.context.actionRandomization])draw.numerator=0;
    const changed=exportFileTrajectory(differentTape);
    assert.equal(scoreFileTrajectory(changed).identifiable,true);
    assert.equal(compareFileTrajectories(changed,exported,{strictPairing:true}).reason,'paired-draw-mismatch');
    const checkpoint=path.join(root,'state.json');
    const bad=structuredClone(snapshot);
    const evidence=bad.learner.conditionalMemory;
    // Swap two mode weights for one label pair. Still a valid posterior
    // shape, identical observed bits and total weight. Only replay detects it.
    const i=evidence.mass.findIndex((x,j)=>j<4&&x!==evidence.mass[j+4]);
    assert.ok(i>=0);
    [evidence.mass[i],evidence.mass[i+4]]=[evidence.mass[i+4],evidence.mass[i]];
    new FileTaskMemory(scopes,memory).restore(evidence);
    fs.writeFileSync(checkpoint,JSON.stringify(bad));
    assert.throws(()=>new FileChangeDomain(options));
    fs.writeFileSync(checkpoint,JSON.stringify(snapshot));
    const restored=new FileChangeDomain(options);
    assert.deepEqual(restored.snapshot(),snapshot);
    assert.throws(()=>restored.describeInformationPolicy('randomized'));
    restored.activateInformationPolicy({id:'stop-reads-v1',information:'none',expectedPreviousId:restored.currentInformationPolicy().id});
    const rolledBack=new FileChangeDomain(options);
    assert.equal(rolledBack.currentInformationPolicy().information,'none');
    const kept=rolledBack.snapshot();
    for(const key of ['records','operations','learner','decisions'])assert.deepEqual(kept[key],snapshot[key]);
  }
  // Prior forecasts only. The final receipt can already know an inspected bit.
  const brier=records.reduce((sum,r,i)=>{
    const s=r.decision.chosenModel;
    const y=Number(tasks[i][scopes.indexOf(s)]===1);
    return sum+(r.priorDecision.predictions[s]-y)**2;
  },0)/tasks.length;
  close(score.priorBrier,brier);
  return {summary:{picks:picks.join(''),goals,reads,net:Number(score.realizedNet.toFixed(6)),priorBrier:Number(brier.toFixed(6))},records,exported};
}
try{
  const skill=await run('source',train,{training:true});
  const legacyMemory={version:'discounted-task-evidence.v1',halfLifeTasks:4};
  const legacySkill=await run('legacy-source',train,{training:true,model:legacyMemory});
  const switching={...memory,version:'switching-task-evidence.v1'};
  const independent=await run('independent-source',train,{training:true,model:switching});
  // Complete 2 x 2 x 2 table. First window a is unchanged, b changes.
  // Second window a either recovers or stays unchanged, b changes again.
  // No condition is selected using realized rewards.
  const pairs=[];
  let firstQuote;
  for(const x of [0,1])for(const y of [0,1])for(const rescue of [0,1]){
    const schedule=[[null,x],[rescue?1:null,y]],key=''+x+y+rescue;
    // Two isolated roots replay one logical tenant and one task sequence.
    const tenant='pair-'+key;
    const active=await run('active-'+key,schedule,{information:'value',skill,restart:key==='110',tenant});
    const blind=await run('blind-'+key,schedule,{skill,tenant});
    const q=active.records[0].information.decision;
    const stress=q.context.learningRollout.sensitivity;
    for(const [i,s] of scopes.entries()){
      close(q.context.predictedGain['inspect:'+s],referenceGain(active.records[0].priorDecision,i));
      close(stress.reversalGain['inspect:'+s],referenceGain(active.records[0].priorDecision,i,true));
    }
    const quote={gain:q.context.predictedGain['inspect:b'],reversal:stress.reversalGain['inspect:b'],
      breakEven:stress.breakEvenReversal['inspect:b']};
    assert.ok(quote.breakEven>0&&quote.breakEven<1);
    close((1-quote.breakEven)*quote.gain+quote.breakEven*quote.reversal,0);
    firstQuote??=quote;
    assert.deepEqual(quote,firstQuote);
    assert.notEqual(active.records[0].decision.policyVersion,blind.records[0].decision.policyVersion);
    assert.equal(q.chosenModel,'inspect:b');
    assert.deepEqual(active.records[0].decision.behaviorProbabilities,blind.records[0].decision.behaviorProbabilities);
    assert.equal(active.summary.picks[0],blind.summary.picks[0]);
    assert.equal(active.summary.reads,1);
    assert.equal(blind.summary.reads,0);
    assert.equal(active.summary.picks[1],x?'b':'a');
    assert.equal(blind.summary.picks,'aa');
    const delta=active.summary.net-blind.summary.net;
    const comparison=compareFileTrajectories(active.exported,blind.exported,{strictPairing:true});
    assert.equal(comparison.identifiable,true,comparison.reason);
    assert.equal(comparison.causalEffect.identifiable,false);
    close(comparison.delta.realizedNet,delta);
    close(delta,10.5*x*(y-rescue)-.4);
    if(key==='110'){
      const cold=await run('cold-pair',schedule,{tenant});
      const more=await run('larger-budget-pair',schedule,{tenant,skill,budget:2});
      assert.equal(compareFileTrajectories(active.exported,cold.exported,{strictPairing:true}).reason,'paired-source-mismatch');
      assert.equal(compareFileTrajectories(active.exported,more.exported,{strictPairing:true}).reason,'paired-budget-mismatch');
    }
    pairs.push({x,y,rescue,active:active.summary.net,blind:blind.summary.net,delta:Number(delta.toFixed(6))});
  }
  const meanDelta=rows=>rows.reduce((sum,p)=>sum+p.delta,0)/rows.length;
  close(meanDelta(pairs),-.4);
  close(meanDelta(pairs.filter(r=>r.x===r.y)),2.225);
  close(meanDelta(pairs.filter(r=>r.x!==r.y)),-3.025);
  const noBudget=await run('zero-budget',[[null,1],[null,1]],{information:'value',skill,budget:0});
  assert.equal(noBudget.summary.picks,'aa');
  assert.equal(noBudget.summary.reads,0);
  close(noBudget.summary.net,-4.4);
  const stale=await run('superseded',[[null,0],[null,1]],{information:'value',skill,supersede:true});
  assert.equal(stale.records[0].information.observation.qualifies,true);
  assert.equal(stale.summary.picks,'aa');
  assert.equal(stale.summary.reads,1);
  close(stale.summary.net,-4.8);
  const unchanged=await run('unchanged',[[null,null],[null,1]],{information:'value',skill});
  assert.equal(unchanged.records[0].information.observation.qualifies,false);
  for(const run of [stale,unchanged]){
    const state=run.records[1].priorDecision.context.conditionalEvidence;
    const expected=new FileTaskMemory(scopes,memory);
    expected.restore(run.records[0].priorDecision.context.conditionalEvidence);
    expected.advance(run.records[1].task.windowStart);
    assert.deepEqual(state,expected.snapshot());
  }
  const terminal=await run('terminal',[[null,1],[null,1]],{information:'always',skill,budget:2});
  assert.equal(terminal.summary.reads,1);
  const targets={
    stable:Array.from('aaaaaaaaaaaa',()=>[1,0]),
    reversal:Array.from('aaaabbbbaaaa',s=>s==='a'?[1,0]:[0,1]),
    local:[[1,0],[1,1],[1,1],[0,1],[0,1],[0,1],[0,0],[1,0],[1,0],[1,0],[1,0],[1,0]],
  };
  const results={};
  for(const [scenario,tasks] of Object.entries(targets)){
    const arms={};
    for(const mode of ['full','frozen','reset','shuffled','static','active','cold','legacy','discounted','independent']){
      const config=mode==='legacy'?{mode:'adaptive',skill:legacySkill,model:legacyMemory}:
        mode==='independent'?{skill:independent,model:switching}:
        mode==='discounted'?{skill:legacySkill,model:legacyMemory}:
        mode==='active'?{skill,information:'value'}:mode==='cold'?{}:{mode,skill};
      arms[mode]=(await run(scenario+'-'+mode,tasks,config)).summary;
    }
    results[scenario]=arms;
  }
  assert.equal(results.reversal.full.picks,'aaaaabbbbaaa');
  assert.equal(results.reversal.full.goals,10);
  assert.equal(results.reversal.legacy.goals,6);
  assert.equal(results.reversal.static.goals,8);
  assert.equal(results.reversal.independent.goals,7);
  assert.equal(results.reversal.discounted.goals,7);
  assert.equal(results.reversal.cold.net,results.reversal.full.net);
  assert.ok(results.reversal.active.priorBrier<results.reversal.full.priorBrier);
  assert.ok(results.reversal.active.net<results.reversal.full.net);
  assert.equal(results.stable.full.net,results.stable.static.net);
  assert.equal(results.local.full.goals,10);
  console.log(JSON.stringify({design:'synthetic-fixed-tape',unit:'work-credit',trainingTasks:8,
    purchaseLimit:1,causalPolicyClaim:false,firstQuote,meanDelta:Number(meanDelta(pairs).toFixed(6)),pairs,results}));
}finally{
  fs.rmSync(directory,{recursive:true,force:true});
}
