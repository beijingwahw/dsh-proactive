import assert from 'node:assert/strict';
import {certifyObservation, priceObservation, selectCertifiedPaidReview} from '../../../../src/runtime/paid-review-lookahead.ts';
let bounded=0,exact=0,positive=0;
for (const p of [0,.02,.125,.24999999999999,.5,.8,1])
  for (const price of [0,.25,1,1.2])
    for (const q of [0,.3,1])
      for (const [theta0,theta1] of [[0,0],[0,1],[1,0],[.1,.7],[1,1]])
        for(const horizon of [0,1,4,12]){
          const input={p,price,q,theta0,theta1,horizon};
          const full=priceObservation(input),v=certifyObservation(input);
          assert.ok(v.lower-1e-11<=full.advantage && full.advantage<=v.upper+1e-11, JSON.stringify({input,full,v}));
          if (v.method==='bounded') {
            assert.ok(full.advantage<0 && !('readQ' in v) && !('advantage' in v));bounded++;
          } else {
            assert.equal(v.advantage,full.advantage);exact++;
            if(full.advantage>1e-12)positive++;
          }
        }
assert.ok(bounded && exact && positive);
assert.throws(()=>certifyObservation({p:.1,price:.25,q:2,theta0:0,theta1:1,horizon:3}));
const window={version:'1.0.0',index:3,remaining:1,evaluation:true,candidates:[{name:'x',version:'1.0.0'}]};
const paid=[0,1,2].map(index=>({index,receipt:'r'+index,consumer:'x',range:'^1.0.0',upstream:'1.0.0',hit:0,evaluation:false}));
const plan=selectCertifiedPaidReview(window,{weeks:[['x'],['x'],['x']],paid},'active',.25);
assert.equal(plan.chosen,'@skip');assert.equal(plan.statistics.lookahead.method,'bounded');
assert.equal(plan.statistics.lookahead.upper,1/5-.25);
console.log(JSON.stringify({bounded,exact,positive}));
