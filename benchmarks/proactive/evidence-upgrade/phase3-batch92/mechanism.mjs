import assert from 'node:assert/strict';
import {selectTransportReview} from '../../../../src/runtime/transported-release-review.ts';
const receipt=(receipt,consumer,upstream,range,hit,evaluation=false)=>({receipt,consumer,upstream,range,hit,evaluation});
const facts=[
  receipt('h1','lib','1.2.0','^1.0.0',0),
  receipt('h2','lib','1.3.0','^1.0.0',0),
  receipt('h3','lib','1.4.0','^1.0.0',0),
];
const w={version:'2.0.0',evaluation:true,candidates:[{name:'lib',version:'1.0.4'}]};
const get=(arm, rows=facts, window=w)=>selectTransportReview(window,rows,{arm,price:.25});
assert.equal(get('range').predictions.lib,2/3);
assert.equal(get('bit').predictions.lib,1/5);
assert.equal(get('bit').chosen,'@skip');
assert.equal(get('range').chosen,'lib');
assert.deepEqual(get('range').localOrigins.lib,[['h3','h3']]);
assert.equal(get('range',[],w).predictions.lib,.5);
const changed=[...facts,receipt('h4','lib','2.0.0','^2.0.0',0,true)];
assert.equal(get('range',changed).predictions.lib,1/5);
assert.equal(get('frozen',changed).predictions.lib,2/3);
assert.equal(get('range',changed).chosen,'@skip');
assert.equal(get('bit',facts.map(({range,...r})=>r)).predictions.lib,1/5);
assert.equal(get('range',facts,{...w,evaluation:false}).reason,'training');
console.log('passed: version change flips an action, new declaration supersedes forecast, frozen history, bit-only projection');
