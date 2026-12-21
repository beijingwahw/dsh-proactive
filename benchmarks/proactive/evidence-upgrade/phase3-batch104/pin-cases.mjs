import assert from 'node:assert/strict';
import {pinForecast, discoverRevision} from '../../../../src/runtime/release-review-pin.ts';
const offered=[{name:'client',version:'5.3.8'}];
const f=(receipt,consumerVersion,range,consumer='client')=>({receipt,consumer,consumerVersion,range});
const facts=[f('good','5.3.1','5.3.1'),f('range','5.3.2','^5.3.2'),f('older','4.0.0','4.0.0'),f('else','5.3.3','5.3.3','other'),
  f('absent','5.3.4',null),f('legacy',undefined,'5.3.5')];
const score=u=>pinForecast(u,offered,facts,{client:.1}).candidates.client;
assert.deepEqual(score('5.3.9').sources,[['good',true],['range',false],['absent',false]]);
assert.equal(score('5.3.9').weight,.2);
assert.ok(Math.abs(score('5.3.9').conditionalHit-.28)<1e-12);
assert.ok(Math.abs(score('5.3.8').conditionalHit-.08)<1e-12);
assert.equal(pinForecast('5.3.9',offered,[],{client:.1}).candidates.client.conditionalHit,.1);
assert.equal(discoverRevision('5.3.9',offered,new Map(),2,'@skip').probe,'client');
assert.equal(discoverRevision('5.3.9',offered,new Map([['client','pending']]),2,'@skip').probe,null);
assert.equal(discoverRevision('5.3.9',offered,new Map(),1,'@skip').probe,null);
assert.equal(discoverRevision('6.0.0',offered,new Map(),2,'@skip').probe,null);
console.log('passed exact prediction, wrong line, counterevidence, empty source, committed and scarce-credit cases');
