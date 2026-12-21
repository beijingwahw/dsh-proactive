// Enumerate native dispatch and observations independently of the planner.
// Paid directions can have practically equal immediate utility yet differ in
// their ability to resolve the next three actions.
import assert from 'node:assert/strict';
import {valueOfProbe} from '../../../../src/runtime/file-paired-direction.ts';
const cell=2**48,H=Math.floor(cell*19/20)/cell,L=Math.floor(cell/20)/cell;
const worlds=[[.04,.01,.75,.2],[.24,.51,.11,.14]];
const mass=[.4,.6];
function enumerate(order,paid){
  let now=0;
  const groups=new Map();
  for(let k=0;k<2;k++)for(let z=0;z<4;z++){
    const y=[z>>1,z&1];
    for(const [draw,prob] of [[0,L],[L,H-L],[H,1-H]]){
      const chosen=draw<(paid&&!y[order]?L:H)?order:1-order;
      const row=[null,null];
      row[chosen]=y[chosen];
      if(paid)row[order]=y[order];
      const id=JSON.stringify([chosen,row]);
      if(!groups.has(id))groups.set(id,[0,0]);
      const p=mass[k]*worlds[k][z]*prob;
      now+=p*y[chosen];
      for(let a=0;a<2;a++)
        groups.get(id)[a]+=p*worlds[k].reduce((s,v,i)=>s+v*((i>>(1-a))&1),0);
    }
  }
  const later=3*[...groups.values()].reduce((s,[x,y])=>s+H*Math.max(x,y)+(1-H)*Math.min(x,y),0);
  return {now,later};
}
const left=enumerate(0,true),right=enumerate(1,true);
const gold=[enumerate(0,false),left,right];
assert.ok(Math.abs(left.now-right.now)<1e-12);
assert.ok(Math.abs(left.later-right.later)>1e-4);
const plan=valueOfProbe(worlds,mass,0,0);
for(const [i,row] of gold.entries()){
  assert.ok(Math.abs(row.now-plan.options[i].now)<1e-11);
  assert.ok(Math.abs(row.later-plan.options[i].later)<1e-11);
}
assert.equal(plan.best,left.later>right.later?0:1);
assert.equal(plan.options[0].branches.length,4);
assert.equal(plan.options[1].branches.length,6);
const locked=valueOfProbe(worlds,mass,0,1);
assert.ok(locked.options.every(x=>Math.abs(x.later-locked.options[0].later)<1e-10));
assert.throws(()=>valueOfProbe(worlds,[.1,.1],0,0));
console.log('Equal immediate value, different downstream value',gold);


import {DirectionMemory} from '../../../../src/runtime/file-paired-direction.ts';
const prior={cells:worlds,hazard:0,corpus:'0'.repeat(64)};
for(const mode of ['active','free','masked','frozen','static','reset','shuffle','reverse','fair']){
  const m=new DirectionMemory(prior,mode);
  for(let i=0;i<=32;i++){
    const a=m.plan({order:0,coin:i===32?cell-1:0});
    assert.throws(()=>m.plan({order:0,coin:0}));
    if(i<32){m.settle(0,false,null);continue;}
    assert.equal(a.probabilities.reduce((s,x)=>s+x,0),1);
    const paid=mode!=='free';
    assert.equal(a.choice,paid?2:0);
    if(paid){
      assert.throws(()=>m.settle(1,false,true));
      assert.throws(()=>m.settle(0,true,null));
      const result=m.settle(0,true,false);
      assert.equal(result.mask,4);
      if(mode==='masked')assert.equal(result.used,12);
      if(mode==='active')assert.equal(result.used,4);
    }else assert.equal(m.settle(0,true,null).used,12);
    assert.throws(()=>m.settle(0,true,null));
  }
}
