// Independent numeric counterexample: a role unobserved in training becomes
// informative in the first completed evaluation group, even without a read.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runWindows,FileChangeDomain,exportFileTrajectory} from './file-evidence-fixture.mjs';
import {scoreFileTrajectory} from './score-file-trajectory.mjs';
import {streamProfile} from '../src/runtime/file-evidence-stream.ts';
import {fitStream} from './file-evidence-horizon-score.mjs';

const hiddenTrain=Array(32).fill(null);
const bits=rows=>[...rows.join('')].map(x=>x==='?'?null:x==='1');
const compare=rows=>{
  const actual=streamProfile(hiddenTrain,bits(rows));
  assert.deepEqual(actual,fitStream(hiddenTrain,rows));
  return actual;
};
const symmetric=compare(['01?','010','010','0??']);
assert.equal(symmetric.weights[0],.045778574700);
assert.equal(symmetric.weights[2],.045778574700);
assert.equal(compare(['000','0??','0??']).weights[0],.084202304688);
const groups=Array.from({length:27},(_,i)=>i.toString(3).padStart(3,'0').replaceAll('2','?'));
for(const a of groups)for(const b of groups)for(const c of groups)compare([a,b,c]);
const reversal=compare([...Array(6).fill('00?'),...Array(6).fill('01?')]);
assert.ok(reversal.posterior[2]>reversal.posterior[1]);
const restored=compare([...Array(6).fill('00?'),...Array(6).fill('01?'),...Array(6).fill('00?')]);
assert.ok(restored.posterior[1]>restored.posterior[2]);
assert.throws(()=>streamProfile(hiddenTrain,[true]));

const dir=mkdtempSync(join(tmpdir(),'dsh-stream-regression-'));
const close=(x,y)=>assert.ok(Number.isFinite(x)&&Math.abs(x-y)<1e-9,x+' vs '+y);
const stream='evidence-stream.v1',fixed='evidence-stream-source.v1';
const run=(a,b,options)=>runWindows(dir,a,b,options);
try{
  const source=await run('0'.repeat(32),'0000111101011010'.repeat(2),{});
  const options={source,lookahead:stream,information:'none',episodes:3,draw:()=>0};
  const left='00?111001',right='111000111';
  const fixedInput=await run(left,right,{...options,lookahead:'evidence-renewal-myopic.v1'});
  const forecast=(trial,i)=>trial.snapshot.records[i].priorDecision.context.conditionalPredictions.a;
  close(forecast(fixedInput,4),.5);
  const live=await run(left,right,{...options,restart:true,checkpoints:[2,3,5,6]});
  const frozen=await run(left,right,{...options,lookahead:fixed});
  const profile=(trial,i)=>trial.snapshot.records[i].priorDecision.context.horizon.profile.a;
  assert.equal(live.picks,'aaaaaaaaa');
  assert.equal(live.reads,0);
  assert.deepEqual(profile(live,2),profile(live,0));
  assert.deepEqual(profile(live,3).counts[0][1],[1,0,0,0]);
  assert.deepEqual(profile(live,3).counts[0][2],[0,0,0,0]);
  assert.equal(profile(live,3).supported[0][2],false);
  // P(same) - P(opposite) = .95 * (1.9 - .1)/12 after the reset.
  // The next conditional probability is .5 + .45 * that difference.
  close(forecast(live,1),.5);
  close(forecast(live,4),.564125);
  close(forecast(frozen,4),.5);
  close(profile(live,3).posterior[1],(.95*1.9+.05)/12);
  close(profile(live,3).posterior[2],(.95*.1+.05)/12);
  const hidden=await run(left,'000111000',options);
  const decisions=t=>t.snapshot.records.map(r=>[r.priorDecision.predictions,r.priorDecision.context.horizon]);
  assert.deepEqual(decisions(hidden),decisions(live));
  const score=t=>scoreFileTrajectory(t.exported,{horizonSource:source,minSamples:9,minEss:9});
  for(const t of [live,frozen,hidden]){
    const audit=score(t);
    assert.ok(audit.identifiable,audit.reason);
    close(audit.realizedNet,10.5*t.goals-2.2*9);
  }
  const edits=[
    r=>r[3].priorDecision.context.horizon.profile.a.posterior[0]+=.01,
    r=>r[4].decision.context.horizon.profile.a.counts[0][1][0]++,
    r=>r[3].decision.context.horizon.profile.a.supported[0][2]=true,
    r=>r[4].priorDecision.context.horizon.profile.a.weights[1]+=.01,
    r=>r[4].priorDecision.context.horizon.renewal.belief.a=.9,
    r=>r[3].priorDecision.context.horizon.profile=profileSource(r),
    r=>r[3].information.decision.context.learningRollout.returns.none++,
    r=>r[3].information.decision.context.assumption='unverified',
    r=>r[4].priorDecision.predictions.a=.5,
    r=>r[3].priorDecision.context.horizon.version=fixed,
  ];
  function profileSource(r){return structuredClone(r[0].priorDecision.context.horizon.profile);}
  for(const [index,edit] of edits.entries()){
    const bad=structuredClone(live.snapshot);
    edit(bad.records);
    assert.equal(score({exported:exportFileTrajectory(bad)}).identifiable,false,'accepted mutation '+index);
    if(index===0){
      writeFileSync(join(live.options.root,'state.json'),JSON.stringify(bad));
      assert.throws(()=>new FileChangeDomain(live.options));
    }
  }
  console.log(JSON.stringify({status:'PASS',histories:groups.length**3,fixed:forecast(frozen,4),updated:forecast(live,4),
    opposite:reversal.posterior[2],restored:restored.posterior[1],mutations:edits.length}));
}finally{rmSync(dir,{force:true,recursive:true});}
