import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {DriftLearner} from '../../../../src/runtime/file-paired-drift.ts';

const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
function run(mode,shift) {
  const learner=new DriftLearner(prior,mode);
  const ranks=[],quotes=[];
  for(let i=0;i<96;i++) {
    const k=i%2;
    const first=learner.plan(k);
    ranks.push(first.rank);
    const choice=first.rank;
    const value=i<32||!shift?(choice===0?650:1450):(choice===0?1450:650);
    const receipt=learner.condition(choice,value,0);
    if(receipt)quotes.push(receipt);
    learner.advance(receipt?.read?(i<32||!shift?650:1450):null);
  }
  return {ranks,quotes};
}
const stale=run('frozen',true),free=run('free',true),stable=run('free',false);
assert.equal(stale.ranks[95],0);
assert.equal(free.ranks[95],1);
assert.equal(stable.ranks[95],0);
assert.equal(free.quotes.length,16);
assert.ok(free.quotes.every(q=>!q.read));
const learner=new DriftLearner(prior,'full');
assert.throws(()=>learner.advance(null));
assert.throws(()=>learner.condition(0,1,0));
for(let i=0;i<31;i++){
  learner.plan(0);
  learner.condition(0,i%2?1050:950,0);
  learner.advance(null);
}
learner.plan(0);
assert.throws(()=>learner.condition(0,NaN,0));
const q=learner.condition(0,1050,0);
assert.equal(q.read,true);
assert.ok(q.net>0);
assert.throws(()=>learner.advance(null));
assert.throws(()=>learner.condition(0,1050,0));
learner.advance(980);
assert.throws(()=>learner.advance(980));
assert.equal(learner.plan(0).rank,q.branches[1].rank);
console.log('Reversal, stable continuation, admission and once-only acquisition passed.');
