import assert from 'node:assert/strict';
import {planHorizon} from '../src/runtime/file-evidence-horizon.ts';
import {jointProfile} from '../src/runtime/file-evidence-joint-filter.ts';
import {priceCross} from './evidence-cross-role-oracle.mjs';

// Independent oracle regression. The runtime and the scorer must agree on
// both action-conditioned read branches, including the locked action draw.
const scopes=['a','b'];
const modes=['contingent','contingentSource','contingentSparse','contingentSparseSource'];
const draws=[0,2**47,2**48-1];
const close=(a,b)=>Math.abs(a-b)<1e-9;
function same(a,b){
  if(typeof a==='number'&&typeof b==='number')return close(a,b);
  if(typeof a!==typeof b||a===null||b===null)return a===b;
  if(typeof a!=='object')return a===b;
  const ak=Object.keys(a),bk=Object.keys(b);
  return ak.length===bk.length&&ak.every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]));
}
function random(seed){
  let x=seed>>>0;
  return ()=>{x=(x*1664525+1013904223)>>>0;return x/2**32;};
}
function fixture(seed){
  const next=random(seed),labels={a:[],b:[]},groups={a:[],b:[]};
  for(const s of scopes){
    for(let i=0;i<32;i++)labels[s].push(next()<.18?null:next()<.5);
    for(let i=0;i<12;i++)groups[s].push(Array.from({length:3},()=>next()<.25?'?':next()<.5?'0':'1').join(''));
  }
  return {labels,groups};
}
let cases=0;
for(const kind of ['full','local','sparse'])for(let seed=1;seed<=12;seed++){
  const {labels,groups}=fixture(seed+kind.length*100);
  const profile=jointProfile(scopes,labels,groups,kind);
  const changes={a:Array(32).fill(true),b:Array(32).fill(false)};
  for(const mode of modes){
    if(mode.includes('Sparse')!==(kind==='sparse'))continue;
    for(const draw of draws){
      const input={scopes,profile,masks:{a:'',b:''},tick:0,remaining:3,reads:1,changes,draw,
        renewal:{mode,episode:0,episodes:3,belief:{a:1,b:1}}};
      const actual=planHorizon(input),expected=priceCross(input);
      assert.ok(same(actual.contingent,expected.contingent),`${kind}/${mode}/${seed}/${draw} contingent`);
      assert.ok(same(actual.returns,expected.returns),`${kind}/${mode}/${seed}/${draw} returns`);
      assert.equal(actual.selected,expected.selected,`${kind}/${mode}/${seed}/${draw} selected`);
      cases++;
    }
  }
}
console.log(JSON.stringify({cases,oracle:'independent-action-conditioned-read.v1',matched:true}));
