import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {RetentionFilter} from '../../../../src/runtime/file-paired-retention.ts';
import {sample} from '../phase3-batch125/counter.mjs';
import assert from 'node:assert/strict';

const grid=2**48;
const cfg={tenantId:'paired',series:'memory',firstAt:10000,scopes:['s0','s1'],mode:'compact',
  coins:Array(16).fill(0),rule:'paired-memory.v1'};
for(const bad of [{coins:Array(16)},{coins:Array(17).fill(1)},{coins:Array(16).fill(grid)},
  {mode:'shuffle'},{mode:'invalid'},{swaps:[]}]){
  assert.throws(()=>new PairedFileStream({...cfg,...bad}));
}
const streams=['compact','full','decode','aware','naive','first','select'].map(mode=>new PairedFileStream({...cfg,mode}));
const count=Array(streams.length).fill(0);
// 'naive' also names an older mode that discards paid singletons.
// The action-only control must match full training and keep the action.
const singleton=new PairedFileStream({...cfg,mode:'naive'});
for(let i=0;i<=32;i++){
  const a=singleton.plan(10000+i*3000);
  const d=await sample(i,[700,700],a.ordered,a.enable,0,cfg.tenantId,cfg.series);
  const out=singleton.settle(a,d);
  assert.equal(out.sources.length,1);
  if(i===32)assert.equal(out.write.kind,'same');
}
for(let i=0;i<96;i++){
  const outputs=[];
  for(const [j,s] of streams.entries()){
    const a=s.plan(cfg.firstAt+i*3000);
    const input=i<32?[700,700]:[1300,400];
    // Five ambiguous redirections force the cap, then a fully
    // recoverable event must still be learned after exhaustion.
    const draw=i>=36&&i<=52&&a.enable?grid-1:grid/2;
    const d=await sample(i,input,a.ordered,a.enable,draw,cfg.tenantId,cfg.series);
    if(i>=32){
      const tamper=structuredClone(a);
      tamper.memory.remaining=99;
      assert.throws(()=>s.settle(tamper,d));
      if(i===32&&j===6){
        const change=structuredClone(a);
        change.memory.branches[1].value+=.01;
        assert.throws(()=>s.settle(change,d));
      }
    }
    const result=s.settle(a,d);
    if(result.write?.kind==='write')count[j]++;
    assert.equal(s.snapshot().writes,count[j]);
    outputs.push(result);
  }
  if(i<=51)assert.deepEqual(streams[0].snapshot().retention,streams[1].snapshot().retention);
  if(i===32){
    const [compact,full,decode,aware,naive]=outputs;
    assert.deepEqual(compact.labels,[false,true]);
    assert.deepEqual(compact.labels,full.labels);
    assert.deepEqual(decode.labels,full.labels);
    assert.equal(compact.sources.length,1);
    assert.equal(full.sources.length,2);
    assert.deepEqual(aware.labels,naive.labels);
    assert.deepEqual(aware.labels,[null,true]);
    assert.notDeepEqual(aware.retained.likelihoods,naive.retained.likelihoods);
  }
  if(i===52){
    assert.equal(outputs[0].write.kind,'omit');
    assert.deepEqual(outputs[0].labels,[null,true]);
    assert.notDeepEqual(streams[0].snapshot().retention,streams[1].snapshot().retention);
  }
  if(i===56)assert.equal(outputs[0].write.kind,'decoded');
}
assert.deepEqual(count.slice(0,6),[4,16,0,0,0,4]);
assert.ok(count[6]<=4);

const cells=[];
for(const i of [.1,.3,.5,.7,.9])for(const j of [.1,.3,.5,.7,.9])for(const k of [Math.max(0,i+j-1),i*j,Math.min(i,j)]){
  const z=i*j/4+.75*k;
  cells.push([1-i-j+z,j-z,i-z,z]);
}
const f=new RetentionFilter('adapt',cells,cells.map(()=>1/75));
const before=f.snapshot();
assert.throws(()=>f.futureGaps(16));
assert.throws(()=>f.observe([true,false],{first:1,fail:.95,pass:.05}));
assert.deepEqual(before,f.snapshot());
for(let t=0;t<8;t++){
  const projected=f.project(),gaps=f.futureGaps(15);
  projected.forEach((row,i)=>assert.ok(Math.abs(row[1]-row[2]-gaps[i][0])<1e-12));
  f.observe([null,t%2===0],{first:0,fail:.95,pass:.05});
}
console.log({count});
