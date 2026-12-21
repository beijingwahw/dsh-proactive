// Run with node --import tsx scripts/check-file-partition-recovery.mjs.
// Synthetic reversal fixture, real domain, local files, host-controlled clock.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FileChangeDomain,exportFileTrajectory,runWindows} from './file-evidence-fixture.mjs';
import {reservePanels} from './file-partition-reserve-panel.mjs';
import {partitionPanels} from './file-partition-panel.mjs';
import {investmentDraw,scoreInvestment} from './file-investment-score.mjs';
import {scoreFileTrajectory} from './score-file-trajectory.mjs';

const {sha256,panels}=partitionPanels();
assert.equal(sha256,'3d92c294dbd7c48054e05c449e004abc864bd89431f9650c1de38ede3b14288b');
const row=panels[0][2];
assert.equal(row.id,'holdout-03');

// Independent trials have fresh decision and attempt IDs. Within each trial
// runWindows compares the *entire* state at each reopen, including those IDs,
// and checks that preparing an already prepared action consumes no extra draw.
function trace({snapshot,exported}){
  const {plasticity,conditionalMemory,world}=snapshot.learner;
  const {events,received,learner,chainAnchor,chainHead}=plasticity;
  const reads=exported.events.filter(e=>e.queryReceipt.chosenModel!=='none').length;
  assert.equal(received.length,32+36+reads);
  assert.equal(new Set(received.map(([id])=>id)).size,received.length);
  assert.equal(learner.calibrator.platt.steps,received.length);
  assert.equal(events.length,10);
  assert.notEqual(chainAnchor,'0'.repeat(64));
  assert.equal(chainHead,events.at(-1).hash);
  assert.deepEqual(received.slice(-10).map(([id])=>id),events.map(e=>e.taskId));
  const attempts=exported.operations.records.flatMap(op=>op.attempts.map(a=>a.id));
  assert.equal(attempts.length,36+reads);
  assert.equal(new Set(attempts).size,attempts.length);
  const decisions=exported.events.map(({eventId,operationId,originalReceipt:p,queryReceipt:q,receipt:a,evidence,outcome},i)=>{
    const profile=p.context.horizon.profile;
    assert.equal(profile.version,'signed-partition.v1');
    assert.equal(profile.groups,8+Math.floor(i/3));
    if(i%3)assert.deepEqual(profile,exported.events[i-1].originalReceipt.context.horizon.profile);
    assert.equal(q.context.parentDecisionId,p.id);
    assert.equal(a.context.priorDecisionId,p.id);
    assert.equal(a.context.actionLawSource,p.id);
    assert.equal(a.context.informationDecisionId,q.id);
    const receipt=({chosenModel,candidates,policyVersion,predictions,behaviorProbabilities,budget,at})=>
      ({chosenModel,candidates,policyVersion,predictions,behaviorProbabilities,budget,at});
    return {eventId,operationId,prior:receipt(p),query:receipt(q),action:receipt(a),context:p.context,
      rollout:q.context.learningRollout,revision:a.context.observedRevision,
      costs:evidence.verdict.costs,outcome};
  });
  assert.notDeepEqual(decisions[0].context.horizon.profile.hazards,decisions[24].context.horizon.profile.hazards);
  return {decisions,learner,conditionalMemory,windows:world.scopeWindows.records.map(({id,...window})=>window),
    retained:events.map(({taskId,decisionId,hash,...label})=>label)};
}

function checkCorruption(trial,source){
  const file=join(trial.options.root,'state.json');
  const original=readFileSync(file);
  assert.deepEqual(JSON.parse(original),trial.snapshot);
  const options={...trial.options,actionEntropy:{...trial.options.actionEntropy,
    draw(){throw Error('unexpected entropy during replay');}}};
  const eventEdits={
    hazards:r=>{r[12].priorDecision.context.horizon.profile.hazards.reverse();},
    projection:r=>{r[6].decision.context.horizon.profile.ratios[0]++;},
    prediction:r=>{r[3].priorDecision.predictions.a=.123;},
    propensity:r=>{r[4].priorDecision.behaviorProbabilities=null;},
    branch:r=>{r[3].information.decision.context.learningRollout.contingent.branches.a.none++;},
    budget:r=>{r[4].priorDecision.context.informationAllowance.spent--;},
    readCost:r=>{r[3].verdict.costs.information=0;},
    staleEvidence:r=>{r[24].priorDecision.context.horizon.profile=r[12].priorDecision.context.horizon.profile;},
  };
  const stateEdits={
    calibration:p=>{p.learner.calibrator.platt.a+=.01;},
    armCost:p=>{p.learner.arms[0][1].costSum++;},
    received:p=>{p.received.shift();},
    anchor:p=>{p.chainAnchor='0'.repeat(64);},
  };
  function reject(state,name){
    const bytes=JSON.stringify(state);
    writeFileSync(file,bytes);
    assert.throws(()=>new FileChangeDomain(options),/recovery contradicts original evidence/,name);
    assert.equal(readFileSync(file,'utf8'),bytes,'rejection rewrote '+name);
  }
  try{
    for(const [name,edit] of Object.entries(eventEdits)){
      const state=JSON.parse(original);
      edit(state.records);
      // Re-export to rebuild every event hash. Require the independent
      // horizon reconstruction to report a semantic contradiction.
      const forged=exportFileTrajectory(state);
      assert.notEqual(forged.head,trial.exported.head,name);
      const result=scoreFileTrajectory(forged,{horizonSource:source,minSamples:36,minEss:36});
      assert.deepEqual(result,{identifiable:false,reason:'invalid-horizon-evidence',samples:0},name);
      reject(state,name);
    }
    for(const [name,edit] of Object.entries(stateEdits)){
      const state=JSON.parse(original);
      edit(state.learner.plasticity);
      reject(state,name);
    }
  }finally{writeFileSync(file,original);}
  const restored=new FileChangeDomain(options).snapshot();
  assert.deepEqual(restored,trial.snapshot);
  assert.deepEqual(exportFileTrajectory(restored),trial.exported);
  assert.deepEqual(readFileSync(file),original);
  return {events:Object.keys(eventEdits),learner:Object.keys(stateEdits)};
}

// This fixed disk case isolates one avoided charge. No difference in the
// actions, goal verification or failure count can explain the gain.
async function checkReserve(dir){
  const tasks=reservePanels();
  assert.equal(tasks.sha256,'8e94b90dde9943b6c8a830f697d7dac988db8b7d48ba1f4cb7bf2cfe6c8619b5');
  const row=tasks.panels[0][4];
  assert.equal(row.id,'holdout-05');
  const source=await runWindows(dir,row.trainA,row.trainB,{draw:investmentDraw});
  const run=async(policy,lookahead)=>{
    const trial=await runWindows(dir,row.evalA,row.evalB,{source,tenant:'continuation',
      lookahead,information:'value',episodes:12,draw:investmentDraw,restart:true,checkpoints:[4,5,6]});
    const score=scoreInvestment({row,source,trial,training:'ordinary',policy,study:'reserve'});
    const {decisions}=trace(trial);
    return {trial,score,decisions};
  };
  const nominal=await run('partition','evidence-partition.v1');
  const reserve=await run('reserve','evidence-partition-reserve.v1');
  assert.equal(nominal.trial.picks,reserve.trial.picks);
  assert.deepEqual(nominal.decisions.map(d=>d.outcome),reserve.decisions.map(d=>d.outcome));
  const base=nominal.decisions[4],safe=reserve.decisions[4];
  assert.deepEqual(base.context.horizon.profile,safe.context.horizon.profile);
  assert.deepEqual(base.prior.predictions,safe.prior.predictions);
  assert.deepEqual(base.prior.behaviorProbabilities,safe.prior.behaviorProbabilities);
  assert.deepEqual([base.action.chosenModel,base.query.chosenModel,safe.action.chosenModel,safe.query.chosenModel],
    ['a','inspect:b','a','none']);
  assert.equal(base.costs.information,.4);
  assert.equal(safe.costs.information,0);
  assert.deepEqual([nominal.score.goals,reserve.score.goals,nominal.score.reads,reserve.score.reads],[22,22,1,0]);
  assert.deepEqual([nominal.score.net,reserve.score.net],[151.4,151.8]);
  return {id:row.id,goals:22,sameActions:36,netDelta:.4};
}

const dir=mkdtempSync(join(tmpdir(),'dsh-partition-recovery-'));
try{
  const source=await runWindows(dir,row.trainA,row.trainB,{draw:investmentDraw});
  const run=checkpoints=>runWindows(dir,row.evalA,row.evalB,{source,tenant:'continuation',
    lookahead:'evidence-partition.v1',information:'value',episodes:12,draw:investmentDraw,
    ...(checkpoints?{restart:true,checkpoints}:{})});
  const score=trial=>scoreInvestment({row,source,trial,training:'ordinary',policy:'partition',study:'partition'});
  const uninterrupted=await run(),reference=trace(uninterrupted),metrics=score(uninterrupted);
  const reads=uninterrupted.queries.flatMap((q,i)=>q==='none'?[]:[i]);
  assert.deepEqual(reads,[3,6]);
  assert.deepEqual(metrics,{trainGoals:18,trainNet:118.6,goals:21,reads:2,net:140.5,brier:.263233,total:259.1});
  const schedules={boundary:[0,3,6,12,24],within:[0,1,2,4,5,7,35]};
  let corruption;
  for(const [name,checkpoints] of Object.entries(schedules)){
    const resumed=await run(checkpoints);
    assert.deepEqual(score(resumed),metrics,name+' score');
    assert.deepEqual(trace(resumed),reference,name+' decisions and learning');
    if(name==='within')corruption=checkCorruption(resumed,source);
  }
  console.log(JSON.stringify({status:'PASS',design:'synthetic-reversal',sha256,panel:1,row:row.id,
    reserve:await checkReserve(dir),schedules,stages:['planned','prepared','settled'],reads,metrics,corruption}));
}finally{rmSync(dir,{recursive:true,force:true});}
