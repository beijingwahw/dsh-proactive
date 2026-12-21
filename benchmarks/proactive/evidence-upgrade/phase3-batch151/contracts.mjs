import {revisionValue} from '../../../../src/runtime/file-paired-write-host.ts';
import {WriteMemory} from '../../../../src/runtime/file-paired-write.ts';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
const encode=row=>Buffer.from(JSON.stringify({schema:'config.v1',unit:'ms',revision:1,value:1000,...row})).toString('base64');
for(const value of [0,800,801,1000,1001,1250,1251]){
  assert.equal(revisionValue(encode({value}),value<=1000),value);
  assert.throws(()=>revisionValue(encode({value}),value>1000));
}
for(const row of [{unit:'s'},{revision:0},{schema:'moved'},{value:-1},{value:1.5},
                   {value:2**55},{value:'950'},{hit:true},{value:null},{goalAchieved:false}]){
  assert.throws(()=>revisionValue(encode(row),false));
  assert.throws(()=>revisionValue(encode(row),true));
}
const actor=new WriteMemory(prior,'adaptive');
const pristine=new WriteMemory(prior,'adaptive');
prior.emissions[0].reverse();
for(let i=0;i<96;i++){
  const a=actor.plan(0);
  assert.deepEqual(a,pristine.plan(0));
  assert.throws(()=>actor.plan(0));
  const first=a.first;
  a.weights.reverse();
  a.branches[0].p[0]=0;
  a.first=1-a.first;
  const v=a.choice?900:null;
  for(const bad of [-1,NaN,Infinity,1.5])assert.throws(()=>actor.settle(first,bad,v,0));
  assert.throws(()=>actor.settle(first,900,v,0,1));
  if(a.choice)assert.throws(()=>actor.settle(first,900,901,0));
  const result=actor.settle(first,900,v,0);
  assert.deepEqual(result,pristine.settle(first,900,v,0));
  if(result.mass)result.mass[0][0]=1;
  result.posterior.reverse();
}
assert.throws(()=>actor.plan(0));
console.log('Schema, threshold, original pre-action evidence and retry integrity passed');
