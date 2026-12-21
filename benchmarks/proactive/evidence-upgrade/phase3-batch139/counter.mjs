// The same forecast must not collapse the control arms into the treatment.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import * as policy from '../../../../src/runtime/file-paired-advantage.ts';
import {advantageProfile} from '../../../../src/runtime/file-paired-advantage-table.ts';
import {planTransfer} from '../../../../src/runtime/file-paired-transfer-price.ts';
import {settleReserve} from '../../../../src/runtime/file-paired-reserve.ts';
const bytes=readFileSync(new URL('./fit.json',import.meta.url));
const q=[.2,.45,.05,.3];
const world={joint:q,reference:0,preferred:1,first:1,draw:null,
  kernels:['stay','standard','fast','level','left','right','swap'],
  probabilities:Array(7).fill(1/7),forecasts:Array(7).fill(q)};
const cfg={rule:'paired-advantage.v1',phase:0,coins:Array(16).fill(0)};
const bank={remaining:4,offers:[]};
const get=(mode,x=world,b=bank,i=33)=>policy.planAdvantage({...cfg,mode},i,x,b);
for(const mode of ['fixed','transfer','reserve','adapt']){
  const actual=get(mode);
  const expected=planTransfer({...cfg,mode,rule:'paired-transfer-price.v1'},33,world,bank);
  assert.equal(actual.first,1,mode+' lost the rival');
  assert.deepEqual(actual,{...expected,advantage:null});
}
assert.equal(advantageProfile.id,createHash('sha256').update(bytes).digest('hex'));
assert.deepEqual(advantageProfile.table,JSON.parse(bytes).table);
for(const row of advantageProfile.table){
  assert.ok(Object.isFrozen(row)&&Object.isFrozen(row.mean));
}
const bin=get('calibrated').advantage;
assert.equal(bin.bin,5);
assert.equal(bin.score,advantageProfile.table[5].calibrated);
assert.deepEqual(bin.mean,advantageProfile.table[5].mean);
assert.equal(get('calibrated').price,0);
assert.equal(get('calibrated').first,0);
assert.equal(get('calibrated',{...world,draw:0,first:0},bank,32).advantage.reason,'inspection');
assert.equal(get('calibrated',world,{remaining:0,offers:[]}).advantage.reason,'exhausted');
assert.equal(get('now').advantage.score,advantageProfile.table[5].now);
assert.equal(settleReserve(get('fixed'),null).after.remaining,3);
assert.equal(settleReserve(get('calibrated'),null).after.remaining,4);
const synthetic={sources:6,events:30,mean:[-.1,.3,-.1],calibrated:.08,now:-.12,ignoreCost:.18,pooled:.1};
for(const [mode,accept] of [['calibrated',true],['now',false],['ignoreCost',true],['pooled',true]]){
  assert.equal(policy.selectAdvantage(synthetic,mode).accept,accept);
}
for(const row of [{...synthetic,sources:5},{...synthetic,calibrated:null}]){
  assert.deepEqual(policy.selectAdvantage(row,'calibrated'),{score:null,accept:false});
}
for(const bad of [NaN,Infinity,-Infinity])assert.throws(()=>policy.selectAdvantage({...synthetic,calibrated:bad},'calibrated'));
console.log('Control separation, signed values, positive and unsupported contrasts checked');
