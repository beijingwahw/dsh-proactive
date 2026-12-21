// Numerical contract. No held-out tasks, hidden bytes or policy tapes.
import assert from 'node:assert/strict';
import {crossProfile,marginalForecast} from '../src/runtime/file-evidence-cross-role.ts';

const close=(x,y,tol=1e-12)=>assert.ok(Math.abs(x-y)<tol,x+' vs '+y);
const scopes=['a','b'];
const labels={a:Array(32).fill(null),b:Array(32).fill(null)};
const equal={a:['1?1'],b:['???']};
const opposite={a:['1?0'],b:['???']};
const prefix={a:'1?',b:'??'};
const unobserved={a:['???'],b:['???']};

// For A1 -> B2 -> A3 with two .95 copies, A3 equals A1 after
// either two matches or two flips. B2 is hidden in both cases.
const copy=edge=>{
  const posterior=Array(39).fill(0);
  posterior[26+1+2*edge]=1;
  return {posterior};
};
const path={a:copy(5),b:copy(3)};
const ratio=marginalForecast(scopes,path,prefix).validity.a/.5;
close(ratio,(.95**2+.05**2)/.5);
close(ratio,1.81);
const old=crossProfile(scopes,labels,equal);
const oldEmpty=crossProfile(scopes,labels,unobserved);
// With one visible pair and a sign-symmetric prior, the predictive
// evidence normalizer is one. Each separate fit leaves its chain link
// at prior mass. Even their product is unchanged.
const pathWeight=p=>p.a.posterior[37]*p.b.posterior[33];
const oldRatio=pathWeight(old)/pathWeight(oldEmpty);
close(oldRatio,1);
const oldPrediction=marginalForecast(scopes,old,prefix).validity.a;
close(oldPrediction,.516625);

// For either sign, one visible agreement tilts the next-group edge by
// E[(2r-1)^2] times its unsigned prior mass and the survival probability.
// Along the two-edge path both independent links must survive. The new
// term is their product even though the single-link means remain zero.
const carry=.95*(.3**2+.6**2+.9**2)/3;
const indirect=.5*(carry/12)**2;
close(indirect,.00055278125);
const expected=.5+.5*carry/12+indirect;
close(expected,.51717778125);

const {createJointProfiler,jointProfile,jointForecast}=await import('../src/runtime/file-evidence-joint-filter.ts');
const fit=(groups,kind='full')=>jointProfile(scopes,labels,groups,kind);
const prediction=(groups,kind)=>jointForecast(scopes,fit(groups,kind),prefix).validity.a;
close(prediction(equal),expected);
close(prediction(equal)-oldPrediction,indirect);
close(prediction(opposite),1-expected);
close(prediction(unobserved),.5);
close(prediction(equal,'local'),.5+.5*carry/6);
close(prediction(equal,'sparse'),.5+.5*carry*14/96+.5*(carry*2/96)**2);

// All three actions chose A. Condition on A1=A2=1 next time. There
// are two direct links into A3, one indirect path, and the evidence
// normalizer for A1=A2=1 includes the direct A1 -> A2 contribution.
const oneRole={a:['111'],b:['???']},observed={a:'11',b:'??'};
const term=carry/12;
close(marginalForecast(scopes,crossProfile(scopes,labels,oneRole),observed).validity.a,
  .5+term/(1+term));
close(jointForecast(scopes,fit(oneRole),observed).validity.a,.5+(term+indirect)/(1+term));

// A2=B2 can also signal a common hidden parent (either A1 or B1).
// Every single edge has a missing endpoint. Both means stay at .5,
// but the next pair becomes correlated. This separates a true joint
// update from a marginal shift or a direct-pair learning-rate change.
const fork={a:['?1?'],b:['?1?']};
const blind={a:'?',b:'?'};
const forkLegacy=crossProfile(scopes,labels,fork);
assert.deepEqual(forkLegacy,oldEmpty);
close(marginalForecast(scopes,forkLegacy,blind).both,.25);
const together=jointForecast(scopes,fit(fork),blind);
assert.deepEqual(together.validity,{a:.5,b:.5});
close(together.both,(1+2*(carry/12)**2)/4);
close(jointForecast(scopes,fit(fork,'local'),blind).both,.25);
close(jointForecast(scopes,fit({a:['?1?'],b:['?0?']}),blind).both,.25-indirect);
// Advancing an empty group diffuses each independently reset relation.
close(prediction({a:['1?1','???'],b:['???','???']}),.5+.5*.95*carry/12+.95**2*indirect);
const noData=fit(unobserved);
assert.equal(noData.groups,9);
assert.deepEqual(noData.ratios,Array(64).fill(1e14));

const full={a:['001','000','110','011'],b:['101','010','100','111']};
const mixed={a:['0??','?11','1?0','??1'],b:['?0?','1?0','???','?1?']};
const history={a:Array.from({length:42},(_,i)=>mixed.a[i%4]),
  b:Array.from({length:42},(_,i)=>i%5===0?'001':mixed.b[i%4])};
const trained={a:Array.from({length:32},(_,i)=>i%3?Boolean(i%2):null),
  b:Array.from({length:32},(_,i)=>i%3?null:Boolean(i%4))};
const forward=jointProfile(scopes,trained,mixed);
const mirror=jointProfile(['b','a'],trained,mixed);
assert.deepEqual(mirror.scopes,['b','a']);
for(let i=0;i<64;i++)assert.equal(forward.ratios[i],mirror.ratios[(i%8)*8+(i>>3)]);
const flipped=Object.fromEntries(scopes.map(s=>[s,trained[s].map((bit,i)=>i%4===3?!bit:bit)]));
assert.deepEqual(jointProfile(scopes,flipped,mixed),forward);
for(const invalid of [
  ()=>jointProfile(['a','a'],labels,equal),
  ()=>jointProfile(scopes,{...labels,a:labels.a.slice(1)},equal),
  ()=>jointProfile(scopes,{...labels,b:[false,...labels.b.slice(1,31),'?']},equal),
  ()=>fit({a:['10?'],b:[]}),
  ()=>fit({a:['0X1'],b:['111']}),
  ()=>fit(equal,'unknown'),
  ()=>fit({a:Array(43).fill('???'),b:Array(43).fill('???')}),
  ()=>jointForecast(scopes,mirror,prefix),
  ()=>jointForecast(scopes,{...forward,version:'unknown'},prefix),
  ()=>jointForecast(scopes,{...forward,groups:51},prefix),
  ()=>jointForecast(scopes,forward,{a:'??',b:'???'}),
  ()=>jointForecast(scopes,forward,{a:'?x',b:'01'}),
  ()=>jointForecast(scopes,{...forward,ratios:forward.ratios.slice(1)},prefix),
  ()=>jointForecast(scopes,{...forward,ratios:Array(64).fill(0)},prefix),
])assert.throws(invalid);

const {fitFilter,filterForecast,makeFilterOracle}=await import('./evidence-joint-filter-oracle.mjs');
// Reuse the same instance for append, rewind, equal-length edits,
// revised training, switched prior and reordered roles. Mutating the
// returned arrays must not affect the next answer.
const cursor=createJointProfiler(),referenceCursor=makeFilterOracle();
const trace={a:[],b:[]};
function step(data=labels,kind='full',order=scopes){
  const batch=jointProfile(order,data,trace,kind);
  const live=cursor(order,data,trace,kind),check=referenceCursor(data,trace,order,kind);
  assert.deepEqual(live,batch);
  assert.deepEqual(check,batch);
  live.scopes.reverse();
  live.ratios.fill(0);
  check.scopes.reverse();
  check.ratios.fill(0);
}
step();
for(let i=0;i<4;i++){
  for(const s of scopes)trace[s].push(mixed[s][i]);
  step();
}
step();
trace.a[0]='111';
step();
for(const s of scopes)trace[s].length=2;
step();
step(trained);
step(trained,'local');
step(trained,'sparse');
step(trained,'sparse',['b','a']);
step();
const words=d=>d?words(d-1).flatMap(w=>[...'01?'].map(x=>w+x)):[''];
let profiles=0,forecasts=0;
for(const kind of ['full','local','sparse']){
  for(const groups of [unobserved,equal,fork,full,mixed,history]){
    const data=groups===history?trained:labels;
    const profile=jointProfile(scopes,data,groups,kind);
    const reference=fitFilter(data,groups,scopes,kind);
    assert.deepEqual(profile,reference);
    assert.equal(profile.groups,8+groups.a.length);
    assert.ok(profile.ratios.every(x=>Number.isSafeInteger(x)&&x>0));
    assert.ok(Math.abs(profile.ratios.reduce((sum,x)=>sum+x,0)-64e14)<=32);
    profiles++;
    // Complete groups and the local-only model permit factorization.
    // Legacy posterior rounding at 12 places precedes conditioning.
    const independent=groups===full||kind==='local'?crossProfile(scopes,data,groups,kind==='local'):null;
    for(const tick of [0,1,2])for(const a of words(tick))for(const b of words(tick)){
      const masks={a,b};
      const actual=jointForecast(scopes,profile,masks);
      assert.deepEqual(actual,filterForecast(scopes,reference,masks));
      if(independent&&kind!=='sparse'){
        const previous=marginalForecast(scopes,independent,masks);
        close(actual.both,previous.both,5e-11);
        for(const s of scopes)close(actual.validity[s],previous.validity[s],5e-11);
      }
      const {validity:p,both}=actual;
      assert.ok(both>=Math.max(0,p.a+p.b-1)&&both<=Math.min(p.a,p.b));
      forecasts++;
    }
  }
}

// Disk-backed counterexample. Training alternates coverage of A1 -> A2
// and B1 -> B3. The two additional groups make a paid B1 read worthwhile
// under the model. Only the *last* decision can benefit in these cases.
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runWindows,exportFileTrajectory,FileChangeDomain} from './file-evidence-fixture.mjs';
import {scoreFileTrajectory} from './score-file-trajectory.mjs';
import {planHorizon} from '../src/runtime/file-evidence-horizon.ts';
import {priceCross} from './evidence-cross-role-oracle.mjs';
const fullDraw=2**48-1,mid=2**47;
const dir=mkdtempSync(join(tmpdir(),'dsh-joint-filter-'));
try{
  const train=hidden=>{
    let a='',b='';
    for(let i=0;i<8;i++){
      const x=String((i>>1)&1),z=String((i>>2)&1);
      a+=(i%2?hidden+z+hidden:x+x+hidden)+'1';
      b+=(i%2?x+hidden+x:hidden+hidden+z)+'0';
    }
    return runWindows(dir,a,b,{draw:id=>'aabababa'[Number(id.slice(6))%8]==='a'?0:fullDraw});
  };
  const source=await train('0');
  const hidden=await train('1');
  const draw=id=>{
    const n=Number(id.slice(5));
    return n<7?'aabbaba'[n]==='a'?0:fullDraw:mid;
  };
  const run=(a,b,settings={})=>runWindows(dir,'000000'+a,'000000'+b,{source,episodes:3,
    lookahead:'evidence-joint-filter.v1',draw,...settings});
  const score=(exported,origin=source)=>scoreFileTrajectory(exported,{horizonSource:origin,minEss:9,minSamples:9});
  const view=t=>t.exported.events.map(({originalReceipt:p,receipt:r,queryReceipt:q})=>
    [p.context.horizon,p.predictions,p.behaviorProbabilities,r.chosenModel,q.chosenModel]);
  const horizon=(t,i)=>t.exported.events[i].originalReceipt.context.horizon;
  const bought=await run('111','000',{restart:true,checkpoints:[2,3,5,6,7,8]});
  const again=await run('111','000');
  const blind=await run('111','000',{information:'none'});
  const frozen=await run('111','000',{lookahead:'evidence-joint-filter-source.v1'});
  const flipped=await run('111','010',{source:hidden});
  const reversal=await run('110','001');
  const reversedBlind=await run('110','001',{information:'none'});
  assert.deepEqual(view(bought),view(again));
  assert.deepEqual(view(bought),view(flipped));
  assert.deepEqual(view(bought),view(reversal));
  assert.equal(bought.picks,'aabbabaaa');
  assert.equal(blind.picks,'aabbabaab');
  assert.equal(frozen.picks,blind.picks);
  assert.equal(bought.reads,1);
  assert.equal(bought.queries[6],'inspect:b');
  assert.equal(blind.reads+frozen.reads,0);
  assert.deepEqual([bought.goals,blind.goals,frozen.goals,reversal.goals,reversedBlind.goals],[3,2,2,2,3]);
  for(const t of [bought,again,blind,frozen,flipped,reversal,reversedBlind,
    await run('111','000',{lookahead:'evidence-joint-filter-local.v1'}),
    await run('111','000',{lookahead:'evidence-joint-filter-sparse.v1'})]){
    const result=score(t.exported,t===flipped?hidden:source);
    assert.ok(result.identifiable,result.reason);
    assert.equal(result.policyEffect.identifiable,false);
    close(result.realizedNet,10.5*t.goals-2.2*9-.4*t.reads);
  }
  const gain=score(bought.exported).realizedNet-score(blind.exported).realizedNet;
  const loss=score(reversal.exported).realizedNet-score(reversedBlind.exported).realizedNet;
  close(gain,10.1);
  close(loss,-10.9);
  assert.deepEqual(horizon(bought,6).masks,{a:'',b:''});
  assert.deepEqual(horizon(bought,7).masks,{a:'1',b:'0'});
  assert.deepEqual(horizon(blind,7).masks,{a:'1',b:'?'});
  assert.deepEqual(horizon(frozen,6).profile,horizon(bought,0).profile);
  assert.equal(horizon(bought,6).profile.groups,10);
  const quote=t=>t.exported.events[6].queryReceipt.context.learningRollout.returns;
  close(quote(frozen)['inspect:b']-quote(frozen).none,-.09444915930982134);
  close(quote(bought)['inspect:b']-quote(bought).none,.018921351962818633);
  for(const t of [bought,frozen,blind])for(const [i,e] of t.exported.events.entries()){
    const h=e.originalReceipt.context.horizon;
    const input={...h,scopes,changes:{a:Array(32).fill(true),b:Array(32).fill(true)},reads:h.renewal.reads,
      remaining:3-i%3,disableReads:t===blind};
    const actual=planHorizon(input),ref=priceCross(input);
    assert.equal(actual.selected,ref.selected);
    assert.deepEqual(Object.keys(actual.returns),Object.keys(ref.returns));
    assert.equal(actual.experiment.preferred,ref.experiment.preferred);
    for(const k of Object.keys(ref.returns)){
      close(actual.returns[k],ref.returns[k],1e-9);
      for(const s of scopes)close(actual.joint.offers[k][s],ref.joint.offers[k][s],1e-9);
    }
  }
  const edits=[
    r=>{const w=r[6].priorDecision.context.horizon.profile.ratios;
      for(const i of [0,63]){w[i]++;w[i===0?1:62]--;}},
    r=>r[6].decision.context.horizon.profile.groups--,
    r=>r[7].priorDecision.context.horizon.masks.b='?',
    r=>r[6].priorDecision.context.horizon.renewal.both+=.001,
    r=>r[6].information.decision.context.learningRollout.joint.offers.none.b+=.01,
    r=>r[6].information.decision.context.learningRollout.policyReturn+=.4,
    r=>r[6].information.decision.chosenModel='none',
    r=>r[6].priorDecision.context.lockedActionDraw.numerator++,
    r=>r[7].priorDecision.context.informationAllowance.spent=0,
    r=>r.splice(6,3)
  ];
  for(const [i,edit] of edits.entries()){
    const bad=structuredClone(bought.snapshot);
    edit(bad.records);
    assert.equal(score(exportFileTrajectory(bad)).identifiable,false,'accepted mutation '+i);
    if(i===0){
      writeFileSync(join(bought.options.root,'state.json'),JSON.stringify(bad));
      assert.throws(()=>new FileChangeDomain(bought.options));
    }
  }
  // B2 is paid and valid. A2 and B2 share a hidden predecessor.
  // Only the final action prediction should condition on that paid result.
  const correlated=await runWindows(dir,'00001000000010000000100000001000','00000000011001100000000001100110',
    {draw:id=>'abba'[Number(id.slice(6))%4]==='a'?0:fullDraw});
  const exercise=(b,settings={})=>runWindows(dir,'000100001000000110000110',b,{source:correlated,episodes:8,
    lookahead:'evidence-joint-filter.v1',draw:id=>{
      const i=Number(id.slice(5));
      return i===23?mid:'abbabbbbaabaaabaabaabaaa'[i]==='a'?0:fullDraw;
    },...settings});
  const approved=await exercise('100100111101110110111111',{restart:true,checkpoints:[22]});
  assert.equal(approved.reads,1);
  assert.equal(approved.queries[22],'inspect:b');
  const checkCondition=(t,seen)=>{
    const {originalReceipt:p,receipt:r}=t.exported.events[22];
    const {both,source:q}=p.context.horizon.renewal;
    close(q.a,.550363465854);close(q.b,.50273450134);close(both,.276684397122);
    close(p.predictions.a,33/34*q.a);
    assert.equal(r.chosenModel,'a');
    assert.deepEqual(p.behaviorProbabilities,r.behaviorProbabilities);
    assert.equal(r.predictions.b,Number(seen===true));
    const expected=seen===null?q.a:seen?both/q.b:(q.a-both)/(1-q.b);
    close(r.predictions.a,33/34*expected);
    const result=score(t.exported,correlated);
    assert.ok(result.identifiable,result.reason);
    const avg=t.exported.events.reduce((n,e,i)=>n+(e.originalReceipt.predictions[t.picks[i]]-
      Number(t.snapshot.records[i].verdict.goalAchieved))**2,0)/24;
    close(result.priorBrier,avg);
  };
  checkCondition(approved,true);
  checkCondition(await exercise('100100111101110110111101'),false);
  checkCondition(await exercise('1001001111011101101111?1'),null);
  const stale=structuredClone(approved.snapshot);
  stale.records[22].decision.predictions.a=stale.records[22].priorDecision.predictions.a;
  assert.equal(score(exportFileTrajectory(stale),correlated).identifiable,false);
  console.log(JSON.stringify({status:'PASS',profiles,forecasts,oldRatio,ratio,oldPrediction,expected,
    indirect,together:together.both,plans:27,mutations:edits.length+1,gain,loss}));
}finally{rmSync(dir,{recursive:true,force:true});}
