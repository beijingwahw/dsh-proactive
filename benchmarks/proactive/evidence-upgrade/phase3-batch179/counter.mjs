// Synthetic decision tables only. Masks are indexed least-significant bit first.
import {strict as assert} from 'node:assert';
import {chooseAuditTree} from '../../../../src/runtime/file-inspection-audit-tree.ts';
const solve=(v,p,k=4)=>chooseAuditTree(v,p,k);
const xor=[-20,20,20,-20];
assert.equal(solve(xor,[.5,.5],1).next,null);
const two=solve(xor,[.5,.5],2);
assert.equal(two.next,0);
assert.equal(two.value,12);
assert.equal(solve([-8,8,8,-8],[.5,.5],2).next,null);
assert.equal(solve(xor,[.1,.9],0).value,0);
assert.equal(solve([3,12],[.5],2).value,3);
assert.equal(solve([-15,-8],[.5],1).value,8);
// A zero lower bound has a known weak sign but no strictly guaranteed gain.
assert.equal(solve([0,99],[.2],4).next,null);
assert.equal(solve([-99,0],[.2],4).next,null);
// Multiplexer. Reading bit zero selects which of two other bits matters.
const mux=Array.from({length:8},(_,i)=>i&(i&1?4:2)?30:-30);
const answer=solve(mux,[.5,.5,.5],2);
assert.equal(answer.next,0);
assert.equal(answer.value,22);
assert.equal(answer.children[0].next,1);
assert.equal(answer.children[1].next,2);
assert.equal(solve([-5,100],[.1]).value,10.5);
for(const f of [()=>solve([],[]),()=>solve(xor,[.2]),()=>solve([0,1],[NaN]),
   ()=>solve([0,1],[0]),()=>solve([0,1],[1]),()=>solve([0,1],[.3],5),
   ()=>solve([0,Infinity],[.2]),()=>solve([1,.01],[.5])])assert.throws(f);
console.log('Synthetic complementarity, adaptive question order, stop, horizon and risk checks passed.');
