import assert from 'node:assert/strict';
import {planHorizon} from '../src/runtime/file-evidence-horizon.ts';
import {jointProfile} from '../src/runtime/file-evidence-joint-filter.ts';
import {priceCross} from './evidence-cross-role-oracle.mjs';
const scopes=['a','b'],changes={a:Array(32).fill(true),b:Array(32).fill(true)};
const high=2**48-1,mid=2**47;
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-9,x+' vs '+y);
function group(i){
  const x=String((i>>1)&1),z=String((i>>2)&1);
  return i%2?['?'+z+'?',x+'?'+x]:[x+x+'?','??'+z];
}
const labels={a:[],b:[]},past={a:[],b:[]};
for(let i=0;i<10;i++){
  const pair=group(i);
  for(const [j,s] of scopes.entries()){
    if(i<8)labels[s].push(...[...pair[j]].map(x=>x==='?'?null:x==='1'),s==='a');
    else past[s].push(pair[j]);
  }
}
const profile=jointProfile(scopes,labels,past);
const input={scopes,profile,masks:{a:'',b:''},tick:0,remaining:3,reads:1,changes,
  renewal:{mode:'filter',episode:2,episodes:3,belief:{a:1,b:1}}};
const previous=planHorizon(input);
near(previous.returns['inspect:b']-previous.returns.none,.018921351962818633);
assert.equal(previous.selected,'inspect:b');
assert.equal(previous.experiment.preferred,'a');
// At the upper grid cell B itself executes. Inspecting it adds exactly
// zero evidence and consumes both the fee and a later opportunity.
const offer=draw=>planHorizon({...input,draw,renewal:{...input.renewal,mode:'contingent'}});
const a=offer(0),b=offer(high);
assert.deepEqual(a.experiment,b.experiment);
assert.deepEqual(a.contingent.branches,b.contingent.branches);
assert.equal(a.contingent.action,'a');
assert.equal(b.contingent.action,'b');
assert.deepEqual(Object.keys(a.returns),['none','inspect:b']);
assert.deepEqual(Object.keys(b.returns),['none','inspect:a']);
assert.equal(a.selected,'inspect:b');
assert.notEqual(b.selected,'inspect:b');
assert.ok(a.contingent.expected>=previous.returns[previous.selected]-1e-9);
