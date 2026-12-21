import assert from 'node:assert/strict';
import {planRevisionRead} from '../../../../src/runtime/revision-read-planner.ts';

const mature=Array.from({length:20},()=>({age:1,outcome:'demand'}));
const early=[...Array.from({length:12},()=>({age:0,outcome:'survived'})),
  ...Array.from({length:3},()=>({age:0,outcome:'replaced'}))];
const rows=[...early,...mature];
const one=planRevisionRead([],0,1,1,1);
assert.equal(one.waitCost,2/3);
assert.equal(one.wantRead,false);
assert.equal(one.demandWithin,1/3);
const two=planRevisionRead([],0,2,1,1);
assert.ok(Math.abs(two.waitCost-8/9)<1e-12);
assert.ok(Math.abs(two.demandWithin-4/9)<1e-12);
const deferred=planRevisionRead(rows,0,2,1,1),later=planRevisionRead(rows,1,1,1,1);
assert.ok(deferred.demandWithin>.5);
assert.ok(deferred.waitCost<1);
assert.equal(deferred.wantRead,false);
assert.equal(later.wantRead,true);
for(const horizon of [1,2,3,4]){
  // Enumerate all age-specific stopping schedules. Retired paths have no future cost.
  const p=age=>{
    const b=age===0?early:age===1?mature:[];
    const n=rows.length,alpha=k=>3*(1+rows.filter(r=>r.outcome===k).length)/(n+3);
    return ['demand','survived'].map(k=>(b.filter(r=>r.outcome===k).length+alpha(k))/(b.length+3));
  };
  function cost(mask,age,remain){
    if(!remain)return 0;
    if(mask&(1<<age))return 1;
    const [d,s]=p(age);return d*2+s*cost(mask,age+1,remain-1);
  }
  const waits=Array.from({length:2**horizon},(_,i)=>i).filter(i=>!(i&1)).map(i=>cost(i,0,horizon));
  assert.ok(Math.abs(planRevisionRead(rows,0,horizon,1,1).waitCost-Math.min(...waits))<1e-12);
}
for(const args of [[[],-1,2,1,1],[[],0,0,1,1],[[],0,2,-1,1],[[{age:0,outcome:'unknown'}],0,2,1,1]]){
  assert.throws(()=>planRevisionRead(...args));
}
console.log('Two analytic horizons, deferred stopping, four exhaustive action trees and malformed inputs passed.');
