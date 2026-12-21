import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {outcomeSupport,signalMask,rescueOffer} from '../../../../src/runtime/file-inspection-support.ts';
import {TransitionMemory} from '../../../../src/runtime/file-inspection-transition.ts';
import {readFileSync} from 'node:fs';
const inputs=JSON.parse(execFileSync('python',['-B',fileURLToPath(new URL('counter.py',import.meta.url))]));
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,x+' vs '+y);
for(const {seq,smooth,law,evidence,support} of inputs){
  const v=outcomeSupport(seq,smooth);
  close(v.evidence,evidence);
  law.forEach((x,i)=>close(x,v.law[i]));
  support.forEach((x,i)=>close(x,v.support[i]));
  assert.deepEqual(v,outcomeSupport(seq.slice().reverse(),smooth));
}
assert.equal(signalMask({role:0,hit:false,disclosed:null}),3);
assert.equal(signalMask({role:1,hit:false,disclosed:null}),5);
assert.equal(signalMask({role:0,hit:true,disclosed:true}),8);
for(const invalid of [0,6,7,9,15,-1,NaN,1.5])assert.throws(()=>outcomeSupport([invalid]));
assert.throws(()=>outcomeSupport(Array(97).fill(3)));
assert.throws(()=>signalMask({role:0,hit:true}));
assert.throws(()=>rescueOffer([.5,.1,.3,.3],0));
const prior=JSON.parse(readFileSync(new URL('../phase3-batch172/prior.json',import.meta.url)));
const m=new TransitionMemory(prior.cells,prior.chains);
const seq=[];
for(let i=0;i<48;i++){
  const x={role:i%2,hit:!!(i%2),disclosed:!!(i%2)};
  m.advance(x);
  seq.push(signalMask(x));
}
const standard=m.project().map(q=>q.reduce((x,y)=>x+y));
const old=rescueOffer(standard,0);
const learned=rescueOffer(outcomeSupport(seq).law,0);
assert.ok(learned.net<0);
assert.ok(rescueOffer(outcomeSupport([2,4,2,4]).law,0).net>0);
assert.ok(old.net>0);
console.log('Agreement history, old and new quotes',old,learned);
