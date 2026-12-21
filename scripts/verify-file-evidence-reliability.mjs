import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runWindows,FileChangeDomain,exportFileTrajectory} from './file-evidence-fixture.mjs';
import {scoreFileTrajectory} from './score-file-trajectory.mjs';
import {streamProfile} from '../src/runtime/file-evidence-stream.ts';
import {horizonValidity,planHorizon} from '../src/runtime/file-evidence-horizon.ts';
import {fitReliability} from './file-evidence-horizon-score.mjs';
import {priceRenewal} from './evidence-renewal-oracle.mjs';

const close=(a,b,tol=1e-9)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<tol,a+' vs '+b);
const empty=Array(32).fill(null);
const bits=rows=>[...rows.join('')].map(x=>x==='?'?null:x==='1');
const fit=rows=>streamProfile(empty,bits(rows),'reliability');
const old=streamProfile(empty,bits(['00?']));
const first=fit(['00?']);
close(horizonValidity(old.weights,'1'),.564125);
// Seeing a single same pair leaves reliability unidentified. Its predictive
// advantage is .95 * E[(2r-1)^2] / 12 over an independent second bit.
close(horizonValidity(first.weights,'1'),.5+.95*(.3**2+.6**2+.9**2)/36);
for(const p of first.reliability)close(p,1/3);
const same=fit(['00?','11?']),different=fit(['00?','10?']);
// Marginal likelihood for a second agreement is proportional to
// 1 + .95*(2r-1)^2/6, with a minus for disagreement.
for(const [row,sign] of [[same,1],[different,-1]]){
  const evidence=[.3,.6,.9].map(d=>1+sign*.95*d*d/6);
  for(const [k,p] of evidence.entries())close(row.reliability[k],p/evidence.reduce((a,b)=>a+b));
}
const missing=fit(['00?','11?','???']);
same.reliability.forEach((p,i)=>close(p,missing.reliability[i]));
assert.ok(horizonValidity(missing.weights,'1')<horizonValidity(same.weights,'1'));
assert.ok(horizonValidity(different.weights,'1')<.5);
const masks=Array.from({length:27},(_,i)=>i.toString(3).padStart(3,'0').replaceAll('2','?'));
for(const a of masks)for(const b of masks)for(const c of masks){
  const groups=[a,b,c];
  assert.deepEqual(fit(groups),fitReliability(empty,groups));
}

const scopes=['a','b'],changes={a:Array(32).fill(true),b:Array(32).fill(true)};
function checkQuote(profile,masks,episode=0,reads=1,mode='guard',history=changes){
  const tick=masks.a.length;
  const input={scopes,profile,changes:history,masks,tick,reads,remaining:3-tick,
    renewal:{episode,episodes:episode+1,mode,belief:{a:1,b:1}}};
  const actual=planHorizon(input),ref=priceRenewal(input);
  assert.equal(actual.selected,ref.selected);
  close(actual.never,ref.never);
  assert.deepEqual(Object.keys(actual.returns),Object.keys(ref.returns));
  for(const k of Object.keys(ref.returns))close(actual.returns[k],ref.returns[k]);
  if(mode==='guard'){
    assert.equal(actual.guard.nominal,ref.guard.nominal);
    assert.equal(actual.guard.version,'fixed-law-nine-worlds.v1');
    for(const [k,worlds] of Object.entries(ref.guard.deltas)){
      assert.equal(actual.guard.deltas[k].length,9);
      worlds.forEach((v,i)=>close(actual.guard.deltas[k][i],v));
    }
  }
  return actual;
}
const indirect=fit(['00?','?01']);
assert.equal(indirect.supported[0][2],false);
close(horizonValidity(indirect.weights,'00'),.53127424930044);
close(horizonValidity(indirect.weights,'10'),.53549222106583);
const bound=n=>checkQuote({a:fit([]),b:fit(Array(n).fill('?00'))},{a:'?',b:'?'},n);
const before=bound(14),after=bound(15);
assert.equal(before.guard.nominal,'inspect:b');
assert.equal(before.selected,'none');
close(before.returns['inspect:b']-before.returns.none,1.250377769);
close(before.guard.deltas['inspect:b'][0],-.010926357);
assert.equal(after.selected,'inspect:b');
close(after.guard.deltas['inspect:b'][0],.008615809);
const uneven={a:[true,false],b:Array.from({length:32},(_,i)=>i%3===1)};
for(const mode of ['guard','reliable','reliableSource']){
  for(const b of [indirect,fit(['00?','0?1']),fit(Array(14).fill('?00')),fit(['001','000','101','011','10?'])]){
    const profile={a:same,b};
    for(const masks of [{a:'',b:''},{a:'1',b:'0'},{a:'0',b:'?'},{a:'01',b:'1?'}]){
      const offer=checkQuote(profile,masks,0,1,mode,uneven);
      if(b.supported[0][2]&&b.supported[0][1]&&!b.supported[1][2]&&masks.b.length===1)
        assert.equal('inspect:b' in offer.returns,masks.b!=='?');
      const none=checkQuote(profile,masks,0,0,mode,uneven);
      assert.equal(none.selected,'none');
      close(offer.never,none.returns.none);
    }
  }
}
// Real trajectory: training and the first evaluation groups observe B only
// on positions 1 and 2 (zero-based). A has no within-group pairs.
const root=mkdtempSync(join(tmpdir(),'dsh-reliable-'));
try{
  const guard='evidence-reliability-guard.v1';
  const trainDraw=id=>[1,2].includes(Number(id.slice(6))%4)?2**48-1:0;
  const source=await runWindows(root,'0101'.repeat(8),'0000'.repeat(8),{draw:trainDraw});
  const draw=id=>Number(id.slice(5))%3===0?0:id==='eval-22'?2**47:2**48-1;
  const opts={source,episodes:8,lookahead:guard,draw};
  const live=await runWindows(root,'000'.repeat(8),'000'.repeat(8),
    {...opts,restart:true,checkpoints:[18,19,20,21,22]});
  const audit=t=>scoreFileTrajectory(t.exported,{horizonSource:source,minSamples:24,minEss:24});
  const score=audit(live);
  assert.ok(score.identifiable,score.reason);
  close(score.realizedNet,-24*2.2-.4*live.reads);
  const query=i=>live.exported.events[i].queryReceipt;
  const offer=i=>query(i).context.learningRollout;
  assert.equal(query(19).chosenModel,'none');
  assert.equal(offer(19).guard.nominal,'inspect:b');
  assert.ok(offer(19).guard.deltas['inspect:b'][0]<0);
  assert.equal(query(22).chosenModel,'inspect:b');
  assert.ok(offer(22).guard.deltas['inspect:b'][0]>0);
  assert.equal(live.reads,1);
  const edits=[
    rs=>rs[19].information.decision.context.learningRollout.guard.deltas['inspect:b'][0]+=.02,
    rs=>rs[19].information.decision.context.learningRollout.guard.nominal='none',
    rs=>rs[19].information.decision.context.learningRollout.guard.deltas.none.pop(),
    rs=>delete rs[22].information.decision.context.learningRollout.guard,
    rs=>rs[22].decision.context.horizon.profile.b.reliability.reverse(),
    rs=>rs[22].priorDecision.context.horizon.profile.b.posterior[1]+=.01,
    rs=>rs[22].priorDecision.context.horizon.profile.b.weights[0]+=.01,
    rs=>rs[22].priorDecision.context.horizon.masks.b='1',
    rs=>rs[22].decision.context.horizon.renewal.mode='reliable',
    rs=>rs[22].priorDecision.context.lockedActionDraw.numerator++,
    rs=>rs[23].decision.context.informationAllowance.spent=0,
    rs=>rs[19].information.decision.context.learningRollout.never+=.4,
  ];
  for(const [index,edit] of edits.entries()){
    const bad=structuredClone(live.snapshot);
    edit(bad.records);
    assert.equal(audit({exported:exportFileTrajectory(bad)}).identifiable,false,'accepted mutation '+index);
    if(!index){
      writeFileSync(join(live.options.root,'state.json'),JSON.stringify(bad));
      assert.throws(()=>new FileChangeDomain(live.options));
    }
  }
  console.log(JSON.stringify({status:'PASS',histories:masks.length**3,mutations:edits.length,
    predictive:horizonValidity(first.weights,'1'),before:offer(19).guard.deltas['inspect:b'][0],
    after:offer(22).guard.deltas['inspect:b'][0],reads:live.reads,realizedNet:score.realizedNet}));
}finally{rmSync(root,{recursive:true,force:true});}
