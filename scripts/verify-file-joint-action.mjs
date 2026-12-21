import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runWindows,exportFileTrajectory} from './file-evidence-fixture.mjs';
import {scoreFileTrajectory} from './score-file-trajectory.mjs';
import {streamProfile} from '../src/runtime/file-evidence-stream.ts';
import {planHorizon} from '../src/runtime/file-evidence-horizon.ts';
import {priceRenewal} from './evidence-renewal-oracle.mjs';

const fit=bits=>streamProfile(Array(32).fill(null),[...bits].map(x=>x==='?'?null:x==='1'),'reliability');
const scopes=['a','b'],changes={a:Array(32).fill(true),b:Array(32).fill(true)};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' vs '+b);
const empty={a:'',b:''};
const args={scopes,profile:{a:fit(''),b:fit('0?0'.repeat(8))},changes,masks:empty,tick:0,remaining:3,reads:1,
  renewal:{episode:8,episodes:9,mode:'reliable',belief:{a:1,b:1}}};
const prior=planHorizon(args);
assert.equal(prior.selected,'inspect:b');
close(prior.returns[prior.selected],9.68313542831);
// Both roles tie now. Only B predicts a future bit. Executing B is
// almost as informative as buying B. Free feedback should win.
const test={...args,renewal:{...args.renewal,mode:'jointAction'}};
const joint=planHorizon(test);
assert.equal(joint.selected,'none');
assert.equal(joint.experiment.preferred,'b');
assert.equal(joint.experiment.greedy,'a');
close(joint.returns.none,joint.never);
close(joint.joint.offers.none.a,prior.never);
assert.ok(joint.returns.none>prior.returns[prior.selected]);

const tests=[
  {a:fit('00?'.repeat(3)),b:fit('0?1'.repeat(6))},
  {a:fit(''),b:fit('?00'.repeat(3))},
  {a:fit('00??01'),b:fit('00?0?1')},test.profile,
];
const pay=planHorizon({...test,profile:tests[0]});
assert.equal(pay.selected,'inspect:b');
assert.equal(pay.experiment.preferred,'a');
close(pay.returns[pay.selected],9.732833456);
const cheaper={...test,profile:tests[1],tick:1,masks:{a:'?',b:'?'},remaining:2,changes:{...changes,b:[false,...changes.b.slice(1)]}};
const sacrifice=planHorizon(cheaper);
assert.equal(sacrifice.experiment.greedy,'a');
assert.equal(sacrifice.experiment.preferred,'b');
close(sacrifice.returns.none,6.032238741);
let cases=0;
for(const profile of tests)for(const masks of [empty,{a:'?',b:'?'},{a:'1',b:'0'},{a:'?0',b:'11'}]){
  for(const mode of ['jointAction','jointActionSource'])for(const disableReads of [true,false])for(const history of [changes,cheaper.changes]){
    const tick=masks.a.length;
    const input={...test,changes:history,profile,masks,tick,remaining:3-tick,disableReads,renewal:{...test.renewal,mode}};
    const actual=planHorizon(input),ref=priceRenewal(input);
    assert.equal(actual.selected,ref.selected);
    close(actual.never,ref.never);
    assert.equal(actual.experiment.preferred,ref.experiment.preferred);
    assert.deepEqual(Object.keys(actual.returns),Object.keys(ref.returns));
    for(const k of Object.keys(ref.returns)){
      close(actual.returns[k],ref.returns[k]);
      for(const s of scopes)close(actual.joint.offers[k][s],ref.joint.offers[k][s]);
    }
    if(disableReads)assert.deepEqual(Object.keys(actual.returns),['none']);
    ++cases;
  }
}
const dir=mkdtempSync(join(tmpdir(),'dsh-joint-regression-'));
try{
  const source=await runWindows(dir,'0'.repeat(32),'00111100'.repeat(4),{draw:id=>Number(id.slice(6))%2===0?2**48-1:0});
  const opts={source,episodes:3,lookahead:'evidence-joint-action.v1',draw:()=>2**47};
  const execute=settings=>runWindows(dir,'010101010','010101010',{...opts,...settings});
  const live=await execute({restart:true,checkpoints:[1,2,3,6]});
  const score=t=>scoreFileTrajectory(t.exported,{horizonSource:source,minSamples:9,minEss:9});
  for(const trial of [live,await execute({information:'none'}),await execute({lookahead:'evidence-joint-action-source.v1'})]){
    const result=score(trial);
    assert.ok(result.identifiable,result.reason);
    close(result.realizedNet,10.5*trial.goals-2.2*9-.4*trial.reads);
    const e=trial.exported.events[0];
    assert.equal(e.receipt.chosenModel,'b');
    assert.equal(e.originalReceipt.context.horizon.experiment.greedy,'a');
    assert.equal(e.queryReceipt.chosenModel,'none');
    assert.equal(e.queryReceipt.context.learningRollout.joint.committed,'none');
  }
  const edits=[
    r=>r[0].priorDecision.context.horizon.experiment.preferred='a',
    r=>r[0].decision.context.horizon.experiment.values.b++,
    r=>r[0].information.decision.context.learningRollout.joint.offers.none.a+=.01,
    r=>r[0].information.decision.context.learningRollout.joint.committed='inspect:b',
    r=>r[1].information.decision.context.learningRollout.never++,
    r=>r[2].priorDecision.context.lockedActionDraw.numerator++,
    r=>delete r[3].decision.context.horizon.experiment,
    r=>r[4].information.decision.predictions.none=.1,
    r=>r.splice(6,3),
  ];
  for(const [k,edit] of edits.entries()){
    const bad=structuredClone(live.snapshot);
    edit(bad.records);
    assert.equal(score({exported:exportFileTrajectory(bad)}).identifiable,false,'accepted mutation '+k);
  }
  console.log(JSON.stringify({status:'PASS',cases,mutations:edits.length,prior:prior.returns[prior.selected],
    combined:joint.returns.none,paidGain:pay.returns[pay.selected]-pay.never,goals:live.goals,reads:live.reads}));
}finally{rmSync(dir,{recursive:true,force:true});}
