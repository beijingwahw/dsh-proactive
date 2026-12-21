import assert from 'node:assert/strict';
import {selectFrozenFrequency} from '../../../../src/runtime/frozen-review-frequency.ts';

const window={evaluation:true,candidates:[{name:'b',version:'2.1.0'},{name:'a',version:'3.0.0'}],version:'8.0.0'};
const row=(name,receipt,status,evaluation)=>({consumer:name,receipt,status,evaluation});
const train=[row('a','r1','allowed',false),row('a','r2','absent',false),row('b','r3','excluded',false)];
const options={price:.5};
const p=selectFrozenFrequency(window,train,options);
assert.equal(p.chosen,'b');
assert.deepEqual(p.predictions,{a:1/4,b:2/3,'@skip':0});
assert.deepEqual(p.localOrigins.b,[['r3','r3']]);
assert.deepEqual(selectFrozenFrequency(window,[...train,row('a','r4','excluded',true)],options),p);
assert.equal(selectFrozenFrequency(window,[],options).chosen,'@skip');
assert.throws(()=>selectFrozenFrequency(window,[row('a','unknown',null,false)],options));
console.log('passed: fitted frequencies, missing observations, original receipts, frozen inference, price ties');
