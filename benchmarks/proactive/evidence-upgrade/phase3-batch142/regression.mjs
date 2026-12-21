import assert from 'node:assert/strict';
import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {sample} from '../phase3-batch125/counter.mjs';
const grid=2**48;
const cfg={tenantId:'paired',series:'opportunity',scopes:['s0','s1'],firstAt:10000,
  rule:'paired-horizon.v1',mode:'horizon',coins:Array(16).fill(0)};
for(const bad of [[],Array(16).fill(-1),Array(17).fill(0),Array(16).fill(.5),Array(16).fill(grid)])
  assert.throws(()=>new PairedFileStream({...cfg,coins:bad}));
assert.throws(()=>new PairedFileStream({...cfg,mode:'shuffle'}));
assert.throws(()=>new PairedFileStream({...cfg,mode:'mistyped'}));
const stream=new PairedFileStream(cfg);
let probes=0,skips=0;
for(let i=0;i<96;i++){
  const at=cfg.firstAt+i*3000;
  const a=stream.plan(at);
  if(i>=32&&i%4===0){
    const {forecast:f,choice,parts}=a.acquisition;
    assert.equal(a.acquisition.version,cfg.rule);
    assert.equal(Boolean(a.acquisition.contrast),i%16===0);
    if(i%16===0){
      const c=a.acquisition.contrast;
      assert.ok(Math.abs(c.near+c.tail-c.total)<1e-12);
      assert.equal(c.continuation,'impact');
    }
    assert.equal(choice,0);
    assert.equal(a.enable,false);
    assert.equal(a.retention.draw,null);
    assert.deepEqual(a.candidates,['none','inspect:s0','inspect:s1']);
    assert.deepEqual(Object.values(a.probabilities),parts.map(x=>x/16));
    assert.equal(a.net,0);
    assert.equal(a.ordered[0],a.roles[a.retention.preferred]);
    for(const o of f.options){
      assert.ok(o.change>=0&&o.change<=1);
      assert.ok(Math.abs(o.future)<=3*o.change+1e-10);
      assert.ok(Math.abs(o.net-(10.5*(o.total-f.none.total)-.4))<1e-10);
    }
    skips++;
  }else if(i>=32){
    assert.deepEqual(a.probabilities,{none:1});
    assert.ok(!a.enable&&!a.acquisition);
  }
  const d=await sample(i,i<32?[300,1500]:[1500,300],a.ordered,a.enable,2**47,cfg.tenantId,cfg.series);
  if(a.acquisition){
    const frozen=JSON.parse(JSON.stringify(a));
    for(const tweak of [b=>b.acquisition.draw=1,b=>b.acquisition.choice=2,
        b=>b.acquisition.forecast.none.immediate=3,b=>b.acquisition.forecast.options[0].change=-1,
        b=>b.acquisition.forecast.options[1].net=9,b=>b.probabilities.none=0,
        b=>b.acquisition.contrast={tail:200}]){
      const wrong=structuredClone(a);tweak(wrong);
      assert.throws(()=>stream.settle(wrong,d));
      assert.deepEqual(stream.plan(at),frozen);
      probes++;
    }
  }
  const before=d.snapshot();
  const out=stream.settle(a,d);
  assert.deepEqual(before,d.snapshot());
  if(i>=32){
    assert.equal(out.attempts,0);
    assert.equal(out.labels.filter(v=>v!==null).length,1);
    assert.equal(out.sources.length,1);
  }
}
assert.equal(skips,16);
assert.equal(probes,112);
console.log({skips,probes});
