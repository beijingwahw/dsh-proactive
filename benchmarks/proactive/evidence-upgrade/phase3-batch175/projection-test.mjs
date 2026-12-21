import {strict as assert} from 'node:assert';
import {projectPurchase} from '../../../../src/runtime/file-inspection-projection.ts';
import {FILE_ACTION_GRID as grid} from '../../../../src/runtime/file-action-sampling.ts';
const L=Math.floor(grid/20),H=Math.floor(grid*19/20);
const draws=[0,L-1,L,H-1,H,grid-1];
function simulate(z,a,draw){
  const first=a%2;
  const inspected=a>=2?Boolean(z&(2>>first)):null;
  const chosen=first^Number(draw>=(inspected===false?L:H));
  return {chosen,draw,inspected,hit:Boolean(z&(2>>chosen))};
}
const equal=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
const outcomes=[0,1,2,3];
let clear=0,ambiguous=0;
for(const u of draws)for(const z of outcomes)for(const a of outcomes)for(const b of outcomes){
  const fact=simulate(z,a,u);
  const candidates=outcomes.filter(w=>equal(simulate(w,a,u),fact)).map(w=>simulate(w,b,u));
  const p=projectPurchase(a,fact,b);
  const values=candidates.map(x=>105*Number(x.hit)-22-4*Number(b>=2));
  assert.equal(p.lower,Math.min(...values));
  assert.equal(p.upper,Math.max(...values));
  if(candidates.every(x=>equal(x,candidates[0]))){
    assert.deepEqual(p.fact,candidates[0]);
    clear++;
  }else{
    assert.equal(p.fact,null);
    ambiguous++;
  }
  if(a>=2&&b===a%2)assert.ok(p.fact);
}
assert.ok(ambiguous>0);
const fail={chosen:0,draw:L,hit:false,inspected:null};
assert.deepEqual(projectPurchase(0,fail,2),{fact:null,lower:-26,upper:79});
assert.deepEqual(projectPurchase(0,{...fail,draw:0},2),{fact:{...fail,draw:0,inspected:false},lower:-26,upper:-26});
assert.throws(()=>projectPurchase(0,{...fail,draw:null},2));
assert.throws(()=>projectPurchase(2,{...fail,inspected:true},0));
console.log('All 384 event projections checked', {clear,ambiguous});
