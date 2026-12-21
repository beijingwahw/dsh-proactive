// Synthetic mechanisms only. No files, no archived outcomes.
import assert from 'node:assert/strict';
import {InspectionReserve as Trial} from '../../../../src/runtime/file-inspection-reserve.ts';
import {FILE_ACTION_GRID as G} from '../../../../src/runtime/file-action-sampling.ts';
const history=Array.from({length:64},(_,i)=>({role:0,hit:i%2===0,disclosed:i%2!==0}));
const law=[.25,.25,.25,.25],prior={cells:[law],chains:[[law,law,law,law]]};
const cfg={scope:'a'.repeat(64),mode:'reserve',flips:Array(32).fill(0)};
function run(win,mode='reserve'){
  const c={...cfg,mode};
  let a=new Trial(prior,history,c);
  const reads=[];
  for(let i=0;i<32;i++){
    const {key,plan:p}=a.plan();
    const paid=p.action>=2;
    if(paid)reads.push(i);
    const hit=i===win,draw=G/2;
    const event={key,binding:(i+1).toString(16).padStart(64,'0'),
      fact:{chosen:p.first^Number(paid),draw,hit:paid&&hit,inspected:paid?false:null}};
    const before=a.snapshot();
    if(i===7){
      assert.throws(()=>a.settle({...event,key:'0'.repeat(64)}));
      assert.deepEqual(before,a.snapshot());
      a=Trial.reopen(prior,history,c,before);
    }
    const state=a.settle(event);
    assert.deepEqual(a.settle(event),state);
    assert.equal(state.gainTenths,105*Number(win>=0&&i>=win)-4*reads.length);
    if(mode==='reserve')assert.ok(state.gainTenths>=-16);
    if(i===7){
      const bad=structuredClone(a.snapshot());
      bad.gainTenths++;
      assert.throws(()=>Trial.reopen(prior,history,c,bad));
      assert.throws(()=>a.settle({...event,fact:{...event.fact,hit:!event.fact.hit}}));
    }
  }
  assert.throws(()=>a.plan());
  return reads;
}
assert.deepEqual(run(-1),[1,3,5,7]);
assert.deepEqual(run(7,'capped'),[1,3,5,7]);
assert.equal(run(7).length,16);
assert.equal(run(-1,'support').length,16);
console.log('Synthetic zero rescue, last chance, capped, duplicate and recovery passed.');
