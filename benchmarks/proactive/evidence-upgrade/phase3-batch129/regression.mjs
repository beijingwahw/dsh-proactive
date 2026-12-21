import assert from 'node:assert/strict';
import {FILE_ACTION_GRID as grid} from '../../../../src/runtime/file-action-sampling.ts';
import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {sample} from '../phase3-batch125/counter.mjs';

const H=Math.floor(.95*grid)/grid,L=Math.floor(.05*grid)/grid;
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-11,[a,b].join(' vs '));
// Both files fail. The new forecast is much less wrong yet there is no
// decision advantage. A likelihood ratio to the old forecast is unsafe.
const naive=H*.7/.1+(1-H)*.3/.2;
near(naive,6.725);
const wrong=H*.7/.5+(1-H)*.3/.5;
near(wrong,1.36); // fair projection used after an unbalanced draw
console.log('one-step null expectations',naive,wrong);
const {planChallenge,resolveChallenge}=await import('../../../../src/runtime/file-paired-evidence.ts');

let n=0;
for(const ref of [0,1])for(const prefer of [ref,1-ref])for(const mode of ['gate','masked']){
  for(const paid of [true,false]){
    const q=ref?[.05,.02,.59,.34]:[.05,.59,.02,.34];
    const p={reference:ref,proposal:1-ref,shadow:q,preferred:prefer};
    const plan=planChallenge(mode,p,prefer===ref?[0,0,0]:[3,3,3],paid?0:null);
    assert.equal(plan.preferred,prefer);
    const means=[];
    for(const y of [[false,false],[true,true],[true,false],[false,true]]){
      const mean=[0,0,0];
      for(const j of paid?[0,1]:[prefer]){
        const branch=planChallenge(mode,p,plan.logs,paid?j*grid/2:null);
        for(const chosen of [j,1-j]){
          const prob=(!paid||y[j])?H:L;
          const weight=(paid?.5:1)*(chosen===j?prob:1-prob);
          const labels=[null,null];
          if(paid)labels[j]=y[j];
          if(!paid||mode!=='masked')labels[chosen]=y[chosen];
          const result=resolveChallenge(branch,labels,true);
          for(let k=0;k<3;k++)mean[k]+=weight*result.factors[k];
        }
      }
      means.push(mean);
    }
    for(let k=0;k<3;k++){
      near(means[0][k],1);near(means[1][k],1);
      assert.ok(means[2+ref][k]<1);
      near((means[2][k]+means[3][k])/2,1);
      n+=4;
    }
    assert.deepEqual(resolveChallenge(plan,[null,null],false),{logs:null,factors:null});
    const stopped=planChallenge(mode,p,null,paid?0:null);
    assert.equal(stopped.preferred,ref);
    assert.equal(resolveChallenge(stopped,[false,true],true).logs,null);
  }
}
console.log(n,'null extreme checks');

const cfg={rule:'paired-evidence.v1',mode:'gate',scopes:['s0','s1'],tenantId:'paired',series:'trial',
  firstAt:10000,coins:Array.from({length:16},(_,i)=>i%2*grid/2)};
for(const bad of [Array(16),cfg.coins.slice(1),cfg.coins.map(()=>grid)]){
  assert.throws(()=>new PairedFileStream({...cfg,coins:bad}));
}
for(const kind of ['stable','reversal','recovery']){
  const stream=new PairedFileStream(cfg);
  const flips=[];
  for(let i=0;i<96;i++){
    const a=stream.plan(10000+3000*i);
    if(i>=32&&!a.enable&&a.ordered[0]==='s1')flips.push(i);
    const y=i<32||kind==='stable'||(kind==='recovery'&&i>=61)?[300,1500]:[1500,300];
    const d=await sample(i,y,a.ordered,a.enable,grid/2,cfg.tenantId,cfg.series);
    if(i===32){
      const forged=structuredClone(a);
      forged.challenge.logs[0]=5;
      assert.throws(()=>stream.settle(forged,d));
      assert.deepEqual(stream.plan(a.at),a);
    }
    stream.settle(a,d);
  }
  if(kind==='stable')assert.equal(flips.length,0);
  else {
    assert.ok(flips.length>0&&flips[0]>33);
    assert.equal(flips.at(-1)===95,kind==='reversal');
  }
  console.log('synthetic',kind,flips.length,flips[0],flips.at(-1));
}
