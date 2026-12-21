import assert from 'node:assert/strict';
import {allocateReview} from '../../../../src/runtime/release-review-allocation.ts';

const week=604800000, start=Date.UTC(1970,0,4)+330*8*week*1;
const budget={periodWeeks:8,maxReads:2,allocation:'evidence'};
const past=Array.from({length:6},(_,i)=>({at:start+i*week,id:'past-'+i,version:'1.0.0',chosen:'@skip',
  predictions:{client:.75,'@skip':0}}));
const facts=[...Array(9).fill(0),1,1,1,1].map(hit=>({consumer:'client',upstream:'1.0.0',hit}));
const base={chosen:'@skip',reason:'price',predictions:{client:.24,'@skip':0}};
const invoke=(mode,history=facts,version='1.2.0')=>allocateReview({...budget,allocation:mode},start+6*week,start,
  version,.25,base,history,past);
assert.equal(invoke('opportunity').chosen,'@skip');
const see=invoke('evidence');
assert.equal(see.chosen,'client');
assert.equal(see.allocation.marginalCost,0);
assert.ok(Math.abs(see.allocation.bonuses.client - .76*(.25-2/11))<1e-12);
assert.equal(invoke('evidence',facts,'2.0.0').chosen,'@skip');
assert.equal(invoke('evidence',facts.filter(r=>r.hit===1)).chosen,'@skip');
const costly={chosen:'client',reason:'positive-margin',predictions:{client:.5,'@skip':0}};
past[0].chosen='client';
const wait=allocateReview(budget,start+6*week,start,'1.0.0',.25,costly,facts,past);
assert.equal(wait.chosen,'@skip');
assert.equal(wait.allocation.marginalCost,.5);
assert.equal(wait.allocation.bonuses.client,0);
assert.equal(allocateReview(budget,start+7*week,start,'1.0.0',.25,costly,facts,past).chosen,'client');
console.log('passed numeric opportunity cost, decision-changing evidence, unsupported transitions and period expiry');
