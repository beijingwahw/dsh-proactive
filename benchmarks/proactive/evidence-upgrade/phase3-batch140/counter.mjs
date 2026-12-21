// Synthetic counterexamples are mechanism checks, never task outcomes.
import assert from 'node:assert/strict';
import {attribute} from './values.mjs';

const test=v=>attribute(v.map(x=>x+5),v.map((_,i)=>BigInt(i)<<48n),[0,4]);
const synergy=test([0,0,0,1]);
assert.equal(synergy.gain,1);
assert.deepEqual(synergy.events.map(e=>e.shapley),[.5,.5]);
assert.deepEqual(synergy.events.map(e=>e.drop),[1,1]);
const redundant=test([0,1,1,1]);
assert.deepEqual(redundant.events.map(e=>e.drop),[0,0]);
assert.deepEqual(redundant.events.map(e=>e.shapley),[.5,.5]);
const cancel=test([0,-1,1,0]);
assert.equal(cancel.gain,0);
assert.deepEqual(cancel.events.map(e=>e.shapley),[-1,1]);
const xor=test([0,1,1,0]);
assert.equal(xor.events.filter(e=>e.low<0&&e.high>0).length,2);
assert.deepEqual(xor.events.map(e=>e.shapley),[0,0]);
assert.equal(xor.bySize[1],1);
assert.equal(xor.half,.5);
const tie=test([0,0,0,0]);
assert.equal(tie.events.filter(e=>e.changed>0).length,2);
assert.equal(tie.events.filter(e=>e.high!==e.low).length,0);
assert.deepEqual(attribute([6],[0n],[]).events,[]);
assert.throws(()=>attribute([1,2],[0n,1n],[0])); // future label leaked
assert.throws(()=>attribute([1,2],[0n,0n],[0])); // unchanged action changes reward
assert.throws(()=>attribute([0,1,2],[0n,0n,1n],[0]));
assert.throws(()=>attribute([0,0],[0n,0n],[64]));
console.log('Synergy, redundancy, cancellation, sign reversal, payoff ties and future leakage checked.');
