import assert from 'node:assert/strict';
import {lagForecast, lagInformation} from '../../../../src/runtime/release-review-lag.ts';

const candidates=[{name:'alpha',version:'7.5.0'},{name:'beta',version:'9.1.0'}];
const fact=(receipt,consumerVersion,upstream,hit)=>({receipt,consumer:'alpha',consumerVersion,upstream,hit});
const facts=[fact('synchronized','7.0.0','7.0.0',0),fact('lagged','7.1.0','8.0.0',1),
  fact('legacy',undefined,'8.0.0',1)];
const target=lagForecast('8.0.0',candidates,facts);
assert.deepEqual(target.candidates.alpha,{behind:true,hits:1,observed:1,probability:2/3,sources:['lagged']});
assert.deepEqual(target.candidates.beta,{behind:false,hits:0,observed:0,probability:.1,sources:[]});
assert.equal(lagForecast('9.0.0',[{name:'alpha',version:'9.1.0'}],facts).candidates.alpha.probability,1/11);
assert.equal(lagForecast('100000000000000000000.0.0',[{name:'alpha',version:'99999999999999999999.0.0'}],[]).candidates.alpha.behind,true);
// With conditional p=1/2, delivery=1 and competing bid 1/2, information yields 1/12 on a repeat.
const empty=lagForecast('8.0.0',[candidates[0],{name:'beta',version:'7.1.0'}],[]);
const bids={alpha:.5,beta:.5,'@skip':0};
const slate={alpha:true,beta:true};
const study=(available,history)=>lagInformation(empty,bids,.25,available,1,2,history);
const sample=study(2,[slate,{alpha:false,beta:false}]);
assert.ok(Math.abs(sample.bonuses.alpha-1/24)<1e-12);
assert.deepEqual([sample.matchedWeeks,sample.repeatProbability],[1,.5]);
assert.equal(study(1,[slate,slate]).bonuses.alpha,0);
assert.equal(study(2,[{alpha:true}]).repeatProbability,0);
console.log('passed original paid strata, exact large majors, outside option, recurrence and last-credit constraint');
