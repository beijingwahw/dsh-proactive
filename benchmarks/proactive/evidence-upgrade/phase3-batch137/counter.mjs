// The loss limit is on coupled hit counts, never on estimated regret.
// A charge must cover every possible completion of the unseen label.
import assert from 'node:assert/strict';

let cases=0, breaches=0, hiddenFailures=0;
for(const bits of [[0,0],[0,1],[1,0],[1,1]])for(const coin of [0,1]){
  const chosen=bits[coin^1],base=bits[coin];
  const observed=[null,null];
  observed[coin^1]=chosen;
  const optimistic=Number(observed[coin]===1&&chosen===0);
  if(base-chosen>optimistic)hiddenFailures++;
  for(const seen of [null,Boolean(chosen)]){
    assert.ok(base-chosen<=Number(seen!==true));
    cases++;
  }
}
// Eight switches on invisible rival wins, optimistic loss count stays 0.
let optimisticBalance=4,deficit=0;
for(let k=0;k<8;k++){
  const seen=[null,0],truth=[1,0];
  if(optimisticBalance>0){
    optimisticBalance-=Number(seen[0]===1&&seen[1]===0);
    deficit+=truth[0]-truth[1];
  }
  if(deficit>4)breaches++;
}
assert.equal(deficit,8);
assert.equal(optimisticBalance,4);
assert.equal(hiddenFailures,2);
assert.equal(breaches,4);
// A one-unit, three-task horizon. Valuing every attempt at one
// loss makes the first offer look unattractive. A verified success
// releases the unit for the next two tasks.
function brute(n,b){
  if(!n||!b)return 0;
  const wait=brute(n-1,b);
  return [[.2,.5],[.4,.25]].reduce((s,[g,p])=>
    s+Math.max(wait,g+(1-p)*wait+p*brute(n-1,b-1))/2,0);
}
const opportunity=brute(2,1);
assert.ok(.15<opportunity&&.15>.2*opportunity);
console.log({cases,hiddenFailures,breaches,opportunity});
const {marginalLossValue,planReserve,settleReserve}=await import('../../../../src/runtime/file-paired-reserve.ts');
const offers=[{gain:.2,miss:.5},{gain:.4,miss:.25}];
for(let n=0;n<=6;n++)for(let b=1;b<=4;b++){
  const exact=brute(n,b)-brute(n,b-1);
  assert.ok(Math.abs(marginalLossValue(offers,n,b)-exact)<1e-12);
}
const cfg={rule:'paired-reserve.v1',mode:'reserve',phase:0,coins:Array(16).fill(0)};
const world={reference:0,preferred:1,draw:null,first:1,joint:[.1,.3,.05,.55]};
let state={remaining:4,offers:[]};
for(const [i,hit] of [[33,true],[34,null],[35,false],[37,true],[38,false],[39,false],[41,true]]){
  const plan=planReserve(cfg,i,world,state);
  assert.equal(plan.first,i===41?0:1);
  const event=settleReserve(plan,hit);
  assert.equal(event.charge,Number(i!==41&&hit!==true));
  state=event.after;
}
assert.equal(state.remaining,0);
