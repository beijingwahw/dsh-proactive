// The second complementary observation can move the decision when one cannot.
import assert from 'node:assert/strict';
import {reviewPlan} from '../../../../src/runtime/file-paired-review.ts';
const facts=Array.from({length:32},(_,i)=>({id:'case-'+i,role:Number(i>=16),hit:i%16<(i<16?9:8)}));
const zero=reviewPlan(facts,[],1);
const two=reviewPlan(facts,[],2);
assert.equal(zero.selected,null);
assert.ok(two.selected!==null&&two.candidates.some(x=>x.gain>0));
assert.throws(()=>reviewPlan(facts.slice(1),[]));
assert.throws(()=>reviewPlan([...facts.slice(1),facts[1]],[]));
assert.throws(()=>reviewPlan(facts,[{index:two.selected,hit:true},{index:two.selected,hit:false}]));
assert.throws(()=>reviewPlan(facts,[{index:-1,hit:true}]));
const reversed=facts.map(x=>({...x,role:1-x.role}));
assert.equal(reviewPlan(reversed,[]).selected,two.selected);
assert.equal(reviewPlan(reversed,[]).rank,1-two.rank);
console.log('Complementarity and invalid histories passed.');
