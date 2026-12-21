import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runWindows,exportFileTrajectory} from './file-evidence-fixture.mjs';
import {scoreFileTrajectory} from './score-file-trajectory.mjs';
import {planHorizon,horizonValidity} from '../src/runtime/file-evidence-horizon.ts';
import {streamProfile} from '../src/runtime/file-evidence-stream.ts';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' vs '+b);
const scopes=['a','b'],labels={a:Array(32).fill(null),b:Array(32).fill(null)};
const example={a:['0??'],b:['?0?']};
const legacy=streamProfile(labels.b,[null,false,null],'reliability');
close(horizonValidity(legacy.weights,'?'),.5);
// One cross-role pair tilts only 1/12 of the prior, spread over three
// reliability strata. Other relations have neither endpoint or only one.
const target=.5+.95*(.3**2+.6**2+.9**2)/72;
const {crossProfile,crossValidity}=await import('../src/runtime/file-evidence-cross-role.ts');
const live=crossProfile(scopes,labels,example,false);
const fixed=crossProfile(scopes,labels,example,true);
close(crossValidity(scopes,live,{a:'1',b:'?'}).b,target);
close(crossValidity(scopes,live,{a:'0',b:'?'}).b,1-target);
close(crossValidity(scopes,live,{a:'?',b:'?'}).b,.5);
close(crossValidity(scopes,fixed,{a:'1',b:'?'}).b,.5);
assert.deepEqual(live.b.counts[3],[1,0,0,0]);
assert.deepEqual(fixed.b.counts[3],[0,0,0,0]);

import {crossForecast,fitCross,priceCross} from './evidence-cross-role-oracle.mjs';
const words=n=>n?[...words(n-1)].flatMap(prefix=>[...'01?'].map(x=>prefix+x)):[''];
const changes={a:Array.from({length:32},(_,i)=>i%9!==0),b:Array(32).fill(true)};
let histories=0,forecasts=0,plans=0;
for(const a of words(3))for(const b of words(3))for(const local of [false,true]){
  const groups={a:[a,'?01'],b:[b,'0??']};
  const actual=crossProfile(scopes,labels,groups,local);
  const ref=fitCross(labels,groups,scopes,local);
  assert.deepEqual(actual,ref);
  const masks={a:a.slice(0,2),b:b.slice(0,2)};
  assert.deepEqual(crossValidity(scopes,actual,masks),crossForecast(scopes,ref,masks));
  histories++;
}
for(const mode of ['cross','crossSource','crossLocal']){
  const prior={a:Array.from({length:32},(_,i)=>i%3===0?null:i%4===0),
    b:Array.from({length:32},(_,i)=>i%3===0?i%2===1:null)};
  const groups={a:[],b:[]};
  if(mode!=='crossSource')for(let i=0;i<42;i++){
    groups.a.push(i%3?'1??':'0?0');
    groups.b.push(i%3?'?01':'?10');
  }
  const profile=crossProfile(scopes,prior,groups,mode==='crossLocal');
  assert.deepEqual(profile,fitCross(prior,groups,scopes,mode==='crossLocal'));
  for(const tick of [0,1,2])for(const a of words(tick))for(const b of words(tick)){
    const masks={a,b};
    assert.deepEqual(crossValidity(scopes,profile,masks),crossForecast(scopes,profile,masks));
    forecasts++;
    for(const reads of [0,1])for(const disableReads of [false,true]){
      const input={scopes,profile,masks,tick,remaining:3-tick,reads,disableReads,changes,
        renewal:{mode,episode:41,episodes:42,belief:{a:1,b:1}}};
      const ref=priceCross(input),actual=planHorizon(input);
      assert.equal(actual.selected,ref.selected);
      assert.deepEqual(Object.keys(actual.returns),Object.keys(ref.returns));
      assert.equal(actual.experiment.preferred,ref.experiment.preferred);
      close(actual.never,ref.never);
      for(const k of Object.keys(ref.returns)){
        close(actual.returns[k],ref.returns[k]);
        for(const s of scopes)close(actual.joint.offers[k][s],ref.joint.offers[k][s]);
      }
      plans++;
    }
  }
}
assert.throws(()=>crossProfile(scopes,labels,{a:['010'],b:[]}));
assert.throws(()=>crossProfile(scopes,labels,{a:['020'],b:['???']}));
assert.throws(()=>crossValidity(scopes,live,{a:'0',b:''}));
const dir=mkdtempSync(join(tmpdir(),'dsh-cross-regression-'));
try{
  const forceB=()=>2**48-1;
  const train=hidden=>runWindows(dir,hidden.repeat(32),'00111100'.repeat(4),{draw:forceB});
  const source=await train('0'),flipped=await train('1');
  const opts={source,episodes:3,lookahead:'evidence-cross-role.v1',draw:forceB};
  const execute=(hidden,settings)=>runWindows(dir,hidden.repeat(9),'011100010',{...opts,...settings});
  const score=(trial,origin=source)=>scoreFileTrajectory(trial.exported,{horizonSource:origin,minSamples:9,minEss:9});
  const visible=trial=>trial.exported.events.map(({originalReceipt:p,receipt:a,queryReceipt:q})=>
    [p.context.horizon,p.predictions,p.behaviorProbabilities,a.chosenModel,q.chosenModel]);
  const left=await execute('0',{information:'none'});
  const right=await execute('1',{information:'none',source:flipped});
  assert.equal(left.picks,'b'.repeat(9));
  assert.equal(left.reads,0);
  assert.ok(score(right,flipped).identifiable);
  assert.deepEqual(visible(left),visible(right));
  const draw=id=>Number(id.slice(5))%3===0?0:2**48-1;
  const trial=await execute('0',{restart:true,checkpoints:[1,2,3,6,8],draw});
  assert.deepEqual(visible(trial),visible(await execute('0',{draw})));
  const frozen=await execute('0',{lookahead:'evidence-cross-role-source.v1',draw});
  const local=await execute('0',{lookahead:'evidence-cross-role-local.v1',draw});
  for(const run of [trial,frozen,local,left]){
    const result=score(run);
    assert.ok(result.identifiable,result.reason);
    close(result.realizedNet,10.5*run.goals-2.2*9-.4*run.reads);
  }
  const at=(run,k)=>run.exported.events[k].originalReceipt.context.horizon;
  assert.deepEqual(at(frozen,3).profile,at(frozen,0).profile);
  assert.notDeepEqual(at(trial,3).profile,at(trial,0).profile);
  assert.deepEqual(at(trial,3).profile.b.counts[3],[0,1,0,0]);
  assert.deepEqual(at(local,3).profile.b.counts[3],[0,0,0,0]);
  const edits=[
    r=>r[3].priorDecision.context.horizon.profile.b.counts[3][0]++,
    r=>r[3].decision.context.horizon.profile.b.posterior[1]+=.01,
    r=>r[2].priorDecision.context.horizon.masks.a='11',
    r=>r[1].information.decision.context.learningRollout.joint.offers.none.a+=.1,
    r=>r[1].information.decision.context.learningRollout.never++,
    r=>r[2].priorDecision.context.lockedActionDraw.numerator--,
    r=>delete r[3].decision.context.horizon.experiment,
    r=>r[4].information.decision.predictions.none=.1,
    r=>r.splice(6,3),
  ];
  for(const [k,edit] of edits.entries()){
    const bad=structuredClone(trial.snapshot);
    edit(bad.records);
    assert.equal(score({exported:exportFileTrajectory(bad)}).identifiable,false,'accepted mutation '+k);
  }
  console.log(JSON.stringify({status:'PASS',histories,forecasts,plans,mutations:edits.length,target,goals:trial.goals,reads:trial.reads}));
}finally{rmSync(dir,{recursive:true,force:true});}
