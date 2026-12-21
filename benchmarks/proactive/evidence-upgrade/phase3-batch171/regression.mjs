import { InspectionMemoryRouter as Router,scoreReference,pairedWeight } from '../../../../src/runtime/file-inspection-memory-router.ts';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const prior=JSON.parse(readFileSync(new URL('../phase3-batch170/prior.json',import.meta.url)));
const {direct,paired,wrong,right}=JSON.parse(execFileSync('python',['-B',fileURLToPath(new URL('counter.py',import.meta.url))]));
const first=scoreReference({direct:0,paired:0,mixture:0},direct,paired,0,true);
assert.ok(Math.abs(pairedWeight(first)-right)<1e-12 && wrong<.5 && right>.5);
assert.throws(()=>scoreReference(first,paired,direct,1,null));
for(let code=0;code<256;code++){
  let s={direct:0,paired:0,mixture:0};
  let a=1,b=1;
  for(let i=0;i<8;i++){
    const hit=!!(code&(1<<i));
    s=scoreReference(s,direct,paired,0,hit);
    a*=hit?.6:.4;
    b*=hit?.8:.2;
    assert.ok(Math.abs(s.mixture+Math.log((a+b)/2))<1e-12);
    assert.ok(s.mixture<=Math.min(s.direct,s.paired)+Math.log(2)+1e-12);
  }
}
const history=Array.from({length:64},(_,i)=>[0,1].map(role=>({role,hit:i%2===role,disclosed:null})));
const args=[prior,history,'mixture','a'.repeat(64)];
const m=new Router(...args);
const p=m.plan();
const k=p.plan.candidates[p.plan.chosen];
assert.notEqual(k.selected,null);
const facts=k.actions.map(a=>({chosen:a%2^Number(a>=2),hit:true,inspected:a>=2?false:null,draw:2**47}));
const saved=m.snapshot();
p.experts[0].direct[0]=99;
assert.notDeepEqual(p,m.plan());
const corrupt=structuredClone(facts);
corrupt[1].hit=null;
assert.throws(()=>m.commit(p.key,corrupt));
assert.throws(()=>m.commit('bad',facts));
assert.deepEqual(m.snapshot(),saved);
const branches=[true,false].map(hit=>{
  const r=Router.reopen(...args,saved);
  const receipt=r.plan();
  const outcome=structuredClone(facts);
  outcome[k.selected].hit=hit;
  const status=r.commit(receipt.key,outcome);
  assert.deepEqual(r.commit(receipt.key,outcome),status);
  const next=r.plan();
  const state=r.snapshot();
  assert.deepEqual(Router.reopen(...args,state).plan(),next);
  const changed=structuredClone(state);
  changed.losses[0].direct+=.1;
  assert.throws(()=>Router.reopen(...args,changed));
  assert.throws(()=>Router.reopen(...args.slice(0,3),'b'.repeat(64),state));
  outcome[k.selected].hit=!hit;
  assert.throws(()=>r.commit(receipt.key,outcome));
  return next;
});
assert.deepEqual(branches[0].losses,branches[1].losses);
assert.deepEqual(branches[0].experts[k.selected].direct,branches[1].experts[k.selected].direct);
assert.notDeepEqual(branches[0].experts[k.selected].paired,branches[1].experts[k.selected].paired);
console.log('All 256 eight-bit sequences, missing outcome, redirect, binding, replay and conflicts verified.');
