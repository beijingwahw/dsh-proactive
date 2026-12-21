import assert from 'node:assert/strict';
import {selectTransportReview} from '../../../../src/runtime/transported-release-review.ts';

const fact=(receipt,consumerVersion,upstream,range,hit)=>({receipt,consumer:'client',consumerVersion,upstream,range,hit,evaluation:true});
const rows=[fact('paid-7','7.1.0','7.1.0','^7.0.0',0),fact('paid-8','8.0.0','8.0.0','^8.0.0',0)];
const predict=(version,history=rows,arm='range-major')=>selectTransportReview(
  {version:'8.0.4',candidates:[{name:'client',version}],evaluation:true},history,{arm,price:.4});
const v7=predict('7.2.0'),v8=predict('8.0.4');
assert.equal(v7.predictions.client,2/3,'the last read of 8.x must not overwrite 7.x evidence');
assert.equal(v8.predictions.client,1/3);
assert.equal(v7.chosen,'client');assert.equal(v8.chosen,'@skip');
assert.deepEqual(v7.scope.sources,{client:'paid-7'});
assert.deepEqual(v7.scope.calibration,{hits:[1,2],totals:[3,3]});
const continued=[...rows,fact('paid-7again','7.3.0','8.0.1','^7.0.0',1)];
assert.equal(predict('7.4.0',continued).predictions.client,3/4);
assert.equal(predict('8.1.0',continued).predictions.client,1/3);
assert.equal(predict('9.0.0',continued).predictions.client,2/5);
assert.equal(predict('7.2.0',rows,'range').predictions.client,1/3);
const legacy=predict('7.4.0',[...continued,fact('unversioned',undefined,'8.0.4','^8.0.0',0)]);
assert.equal(legacy.scope.sources.client,'paid-7again');
assert.equal(legacy.predictions.client,3/4);
assert.equal(predict('70000000000000000001.0.0',[fact('large','70000000000000000000.1.0','8.0.0','^8.0.0',0)]).scope.sources.client,null);
console.log('passed interleaved lines, conditional predictions, source receipts, missing legacy versions and distinct large majors');
