// Compare to the order the host would actually have used, including floor effects.
import assert from 'node:assert/strict';
import {measureLift, fairLift, chooseSlot} from '../../../../src/runtime/file-paired-timing.ts';
import {fileActionDistribution,FILE_ACTION_GRID as G} from '../../../../src/runtime/file-action-sampling.ts';
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-14,JSON.stringify({x,y}));
const init=[{observed:0,predicted:0,count:0},{observed:0,predicted:0,count:0}];
for(const pref of [0,1])for(let z=0;z<4;z++){
  const y=[!!(z&2),!!(z&1)];
  let paid=0,plain=0,est=0;
  for(const first of [0,1]){
    const order=[String(first),String(1-first)];
    const law=best=>fileActionDistribution(order,String(best)).probabilities;
    const sample=law(y[first]?first:1-first);
    for(const acted of [0,1]){
      if(first===pref)plain+=law(pref)[acted]*Number(y[acted]);
      paid+=sample[acted]*Number(y[acted])/2;
      const visible=y.map((v,k)=>first===k||acted===k?v:null);
      est+=measureLift(pref,visible)*sample[acted]/2;
    }
  }
  const q=[0,1,2,3].map(k=>Number(k===z));
  const d=fairLift(q,pref);
  assert.equal(d,paid-plain);
  assert.ok(Math.abs(est-d)<=Number.EPSILON*Math.abs(d));
  if(z===2-pref)assert.ok(d>0&&d<2e-15);
}
assert.throws(()=>measureLift(0,[null,null]));
// Holding the prior stationary and independent across the two windows
// must produce a tie, including the effect of the second decision.
const q=[.2,.2,.3,.3];
const cfg={mode:'timed',coins:Array(16).fill(0),when:Array(16).fill(G/2)};
const result=chooseSlot(cfg,32,0,q,0,init,()=>q.map(x=>q.map(v=>x*v)));
near(result.advantage,0);
assert.equal(result.probability,.5);
assert.equal(result.read,false);
assert.equal(chooseSlot(cfg,33,0,q,0,init).probability,1);
assert.equal(chooseSlot(cfg,33,1,q,0,init).probability,0);
console.log('eight exact cells, partial observations, stationary tie and quota passed');
