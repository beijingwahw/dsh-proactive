import assert from 'node:assert/strict';
import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {sample} from '../phase3-batch125/counter.mjs';
const near=(a,b)=>assert.ok(Math.abs(a-b)<2e-12,JSON.stringify([a,b]));
const grid=2**48;
const worlds=[];
for(const a of [1,3,5,7,9])for(const b of [1,3,5,7,9])for(const r of [-1,0,1]){
  const xy=r===0?4*a*b:a*b+30*(r===1?Math.min(a,b):Math.max(0,a+b-10));
  worlds.push([400-40*a-40*b+xy,40*b-xy,40*a-xy,xy].map(v=>v/400));
}
const mean=mass=>[0,1].map(j=>mass.reduce((s,x,k)=>s+x*(worlds[k][2-j]+worlds[k][3]),0));
const point=worlds.map((_,k)=>Number(k===((4*5+3)*3+1)));
const gap=w=>mean(w)[0]-mean(w)[1];
// Refreshing the whole world loses a stable gap, and even the unchanging
// role is pulled back to .5. A fixed global hazard cannot isolate shifts.
const uniform=point.map(v=>.75*v+.25/75);
near(gap(point),.2);near(gap(uniform),.15);near(mean(uniform)[1],.65);
console.log('fixed global refresh',mean(point),mean(uniform));
const {RetentionFilter}=await import('../../../../src/runtime/file-paired-retention.ts');
const filter=new RetentionFilter('adapt',worlds,point);
const prior=filter.snapshot();
const skip=filter.observe([null,null]);
assert.deepEqual(skip.likelihoods,Array(7).fill(1));
const after=filter.snapshot();
assert.deepEqual(prior.probabilities,after.probabilities);
const [stay,standard,fast,level,left,right,swap]=after.states;
for(const w of after.states)near(w.reduce((s,v)=>s+v,0),1);
near(gap(stay),.2);near(gap(standard),.2*23/24);near(gap(fast),.15);
near(gap(level),.2);near(mean(level)[0],.825);near(mean(level)[1],.625);
near(mean(left)[0],.8);near(mean(left)[1],.7);
near(mean(right)[0],.9);near(mean(right)[1],.65);
near(gap(swap),.15);
near(swap[(3*5+4)*3+1],1/8);
for(const [i,w] of after.states.entries()){
  const mirror=new RetentionFilter('adapt',worlds,point.map((_,k)=>Number(k===(3*5+4)*3+1)));
  mirror.observe([null,null]);
  near(mean(w)[0],mean(mirror.snapshot().states[i===4?5:i===5?4:i])[1]);
}
const p=filter.plan(0,0);
const before=filter.snapshot();
const y=filter.observe([true,null]);
for(const [i,w] of after.states.entries()){
  near(y.likelihoods[i],mean(w)[0]);
  near(filter.snapshot().probabilities[i],prior.probabilities[i]*mean(w)[0]/y.predictive);
}
assert.notDeepEqual(before,filter.snapshot());
const stable=filter.snapshot();
assert.throws(()=>filter.observe([true,1]));
assert.deepEqual(filter.snapshot(),stable);
assert.equal(p.first,0);
assert.equal(filter.plan(0,grid/2).first,1);
const cfg={tenantId:'paired',series:'trial',rule:'paired-retention.v1',mode:'adapt',
  firstAt:10000,scopes:['s0','s1'],coins:Array.from({length:16},(_,i)=>i%2*grid/2)};
for(const bad of [Array(16),cfg.coins.slice(1),cfg.coins.map(()=>grid)])assert.throws(()=>new PairedFileStream({...cfg,coins:bad}));
for(const kind of ['steady','swap','left']){
  const stream=new PairedFileStream(cfg);
  const choices=[];
  for(let i=0;i<96;i++){
    const a=stream.plan(10000+3000*i);
    const values=i<32||kind==='steady'?[300,1500]:kind==='swap'?[1500,300]:[1500,1500];
    const d=await sample(i,values,a.ordered,a.enable,grid/2,cfg.tenantId,cfg.series);
    if(i===35){
      const bad=structuredClone(a);
      bad.retention.probabilities[0]*=2;
      assert.throws(()=>stream.settle(bad,d));
      assert.deepEqual(stream.plan(a.at),a);
    }
    if(i>=32&&!a.enable)choices.push(a.ordered[0]);
    const out=stream.settle(a,d);
    if(i>=32){
      const saved=stream.snapshot();
      out.retained.probabilities[0]=42;
      assert.deepEqual(stream.snapshot(),saved);
    }
  }
  if(kind==='steady')assert.ok(choices.every(k=>k==='s0'));
  if(kind==='swap')assert.equal(choices.at(-1),'s1');
  console.log('synthetic',kind,choices.filter(x=>x==='s1').length,stream.snapshot().retention.probabilities);
}
