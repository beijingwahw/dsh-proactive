// Two distinct observations can have identical action and draw. Only the
// part not entailed by the action can be credited to retaining more data.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {decodeSelection,WriteMemory} from '../../../../src/runtime/file-paired-write.ts';
const n=2**48,L=Math.floor(n/20),H=Math.floor(19*n/20);
for(const u of [0,1])for(const d of [0,L-1,L,H-1,H,n-1])for(const ok of [false,true]){
  const dispatch=x=>d<(x?H:L)?u:1-u;
  const actual=dispatch(ok);
  const support=[false,true].filter(x=>dispatch(x)===actual);
  const expected=support.length===1?support[0]:null;
  assert.equal(decodeSelection(u,actual,d,true),expected);
  if(expected===null)assert.throws(()=>decodeSelection(u,1-actual,d,true));
  assert.equal(decodeSelection(u,d<H?u:1-u,d,false),null);
  assert.throws(()=>decodeSelection(u,d<H?1-u:u,d,false));
}
for(const d of [-1,n,NaN])assert.throws(()=>decodeSelection(1,0,d,true));
const prior=JSON.parse(readFileSync(new URL('../phase3-batch147/prior.json',import.meta.url)));
const prefix=(mode='adaptive')=>{
  const x=new WriteMemory(prior,mode);
  for(let i=0;i<32;i++){
    x.plan(i%2);
    x.settle(i%2,i%4<2?930:1110,null,0);
  }
  const a=x.plan(0);
  assert.ok(a.choice>0);
  assert.throws(()=>x.settle(1-a.first,900,null,L));
  assert.throws(()=>x.settle(a.first,900,1200,L));
  return {x,u:a.first};
};
function branch(value,draw,mode,pass){
  const {x,u}=prefix(mode);
  const s=x.settle(1-u,900,value,draw);
  assert.throws(()=>x.settle(1-u,900,value,draw));
  const posts=[];
  for(let i=0;i<3;i++){
    const a=x.plan(0);
    const k=pass===null?1-u:u;
    const d=k===a.first?0:n-1;
    const prev=a.branches.map(q=>q.p[k]);
    a.branches[0].p[k]=.999; // a caller cannot change original predictions
    const r=x.settle(k,pass?950:1150,null,d);
    const raw=a.weights.map((w,j)=>w*(pass?prev[j]:1-prev[j]));
    const z=raw.reduce((a,b)=>a+b,0);
    const expected=raw.map(v=>v/z);
    expected.forEach((v,j)=>assert.ok(Math.abs(v-r.posterior[j])<1e-12));
    posts.push(r);
  }
  return {u,s,posts,end:x.plan(0)};
}
const near=branch(1020,L,'adaptive',false);
const far=branch(2000,L,'adaptive',false);
const other=branch(900,H,'adaptive',false);
const retry=branch(1020,H,'adaptive',false);
assert.deepEqual(near.s.routes,['none','fail','fail','near-fail']);
assert.deepEqual(other.s.routes,['none','none','pass','near-pass']);
assert.deepEqual(retry.s.routes,['none','none','fail','near-fail']);
assert.deepEqual(near.s.routes.slice(0,3),far.s.routes.slice(0,3));
assert.notDeepEqual(near.end.p,far.end.p);
assert.notDeepEqual(far.posts[2].posterior,branch(2000,L,'adaptive',true).posts[2].posterior);
assert.deepEqual(branch(2000,L,'adaptive',null).posts[2].posterior,[.25,.25,.25,.25]);
assert.equal(far.posts[2].support,3);
assert.equal(far.posts[2].committed,true);
assert.equal(far.end.index,36);
assert.equal(far.end.remaining,15);
console.log('All native intervals, equal-action counterexamples, support and likelihood update passed');
