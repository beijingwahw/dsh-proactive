import assert from 'node:assert/strict';
import {creditTable} from '../../../../src/runtime/file-inspection-credit.ts';
// A retained signal stops the next purchase. That later answer cannot
// be used just because the full logger once saw it. A hit at step 3
// would earn 101 tenths. Direct is zero incremental reward throughout.
const two=[{bit:1,gain:-4},{bit:2,gain:-4},{bit:4,gain:101}];
function policy(i,retained){
  if(!i)return true;
  if(i===1)return !(retained&1);
  return Boolean(retained&2);
}
const r=creditTable(two,policy);
assert.deepEqual([...r.choices],[3,1,7,1,3,1,7,1]);
assert.deepEqual([...r.credits],[-8,-4,93,-4,-8,-4,93,-4]);
assert.equal(r.credits[7]-r.credits[0],4);
assert.equal(r.credits[3]-r.credits[2],-97);
assert.equal(r.credits[1]-r.credits[0],4);
assert.throws(()=>creditTable([{bit:2,gain:-4}],policy));
assert.throws(()=>creditTable([{bit:1,gain:105}],policy));
assert.throws(()=>creditTable(Array(17).fill({bit:0,gain:-4}),policy));
assert.throws(()=>creditTable(two,()=>undefined));
console.log('Same write can change sign. Unpurchased evidence is unavailable.');
