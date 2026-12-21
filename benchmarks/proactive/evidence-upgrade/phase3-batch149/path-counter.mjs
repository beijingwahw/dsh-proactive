// Independent specification. Every possible result, priority and sampling interval.
import assert from 'node:assert/strict';
import {ReferencePath} from '../../../../src/runtime/file-paired-reference-path.ts';
const grid=2**48,hi=Math.floor(19*grid/20),lo=Math.floor(grid/20);
function atOffer(u,rare=false) {
  const q=rare?[.01,.01,.01,.97]:u?[.1,.4,.2,.3]:[.1,.2,.4,.3];
  const actor=new ReferencePath({corpus:'0'.repeat(64),cells:[q],hazard:0},'guard');
  for(let i=0;i<32;i++){
    actor.plan({order:0,coin:0});
    actor.settle(0,true,null,0);
  }
  const a=actor.plan({order:0,coin:0});
  assert.equal(a.first,u);
  assert.equal(a.choice,rare?0:1+u);
  assert.equal(a.probabilities[a.choice],1);
  return actor;
}
let n=0;
for(const u of [0,1])for(const x of [false,true])for(const y of [false,true]){
  for(const d of [0,lo-1,lo,hi-1,hi,grid-1]){
    const g=atOffer(u);
    const ref=d<hi?u:1-u;
    const actual=d<(x?hi:lo)?u:1-u;
    const result=actual===u?x:y;
    assert.throws(()=>g.settle(actual,result,null,d));
    assert.throws(()=>g.settle(1-actual,result,x,d));
    assert.throws(()=>g.settle(actual,result,x,-1));
    if(actual===u)assert.throws(()=>g.settle(actual,!result,x,d));
    const s=g.settle(actual,result,x,d);
    assert.equal(s.reference,ref);
    assert.equal(s.source,actual===ref?'action':'inspection');
    assert.equal(s.label,ref===u?x:y);
    assert.ok(Number(result)>=Number(s.label));
    assert.equal(s.spent,1);
    assert.throws(()=>g.settle(actual,result,x,d));
    n++;
  }
}
const no=atOffer(0,true);
assert.throws(()=>no.settle(0,true,true,0));
assert.equal(no.settle(0,true,null,0).spent,0);
console.log('Reference routing checked across',n,'cases plus uneconomic inspection');
