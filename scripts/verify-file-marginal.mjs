// Numerical contract for the three-window model. No holdout labels or tapes.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runWindows,exportFileTrajectory,FileChangeDomain} from './file-evidence-fixture.mjs';
import {scoreFileTrajectory} from './score-file-trajectory.mjs';
import {planHorizon} from '../src/runtime/file-evidence-horizon.ts';
import {crossProfile,crossValidity} from '../src/runtime/file-evidence-cross-role.ts';

const close=(actual,expected,tolerance=1e-9)=>
  assert.ok(Math.abs(actual-expected)<tolerance,actual+' vs '+expected);
const scopes=['a','b'],changes={a:Array(32).fill(true),b:Array(32).fill(true)};
function fit(firstA){
  const labels={a:[],b:[]};
  for(let i=0;i<8;i++){
    const x=Boolean(i&1),swap=firstA&&i===0;
    labels.a.push(x,swap?x:null,x,null);
    labels.b.push(null,swap?null:!x,null,Boolean(i&2));
  }
  return crossProfile(scopes,labels,{a:[],b:[]});
}
function inputs(profile,mode,masks={a:'1',b:'?'}){
  return {scopes,profile,masks,tick:masks.a.length,remaining:3-masks.a.length,changes,reads:1,
    renewal:{episode:0,episodes:1,mode,belief:{a:1,b:1}}};
}

// B2 is uncertain but far from fair given A1=1. Neutralizing its missing
// value changes the marginal of A3, even after averaging over what a read
// would have revealed.
const chain=fit(false);
const legacy=(a,b)=>crossValidity(scopes,chain,{a,b});
const p=legacy('1','?').b;
const before=legacy('10','??').a;
const average=p*legacy('10','?1').a+(1-p)*legacy('10','?0').a;
close(p,.232701268240);
close(before,.657865595818);
close(average,.742260142920);
assert.ok(average-before>.08);
const old=planHorizon(inputs(chain,'cross'));
assert.equal(old.selected,'inspect:b');
close(old.returns.none,7.217125676150);
close(old.returns['inspect:b'],7.570723099800);

// Swap the second action in the first training block. In this variant
// *no* possible read changes either subsequent action distribution.
const fixed=fit(true);
const waste=planHorizon(inputs(fixed,'cross'));
assert.equal(waste.selected,'inspect:b');
assert.equal(waste.experiment.preferred,'a');
close(waste.returns.none,7.572751594100);
close(waste.returns['inspect:b'],7.606059509568);
for(const x of '01?')for(const y of '01?'){
  const {a,b}=crossValidity(scopes,fixed,{a:'1'+x,b:'?'+y});
  close(b,.5);
  assert.ok(a*32>b*33);
}

const {marginalForecast}=await import('../src/runtime/file-evidence-cross-role.ts');
const {exactForecast,priceCross}=await import('./evidence-cross-role-oracle.mjs');
const marginal=(profile,a,b)=>marginalForecast(scopes,profile,{a,b});
close(marginal(chain,'10','??').validity.a,average);
const corrected=planHorizon(inputs(chain,'marginal'));
assert.equal(corrected.selected,'none');
const free=planHorizon(inputs(fixed,'marginal'));
assert.equal(free.selected,'none');
assert.equal(free.experiment.preferred,'a');
// Both windows prefer A. A2 and B2 have probabilities .502461687632
// and .280496272913. Marginalizing both gives P(A3)=.739973723431.
// 10.5 times the two success probabilities less 2 * 2.2.
const c=33/34,law=(a,b)=>.95*a+.05*b;
const value=10.5*(c*law(.502461687632,.280496272913)+(32+c)/34*law(.739973723431,.5))-4.4;
close(free.returns.none,value);
for(const s of scopes)close(free.returns['inspect:'+s],value-.4);

// One-hot posterior over a signed link at reliability .95. Both second
// labels copy the very same hidden A1. They are dependent after it is
// hidden, and independent when it is observed.
function copy(edge){
  const posterior=Array(39).fill(0);
  posterior[26+2*edge+1]=1;
  return {posterior,reliability:[0,0,1],counts:Array.from({length:6},()=>[0,0,0,0])};
}
const shared={a:copy(0),b:copy(3)};
const hidden=marginal(shared,'?','?'),known=marginal(shared,'1','?');
close(hidden.validity.a,.5);
close(hidden.validity.b,.5);
close(hidden.both,.5*(.95**2+.05**2));
assert.ok(hidden.both-hidden.validity.a*hidden.validity.b>.2);
close(known.both,.95**2);
const path={a:copy(5),b:copy(3)};
close(marginal(path,'10','??').validity.a,.95**2+.05**2);
close(marginal(path,'00','??').validity.a,2*.95*.05);

// With 80% mass on the common cause and 20% on copying one's own
// second label to the third, treating both labels as independent in the
// planner flips the read advantage to +.006913626750.
const mixed=structuredClone(shared);
for(const s of scopes){
  const p=mixed[s].posterior;
  p[p.indexOf(1)]=.8;
  p[26+2*2+1]=.2;
}
const correlated=planHorizon(inputs(mixed,'marginal',{a:'?',b:'?'}));
assert.equal(correlated.selected,'none');
close(correlated.returns.none,6.189221682272);
close(correlated.returns['inspect:b']-correlated.returns.none,-.390691074382);

// Sum the probabilities of complete visible prefixes under the original
// conditional law. On complete prefixes there is no hidden parent and
// the current labels are conditionally independent. This gives a third
// check on both implementations without sharing their marginalization.
const words=n=>n?words(n-1).flatMap(prefix=>[...'01?'].map(x=>prefix+x)):[''];
const matches=(prefix,mask)=>[...mask].every((x,i)=>x==='?'||x===prefix[i]);
let forecasts=0,plans=0;
for(const profile of [chain,fixed,shared,path,mixed]){
  let rows=[{a:'',b:'',mass:1}];
  for(const tick of [0,1,2]){
    const states=rows.map(({a,b,mass})=>({a,b,mass,q:crossValidity(scopes,profile,{a,b})}));
    for(const a of words(tick))for(const b of words(tick)){
      const subset=states.filter(r=>matches(r.a,a)&&matches(r.b,b));
      const total=subset.reduce((s,r)=>s+r.mass,0);
      const mean=fn=>subset.reduce((s,r)=>s+r.mass*fn(r.q),0)/total;
      const actual=marginal(profile,a,b),ref=exactForecast(scopes,profile,{a,b});
      for(const s of scopes){
        close(actual.validity[s],mean(q=>q[s]),1e-10);
        close(actual.validity[s],ref.validity[s],1e-10);
      }
      close(actual.both,mean(q=>q.a*q.b),1e-10);
      close(actual.both,ref.both,1e-10);
      forecasts++;
    }
    if(tick===2)break;
    rows=states.flatMap(({a,b,mass,q})=>[0,1].flatMap(x=>[0,1].map(y=>({
      a:a+x,b:b+y,mass:mass*(x?q.a:1-q.a)*(y?q.b:1-q.b)
    }))));
  }
  for(const masks of [{a:'',b:''},{a:'?',b:'?'},{a:'1',b:'?'},{a:'?1',b:'0?'}]){
    for(const disableReads of [false,true]){
      const input={...inputs(profile,'marginal',masks),disableReads};
      const actual=planHorizon(input),ref=priceCross(input);
      assert.equal(actual.selected,ref.selected);
      assert.equal(actual.experiment.preferred,ref.experiment.preferred);
      assert.deepEqual(Object.keys(actual.returns),Object.keys(ref.returns));
      if(disableReads)assert.deepEqual(Object.keys(actual.returns),['none']);
      close(actual.never,ref.never);
      for(const k of Object.keys(ref.returns)){
        close(actual.returns[k],ref.returns[k]);
        for(const s of scopes)close(actual.joint.offers[k][s],ref.joint.offers[k][s]);
      }
      plans++;
    }
  }
}
// Real file revisions on a deliberately forced action tape. Never use this
// example to estimate a population effect of learning or paid inspection.
const dir=mkdtempSync(join(tmpdir(),'dsh-marginal-regression-'));
try{
  const source=await runWindows(dir,'00001110'.repeat(4),'0100000001010001'.repeat(2),{draw:id=>{
    const i=Number(id.slice(6));
    return (i%4===3||i%4===1&&i!==1)?2**48-1:0;
  }});
  const run=(mode,settings={},other='001')=>runWindows(dir,'101'.repeat(other.length/3),other,
    {source,episodes:other.length/3,lookahead:'evidence-'+mode+'.v1',draw:()=>0,...settings});
  const score=exported=>scoreFileTrajectory(exported,{horizonSource:source,minSamples:3,minEss:3});
  const oldRun=await run('cross-role');
  const current=await run('marginal',{restart:true,checkpoints:[1,2]});
  assert.deepEqual(oldRun.queries,['none','inspect:b','none']);
  assert.deepEqual(current.queries,['none','none','none']);
  for(const t of [oldRun,current]){
    assert.equal(t.picks,'aaa');
    assert.equal(t.goals,2);
    const result=score(t.exported);
    assert.ok(result.identifiable,result.reason);
    assert.equal(result.policyEffect.identifiable,false);
    close(result.realizedNet,t===current?14.4:14);
    assert.deepEqual(t.exported.events[1].originalReceipt.context.horizon.profile,fixed);
  }
  const view=run=>run.exported.events.map(e=>[e.originalReceipt.context.horizon,e.originalReceipt.predictions,
    e.receipt.chosenModel,e.queryReceipt.chosenModel]);
  assert.deepEqual(view(current),view(await run('marginal',{},'110')));
  const multi=await run('marginal',{restart:true,checkpoints:[2,3,5]},'001101');
  assert.deepEqual(view(multi),view(await run('marginal',{},'001101')));
  const frozen=await run('marginal-source',{},'001101');
  const local=await run('marginal-local',{},'001101');
  const at=(r,i)=>r.exported.events[i].originalReceipt.context.horizon.profile;
  for(const t of [multi,frozen,local])assert.ok(score(t.exported).identifiable);
  assert.deepEqual(at(frozen,0),at(frozen,3));
  assert.notDeepEqual(at(multi,0),at(multi,3));
  assert.deepEqual(at(local,0).b.counts[3],[0,0,0,0]);
  const edits=[
    r=>r[1].priorDecision.context.horizon.renewal.both+=.02,
    r=>delete r[2].decision.context.horizon.renewal.both,
    r=>r[1].information.decision.context.learningRollout.joint.offers.none.a-=.4,
    r=>r[1].information.decision.context.assumption='independent',
    r=>r[3].priorDecision.context.horizon.profile.a.posterior[0]+=.1,
    r=>r[1].priorDecision.context.lockedActionDraw.numerator++,
    r=>r.splice(3,3)
  ];
  for(const [k,edit] of edits.entries()){
    const bad=structuredClone(multi.snapshot);
    edit(bad.records);
    assert.equal(score(exportFileTrajectory(bad)).identifiable,false,'accepted mutation '+k);
    if(k===0){
      writeFileSync(join(multi.options.root,'state.json'),JSON.stringify(bad));
      assert.throws(()=>new FileChangeDomain(multi.options));
    }
  }
  console.log(JSON.stringify({status:'PASS',forecasts,plans,hiddenJoint:hidden.both,average,before,
    mutations:edits.length,oldActual:score(oldRun.exported).realizedNet,newActual:score(current.exported).realizedNet,
    legacyReadGain:waste.returns['inspect:b']-waste.returns.none,
    readGain:free.returns['inspect:b']-free.returns.none}));
}finally{rmSync(dir,{recursive:true,force:true});}
