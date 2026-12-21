import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {sample} from '../phase3-batch125/counter.mjs';
import {marginalLossValue,planReserve,settleReserve} from '../../../../src/runtime/file-paired-reserve.ts';
import assert from 'node:assert/strict';
const grid=2**48;
const cfg={tenantId:'paired',series:'departure',firstAt:10000,scopes:['s0','s1'],mode:'transfer',
  phase:2,coins:Array(16).fill(0),rule:'paired-transfer-price.v1'};
for(const bad of [{phase:4},{phase:-1},{phase:.25},{phase:undefined},
  {coins:Array(16)},{coins:Array(15).fill(1)},{coins:Array(16).fill(grid)},
  {mode:'shuffle'},{mode:'invalid'},{swaps:[]},{mode:'shuffle',swaps:Array(95).fill(1)}]){
  assert.throws(()=>new PairedFileStream({...cfg,...bad}));
}
assert.throws(()=>marginalLossValue([],0,0));
assert.throws(()=>marginalLossValue([{gain:NaN,miss:.2}],1,1));
const joint=[.4,.2,.1,.3];
const world={joint,reference:0,preferred:1,first:1,draw:null};
const before={remaining:1,offers:[{gain:.8,miss:.1}]};
const deferred=planReserve({...cfg,mode:'reserve'},32,world,before);
assert.equal(deferred.accept,false);
assert.equal(deferred.first,0);
const final=planReserve({...cfg,mode:'reserve'},95,world,before);
assert.equal(final.price,0);
assert.equal(final.accept,true);
assert.equal(settleReserve(final,null).after.remaining,0);
assert.equal(settleReserve(final,true).after.remaining,1);
assert.equal(planReserve({...cfg,mode:'noRead'},32,world,before).future,63);
for(let phase=0;phase<4;phase++){
  const s=new PairedFileStream({...cfg,phase,mode:'transfer'});
  let charges=0,refusals=0,paid=0;
  for(let i=0;i<96;i++){
    const at=10000+i*3000;
    const a=s.plan(at);
    if(i>=32){
      assert.equal(a.enable,i%4===phase);
      assert.equal(a.reserve.before.remaining,4-charges);
      assert.equal(a.reserve.before.offers.length,Math.min(16,i-32-paid));
      if(a.enable)paid++;
      if(charges===4&&!a.enable){
        assert.equal(a.reserve.first,a.reserve.reference);
        if(a.reserve.proposal!==a.reserve.reference)refusals++;
      }
    }
    const miss=a.reserve?.accept===true;
    const d=await sample(i,i<32||miss?[300,1500]:[1500,300],a.ordered,a.enable,2**47,cfg.tenantId,cfg.series);
    if(miss){
      for(const tweak of [x=>x.reserve.before.remaining++,x=>x.reserve.offer.gain++,x=>x.reserve.transfer.cents++,x=>x.reserve.transfer.support=-1,x=>x.reserve.price++,x=>x.reserve.accept=false]){
        const b=structuredClone(a);tweak(b);
        assert.throws(()=>s.settle(b,d));
        assert.deepEqual(s.plan(at),a);
      }
    }
    const out=s.settle(a,d);
    if(i>=32){
      charges+=Number(miss);
      assert.equal(out.debit.charge,Number(miss));
      if(miss)assert.deepEqual(out.labels,[null,false]);
      out.debit.after.remaining=-1;
      out.debit.after.offers.length=0;
      assert.equal(s.snapshot().reserve.remaining,4-charges);
    }
  }
  assert.equal(charges,4);
  assert.equal(paid,16);
  assert.ok(refusals>0);
}
console.log('Four phases, last-unit choices, exhausted fallback, stale and mutated receipts checked');
