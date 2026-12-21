import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {evaluateContinuation} from '../../../../src/runtime/file-paired-continuation.ts';
import {sample} from '../phase3-batch125/counter.mjs';
import assert from 'node:assert/strict';

const grid=2**48;
const cfg={tenantId:'paired',series:'route',firstAt:10000,scopes:['s0','s1'],mode:'tree',
  coins:Array(16).fill(0),rule:'paired-continuation.v1'};
for(const bad of [{coins:Array(16)},{coins:Array(17).fill(1)},{coins:Array(16).fill(grid)},
  {mode:'shuffle'},{mode:'invalid'},{swaps:[]},{mode:'shuffle',swaps:Array(95).fill(1)}]){
  assert.throws(()=>new PairedFileStream({...cfg,...bad}));
}
const state={kernels:['stay'],states:[Array(75).fill(1/75)],probabilities:[1]};
for(const bad of [{kernels:['missing']},{states:[Array(75)]},{probabilities:[.8]}]){
  assert.throws(()=>evaluateContinuation({...state,...bad},0));
}
const uniform=evaluateContinuation(state,0);
// A fixed tie breaker can itself break symmetry at later nodes.
const opposite=evaluateContinuation(state,1);
assert.ok(uniform[1].total>uniform[0].total+.003);
for(const j of [0,1])assert.ok(Math.abs(uniform[j].total-opposite[j^1].total)<1e-12);
const fixed=Array(75).fill(0);fixed[37]=1;
const tie=evaluateContinuation({...state,states:[fixed]},0);
assert.ok(Math.abs(tie[0].total-tie[1].total)<1e-12);
async function exercise(mode,coin){
  const s=new PairedFileStream({...cfg,mode,coins:Array(16).fill(coin)});
  for(let i=0;i<36;i++){
    const at=10000+i*3000;
    const a=s.plan(at);
    const paid=i===32,first=cfg.scopes.indexOf(a.ordered[0]);
    const d=await sample(i,[300,1400],a.ordered,a.enable,paid?grid-1:2**47,cfg.tenantId,cfg.series);
    if(paid){
      const p=a.continuation.probability;
      assert.equal(first,Number(coin>=p*grid));
      assert.equal(first,a.retention.first);
      assert.deepEqual(a.probabilities,{none:0,'inspect:s0':p,'inspect:s1':1-p});
      for(const mutate of [x=>x.continuation.scores[0].later[0]++,x=>x.continuation.probability=0,
        x=>x.retention.first^=1,x=>x.probabilities[x.selected]=0]){
        const bad=structuredClone(a);
        mutate(bad);
        assert.throws(()=>s.settle(bad,d));
      }
    }else if(i>32){
      assert.equal(a.continuation.scores,null);
      assert.equal(a.enable,false);
    }
    const r=s.settle(a,d);
    if(paid){
      const want=[true,false];
      if(mode==='masked')want[first^1]=null;
      assert.deepEqual(r.labels,want);
      assert.equal(r.sources.length,mode==='masked'?1:2);
      assert.equal(s.snapshot().spent,1);
      if(mode==='tree')return a.continuation;
    }
  }
}
const a=await exercise('tree',0);
assert.notEqual(a.probability,.5);
const b=await exercise('tree',a.probability*grid);
assert.equal(b.first,1);
assert.deepEqual(a.scores,b.scores);
await exercise('masked',grid/2);
console.log('tie, threshold, mask, tamper and spending checks passed');
