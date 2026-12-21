import assert from 'node:assert/strict';
const grid=2**48,H=Math.floor(19*grid/20),L=Math.floor(grid/20);
assert.equal(H+L,grid-1);
const view=(y,u,reflect)=>[y?u<H:u<L,reflect&&!y?grid-1-u:u];
assert.deepEqual(view(true,H,false),view(false,H,false));
assert.notDeepEqual(view(true,H,true),view(false,H,true));
assert.deepEqual(view(true,H,true),view(false,L,true));
console.log('identity collision removed; last unavoidable collision',H);
function* permutations(s){
  if(!s.length){yield [];return}
  for(const x of s)for(const t of permutations(s.filter(y=>x!==y)))yield [x,...t];
}
let pairs=0;
for(let g=2;g<=5;g++){
  const xs=Array.from({length:g},(_,j)=>j);
  const ps=Array.from(permutations(xs));
  for(let a=0;a<=g;a++)for(let b=0;b<=a;b++){
    let best=Infinity;
    for(const p of ps)for(const q of ps){
      const fail=new Set(q.slice(b));
      const n=p.slice(a).filter(v=>fail.has(v)).length;
      best=Math.min(n,best);pairs++;
    }
    const mirror=xs.slice().reverse();
    assert.equal(Math.max(0,g-a-b),best);
    assert.equal(xs.slice(a).filter(x=>mirror.slice(b).includes(x)).length,best);
  }
}
console.log('exhaustive small-grid permutation pairs',pairs);
const {packVerifiedSeries,unpackVerifiedSeries}=await import('../../../../src/runtime/file-paired-coupling.ts');
const versions=['identity','reflected'];
const series=Array.from({length:64},(_,t)=>({first:0,picked:0,hit:false,numerator:0,paid:t%4===0,inspected:t%4===0?false:null}));
for(const first of [0,1])for(const y of [false,true])for(const u of [0,L-1,L,H-1,H,grid-1]){
  const r=structuredClone(series);
  r[0]={first,picked:first^Number(u>=(y?H:L)),hit:u>=(y?H:L)?true:y,numerator:u,paid:true,inspected:y};
  for(const mode of versions){
    const bytes=packVerifiedSeries(mode,r);
    const decoded=unpackVerifiedSeries(bytes);
    assert.equal(decoded.mode,mode);
    assert.deepEqual(decoded.actions,r);
    assert.equal(decoded.extra,Number(mode==='identity'?u>=H:y?u===H:u===L));
  }
}
for(const y of [false,true]){
  const r=series.map(a=>a.paid?{...a,inspected:y,numerator:y?H:L,picked:1}:a);
  const bytes=packVerifiedSeries('reflected',r);
  assert.equal(unpackVerifiedSeries(bytes).extra,16);
  assert.deepEqual(unpackVerifiedSeries(bytes).actions,r);
  assert.throws(()=>unpackVerifiedSeries(bytes.slice(0,-1)));
}
const mix=structuredClone(series);
mix[0]={...mix[0],picked:1,numerator:L};
const payload=packVerifiedSeries('reflected',mix);
for(const tamper of [
  b=>b[0]=0,b=>b[1]|=128,b=>b[b.length-1]|=128
]){
  const bad=payload.slice();tamper(bad);
  assert.throws(()=>unpackVerifiedSeries(bad));
}
assert.throws(()=>unpackVerifiedSeries(new Uint8Array(payload.length+1).map((_,i)=>payload[i]??0)));
assert.throws(()=>packVerifiedSeries('reflect',mix));
for(const bad of [{paid:false},{first:2},{inspected:null},{numerator:-1},{numerator:grid},{picked:0},{hit:1}]){
  const r=structuredClone(mix);Object.assign(r[0],bad);
  assert.throws(()=>packVerifiedSeries('reflected',r));
}
console.log('boundary, label ambiguity, noncanonical encoding, corrupted receipt tests passed');
