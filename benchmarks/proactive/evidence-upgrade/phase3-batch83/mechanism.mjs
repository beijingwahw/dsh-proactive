import assert from 'node:assert/strict';
import {planRevisionYield,delayCost} from '../../../../src/runtime/revision-yield.ts';
const row=(ref,...goals)=>({ref,offers:goals.map((goal,i)=>({version:String(i),goal}))});
const plan=(rows,ref,arm='yield',horizon=1,train=40)=>planRevisionYield(rows,{ref,index:rows.length,train,horizon,readCost:1,waitPremium:1},arm);
assert.equal(delayCost({first:0,weeks:1},1,1,1,1),2);
assert.equal(delayCost({first:null,weeks:1},1,2,1,1),0);
assert.equal(delayCost({first:null,weeks:2},1,2,1,1),1);
assert.equal(delayCost({first:1,weeks:2},1,2,1,1),1);
const one=plan([row('a','yes')],'b');
const many=plan([row('a','yes','no','another')],'b');
assert.equal(one.waitCost,many.waitCost);
assert.equal(one.wantRead,many.wantRead);
assert.ok(many.expectedVerified>one.expectedVerified);
const missing=plan([row('a',null)],'b');
assert.ok(missing.expectedMissing>0 && missing.expectedVerified<one.expectedVerified);
assert.equal(missing.demandWithin,one.demandWithin);
assert.deepEqual(plan([row('a','future')],'b','yield',2).evidence,[]);
assert.throws(()=>plan([row('a','id'),row('b','id')],'c'));
assert.throws(()=>planRevisionYield([row('future')],{ref:'other',index:0,horizon:1,train:4,readCost:1,waitPremium:1},'yield'));
console.log('Cost, multiplicity, censoring, provenance and missingness controls passed');

// One public offer in three completed weeks. Its missing verdict changes the
// training context of the following quiet week, with an identical public timeline.
const history=[row('a'),row('b',null),row('c')];
const informed=plan(history,'d');
const visible=plan(history,'d','public');
assert.ok(Math.abs(informed.oneWeek-.44)<1e-12);
assert.ok(Math.abs(visible.oneWeek-.55)<1e-12);
assert.equal(informed.wantRead,false);
assert.equal(visible.wantRead,true);
assert.equal(plan([row('a'),row('b','accepted'),row('c')],'d').wantRead,true);
console.log('Synthetic missing-outcome contrast passed: one-week probabilities of first arrival .44 and .55');
