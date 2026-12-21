import assert from 'node:assert/strict';
import {selectCertifiedPaidReview} from '../../../../src/runtime/paid-review-lookahead.ts';
const facts=[0,1].map(index=>({index,receipt:'r'+index,consumer:'x',upstream:'1.0.0',range:'^1.0.0',hit:0,evaluation:false}));
for(const consumer of ['a','b']){
  for(const patch of [0,1]){
    const index=facts.length,upstream='1.0.'+patch;
    facts.push({index,receipt:'r'+index,consumer,upstream,range:upstream,hit:0,evaluation:false});
  }
}
const history={weeks:facts.map(f=>[f.consumer]),paid:facts};
const window={version:'1.0.0',index:facts.length,remaining:1,evaluation:true,candidates:[{name:'x',version:'1.2.2'}]};
const choose=(mode,w=window,arm='active')=>selectCertifiedPaidReview(w,history,arm,.25,mode);
assert.equal(choose('skip').statistics.lookahead,null);
assert.equal(choose('value').predictions.x,.25);
assert.equal(choose('value').statistics.lookahead.advantage,0);
assert.equal(choose('value').chosen,'@skip');
assert.equal(choose('buy').chosen,'x');
const repeat={...window,remaining:13};
assert.ok(choose('value',repeat).statistics.lookahead.advantage>0);
assert.equal(choose('value',repeat).chosen,'x');
assert.equal(choose('value',repeat,'range').chosen,'@skip');
console.log('passed: exact equality, terminal opportunity, positive future value, static tie and frozen trunk choices');
