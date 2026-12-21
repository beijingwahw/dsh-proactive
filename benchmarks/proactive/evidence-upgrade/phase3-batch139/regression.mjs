import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {sample} from '../phase3-batch125/counter.mjs';
import {advantageProfile} from '../../../../src/runtime/file-paired-advantage-table.ts';
import assert from 'node:assert/strict';

const cfg={tenantId:'paired',series:'advantage',firstAt:10000,scopes:['s0','s1'],
  mode:'calibrated',phase:2,coins:Array(16).fill(0),rule:'paired-advantage.v1'};
assert.equal(Object.isFrozen(advantageProfile),true);
assert.equal(Object.isFrozen(advantageProfile.table),true);
assert.throws(()=>new PairedFileStream({...cfg,phase:4}));
assert.throws(()=>new PairedFileStream({...cfg,coins:Array(15).fill(1)}));
assert.throws(()=>new PairedFileStream({...cfg,mode:'shuffle'}));

for(let phase=0;phase<4;phase++){
  const s=new PairedFileStream({...cfg,phase});
  let paid=0,offers=0,accepted=0;
  for(let i=0;i<96;i++){
    const at=10000+i*3000;
    const a=s.plan(at);
    if(i>=32){
      assert.equal(a.enable,i%4===phase);
      assert.equal(a.reserve.advantage?.id,advantageProfile.id);
      assert.equal(a.reserve.before.remaining,4);
      assert.equal(a.reserve.accept,false);
      offers+=Number(a.reserve.proposal!==a.reserve.reference);
      accepted+=Number(a.reserve.accept);
      if(!a.enable)assert.equal(a.reserve.first,a.reserve.reference);
      if(a.enable)paid++;
    }
    const d=await sample(i,i<32?[300,1500]:[1500,300],a.ordered,a.enable,2**47,cfg.tenantId,cfg.series);
    if(i>=32&&a.reserve.advantage){
      for(const tweak of [
        x=>x.reserve.advantage.id='other',
        x=>x.reserve.advantage.bin=9,
        x=>x.reserve.advantage.score=1,
        x=>x.reserve.accept=true
      ]){
        const b=structuredClone(a);tweak(b);
        assert.throws(()=>s.settle(b,d));
        assert.deepEqual(s.plan(at),a);
      }
    }
    const out=s.settle(a,d);
    if(i>=32)assert.equal(out.debit.charge,0);
    else assert.equal(out.debit,undefined);
    assert.equal(s.snapshot().reserve.remaining,4);
  }
  assert.ok(offers>0);
  assert.equal(paid,16);
  assert.equal(accepted,0);
  assert.equal(s.snapshot().reserve.remaining,4);
  console.log(JSON.stringify({phase,offers,paid,accepted}));
}
console.log('calibrated advantage gate preserves frozen choice and credit under negative fitted bins');
