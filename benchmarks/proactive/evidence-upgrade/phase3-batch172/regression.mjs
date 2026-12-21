import assert from 'node:assert/strict';
import { chooseOpening,excursionInterval,releaseProbability } from '../../../../src/runtime/file-inspection-excursion.ts';
const half=2**47;
const t=[[.01,.01,.01,.22],[.01,.01,.01,.22],[.01,.01,.01,.22],[.01,.01,.01,.22]];
const result=(hit,inspected=null,chosen=0)=>({draw:half,hit,inspected,chosen});
for(const [facts,expected] of [
  [[result(true,false,1),result(false)],[-105,0]],
  [[result(false,false,1),result(false)],[0,105]],
  [[result(true,false,1),result(true)],[-105,-105]]]) {
  const x=excursionInterval({direct:[2,0],paired:[0,2],tables:[t,t],chosen:[2,0],facts},
    [0,0],[result(true),result(false)]);
  assert.deepEqual(x.total,{lower:expected[0],upper:expected[1]});
  assert.deepEqual(x.later,{lower:0,upper:0});
}
const coupling=[[.01,.01,.31,.01],[.01,.21,.01,.01],[.1,.1,.1,.1],[.005,.005,.005,.005]];
const opening={direct:[0],paired:[2],chosen:[0],tables:[coupling],facts:[result(false)]};
const x=excursionInterval(opening,[0],[result(true)]);
assert.deepEqual(x.now,{lower:-4,upper:101});
assert.deepEqual(x.later,{lower:-105,upper:0});
assert.deepEqual(x.total,{lower:-4,upper:101});
assert.throws(()=>excursionInterval(opening,[1],[result(true,null,1)]));
assert.throws(()=>excursionInterval(opening,[0],[result(null)]));
assert.throws(()=>excursionInterval({...opening,chosen:[1]},[0],[result(true)]));
for(const [bound,p] of [[[-5,0],.5],[[0,1],.5],[[-2,-1],.25],[[1,2],.75]]){
  assert.equal(releaseProbability({lower:bound[0],upper:bound[1]}),p);
  assert.equal(chooseOpening([0],[1],p,p*2**48-1).assigned,1);
  assert.equal(chooseOpening([0],[1],p,p*2**48).assigned,0);
}
assert.throws(()=>chooseOpening([0],[1],NaN,half));
assert.throws(()=>chooseOpening([2,3],[0,1],.5,half));
assert.throws(()=>releaseProbability({lower:1,upper:0}));
assert.deepEqual(chooseOpening([0],[0],.25,0).probabilities,[1]);
assert.deepEqual(chooseOpening([2,0],[0,3],.25,0).readProbabilities,[0,.75,.25]);
console.log('Partial identification, coupled paths, coin boundaries and merged actions verified.');
