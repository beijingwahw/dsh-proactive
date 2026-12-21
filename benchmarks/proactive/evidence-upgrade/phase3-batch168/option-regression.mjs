import assert from 'node:assert/strict';
import { certifyOption, optionDigest, sameOptionCertificate } from '../../../../src/runtime/file-inspection-option.ts';

const positive=certifyOption({
  probability:.25,
  current:{action:0,lower:1,upper:1},
  pass:{action:1,lower:9,upper:9},
  fail:{action:0,lower:9,upper:9},
  queryCost:1,waitCost:0,reserveCost:0});
assert.equal(positive.decision,'query-now');
assert.equal(positive.lowerValue,7);
assert.equal(positive.upperValue,7);
assert.equal(positive.actionStable,false);

const uncertain=certifyOption({
  probability:.5,
  current:{action:0,lower:0,upper:8},
  pass:{action:1,lower:9,upper:12},
  fail:{action:0,lower:-2,upper:4},
  queryCost:1,waitCost:0,reserveCost:0});
assert.equal(uncertain.decision,'wait');
assert.ok(uncertain.lowerValue<0&&uncertain.upperValue>0);

const reserved=certifyOption({
  probability:.5,
  current:{action:0,lower:0,upper:0},
  pass:{action:1,lower:5,upper:5},
  fail:{action:1,lower:5,upper:5},
  queryCost:1,waitCost:0,reserveCost:2});
assert.equal(reserved.decision,'query-now');
assert.equal(reserved.actionStable,false);

assert.throws(()=>certifyOption({
  probability:.5,current:{action:0,lower:2,upper:1},
  pass:{action:0,lower:1,upper:1},fail:{action:0,lower:1,upper:1},
  queryCost:0,waitCost:0,reserveCost:0}));
assert.throws(()=>certifyOption({
  probability:1.1,current:{action:0,lower:0,upper:0},
  pass:{action:0,lower:0,upper:0},fail:{action:0,lower:0,upper:0},
  queryCost:0,waitCost:0,reserveCost:0}));
assert.ok(sameOptionCertificate(positive,JSON.parse(optionDigest(positive))));
console.log('Shared-baseline option certificates verified.');
