import assert from 'node:assert/strict';
import {createPartitionProfiler} from '../src/runtime/file-evidence-partition.ts';
import {jointForecast} from '../src/runtime/file-evidence-joint-filter.ts';
import {planHorizon} from '../src/runtime/file-evidence-horizon.ts';
const scopes=['a','b'], by=fn=>Object.fromEntries(scopes.map(s=>[s,fn(s)]));
const groups=by(()=>[]);
for(let n=0;n<16;n++){
  const a=n&1,b=n>>1&1,y=a^b;
  groups.a.push(a+'?'+y);groups.b.push(b+'??');
}
const legacy=createPartitionProfiler()(scopes,by(()=>Array(32).fill(null)),groups);
assert.ok(legacy.ratios.every((x,i)=>x===legacy.ratios[63-i]));
const old=x=>jointForecast(scopes,legacy,by(()=>x+'?')).validity.a;
assert.ok(Math.abs(old(0)+old(1)-1)<1e-10); // Both empirical frequencies are zero.
const changes=by(()=>Array(32).fill(true)),belief=by(()=>1);
const request={scopes,changes,tick:0,remaining:3,reads:1,masks:by(()=>''),draw:0,
  renewal:{mode:'synergy',episode:0,episodes:12,belief}};
const cold={...request,profile:{version:'delayed-parity.v1',history:''}};
const initial=planHorizon(cold);
assert.ok(initial.contingent.expected>initial.never);
assert.ok(planHorizon({...cold,masks:by(s=>s==='a'?'1':'?'),tick:1,remaining:2}).selected!=='none');
const dry={...cold,changes:by(()=>Array(32).fill(false))};
assert.equal(planHorizon(dry).selected,'none');
assert.ok(planHorizon({...cold,changes:by(()=>Array(32).fill(false))}).contingent.expected<=planHorizon({...cold,changes:by(()=>Array(32).fill(false))}).never+1e-10);

import {fitSynergy,synergyForecast} from '../src/runtime/file-evidence-synergy.ts';
import {auditPrice,auditForecast,auditSynergy} from './evidence-synergy-oracle.mjs';
import {protocol,panel} from './file-synergy-panel.mjs';
import {investmentDraw} from './file-investment-score.mjs';
import {verifyEvidenceHorizon} from './file-evidence-horizon-score.mjs';
import {runWindows} from './file-evidence-fixture.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';

const fitted=fitSynergy(scopes,groups);
assert.deepEqual(fitted,auditSynergy(scopes,groups));
for(const x of ['0','1'])for(const y of ['0','1']){
  const masks={a:x+'?',b:y+'?'};
  const f=synergyForecast(scopes,fitted,masks);
  assert.deepEqual(f,auditForecast(scopes,fitted,masks));
  assert.ok(Math.abs(f.validity.a-Number(x!==y))<.15);
}
assert.deepEqual(fitSynergy(scopes,{a:['0?1','0??','0?1'],b:['?1?','0??','0??']}).history,'--1');
assert.throws(()=>fitSynergy(scopes,{a:['110'],b:['01?']}));
for(const test of [cold,{...cold,disableReads:true},{...cold,renewal:{...cold.renewal,mode:'synergyMyopic'}}]){
  const offer=planHorizon(test);
  assert.ok(Number.isFinite(auditPrice(test).contingent.expected));
  if(test!==cold)assert.equal(offer.contingent.expected,offer.never);
}
const root=fs.mkdtempSync(path.join(os.tmpdir(),'synergy-'));
const row=panel('stable',0,1),draw=investmentDraw;
const disk={};
try{
  const source=await runWindows(root,row.trainA,row.trainB,{draw});
  for(const policy of ['full','oneGroup','free']){
    const trial=await runWindows(root,row.evalA,row.evalB,{draw,source,episodes:12,tenant:'continuation',
      restart:policy==='full',checkpoints:[1,2,3,18,35],information:policy==='free'?'none':'value',
      lookahead:policy==='oneGroup'?'evidence-synergy-myopic.v1':'evidence-synergy.v1'});
    const {events}=trial.exported;
    assert.equal(events.length,36);
    if(policy==='free')assert.ok(trial.exported.events.every(e=>e.queryReceipt.chosenModel==='none'));
    assert.equal(trial.exported.events.length,36);
    const goals=events.filter(e=>e.verdict?.goalAchieved===true).length;
    const reads=events.filter(e=>e.queryReceipt.chosenModel!=='none').length;
    const score={goals,reads,net:Number((10*goals-2.2*36-.4*reads).toFixed(6))};
    const cells=events.map(({originalReceipt:p,queryReceipt:q,receipt:a})=>[
      p.predictions.a,p.predictions.b,a.chosenModel,q.chosenModel==='none'?'-':q.chosenModel.slice(8),
      p.behaviorProbabilities.a,a.context.actionRandomization.numerator]);
    disk[policy]={score,cells};
    if(policy!=='full')continue;
    for(const change of [
      e=>e.originalReceipt.context.horizon.profile.history='-',
      e=>e.originalReceipt.predictions.a=.999,
      e=>e.originalReceipt.behaviorProbabilities.a=.5,
      e=>e.queryReceipt.context.learningRollout.returns.none++,
      e=>e.queryReceipt.context.learningRollout.horizon++,
      e=>e.queryReceipt.context.learningRollout.contingent.branches.b.none++,
      e=>e.receipt.context.lockedActionDraw.numerator=1,
      e=>e.receipt.context.horizon.renewal.both=1]){
      const copy=structuredClone(trial.exported);
      change(copy.events[3]);
      assert.equal(verifyEvidenceHorizon(copy,source).ok,false);
    }
  }
}finally{fs.rmSync(root,{recursive:true,force:true});}
console.log('Disk recovery and receipt checks',disk.full.score,disk.oneGroup.score);

