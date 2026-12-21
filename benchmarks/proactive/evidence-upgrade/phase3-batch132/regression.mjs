import assert from 'node:assert/strict';
import { Orientation } from '../../../../src/runtime/file-paired-ranking.ts';
import { PairedFileStream } from '../../../../src/runtime/file-paired-stream.ts';
import { sample } from '../phase3-batch125/counter.mjs';
import { fileActionDistribution } from '../../../../src/runtime/file-action-sampling.ts';

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-12,JSON.stringify({a,b}));
const grid=2**48;
const cfg={rule:'paired-ranking.v1',mode:'guard',tenantId:'paired',scopes:['s0','s1'],series:'guarded',
  firstAt:10000,coins:Array(16).fill(0)};
for(const patch of [{coins:Array(16)},{coins:Array(17).fill(0)},{coins:Array(16).fill(grid)},
  {swaps:[]},{mode:'shuffle'},{mode:'other'}])assert.throws(()=>new PairedFileStream({...cfg,...patch}));

// Redirected final actions do not furnish an unbiased panel. Restrict to
// discordant pairs with both roles verified. Compare exact sampling masses.
const reveal=[];
for(const winner of [0,1]){
  let paired=0;
  for(const first of [0,1]){
    const law=fileActionDistribution([String(first),String(first^1)],String(winner));
    paired+=law.probabilities[first^1]/2;
  }
  reveal.push(paired);
}
assert.equal(reveal[0],reveal[1]);
assert.equal(reveal[0],.5+.5/grid);

// Exhaustive change/no-change paths, no recursive run-length merge.
const q=[.3,.1,.4,.2];
for(const fresh of [false,true])for(let tape=0;tape<256;tape++){
  const test=new Orientation(q,fresh);
  let paths=[[1,fresh?1:1.6,fresh?1:3.4]];
  for(let j=0;j<8;j++){
    const bit=(tape>>j)&1;
    const pred=test.predict();
    const next=[];
    let mass=0;
    for(const [w,r,l] of paths){
      for(const [p,a,b] of [[w*7/8,r,l],[w/8,1,1]]){
        const factor=p*(bit?a:b)/(a+b);
        mass+=factor;
        next.push([factor,a+bit,b+1-bit]);
      }
    }
    near(bit?pred.right:1-pred.right,mass);
    paths=next.map(([w,a,b])=>[w/mass,a,b]);
    assert.equal(test.observe([!bit,!!bit]),bit);
    const state=test.snapshot();
    assert.equal(state.length,j+2);
    near(state.reduce((s,x)=>s+x.weight,0),1);
    state[0].weight=999;
    assert.notEqual(test.snapshot()[0].weight,999);
  }
}
const over=new Orientation(q,false);
assert.throws(()=>over.observe([null,2]));
for(let n=0;n<16;n++)over.observe([true,false]);
assert.throws(()=>over.observe([false,true]));
assert.equal(over.predict().events,16);

const stream=new PairedFileStream(cfg);
let changes=[],events=0;
for(let i=0;i<96;i++){
  const a=stream.plan(10000+i*3000),rank=a.ranking;
  const input=i<32||i>=64?[100,1500]:[1500,100];
  // The paid role is s0. Force an action on the other role to expose
  // both labels under both orientations. Controlled mechanism only.
  const d=await sample(i,input,a.ordered,a.enable,a.enable?grid-1:grid/2,cfg.tenantId,cfg.series);
  if(i>=32){
    assert.equal(rank.events,events);
    if(!a.enable&&rank.first===1)changes.push(i);
    const changed=structuredClone(a);
    changed.ranking.right=.99;
    assert.throws(()=>stream.settle(changed,d));
  }
  const r=stream.settle(a,d);
  if(i>=32&&a.enable){
    assert.equal(r.winner,Number(i<64));
    events++;
  }
}
assert.ok(changes.length>0&&changes[0]<64&&changes.at(-1)<92);
assert.equal(stream.snapshot().orientation.length,17);
console.log({reveal,firstChange:changes[0],lastChange:changes.at(-1),events});
