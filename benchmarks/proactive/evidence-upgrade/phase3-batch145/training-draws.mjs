// Post-hoc training sensitivity. Integrate the future action draw exactly.
// Fixed external files. Every next training order sees only its own labels.
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const {cases,eligible}=read('inputs.json');
const {rows}=read('history.json');
const seed='b145-train-only-1',grid=2**48,H=Math.floor(grid*19/20),L=Math.floor(grid/20);
const W=[];
for(let i=1;i<10;i+=2)for(let j=1;j<10;j+=2)for(const s of [-1,0,1]){
  const xy=s===0?4*i*j:i*j+30*(s===1?Math.min(i,j):Math.max(0,i+j-10));
  W.push([400-40*i-40*j+xy,40*j-xy,40*i-xy,xy].map(x=>x/400));
}
const obs=Array.from({length:8},(_,key)=>Float64Array.from(W,w=>{
  if(key<4)return w[key];
  const role=(key-4)>>1,p=w[2-role]+w[3];
  return key%2?p:1-p;
}));
function rank(mass){
  let diff=0;
  for(let i=0;i<W.length;i++)diff+=mass[i]*(W[i][1]-W[i][2]);
  return Number(diff>1e-12);
}
function train(y,draws,mode){
  const w=new Float64Array(75).fill(1/75);
  let hits=0;
  for(let i=0;i<32;i++){
    const read=mode!=='free'&&i%4===0;
    const j=rank(w);
    const k=draws[i]<(read&&!y[i][j]?L:H)?j:1-j;
    hits+=y[i][k];
    if(mode==='static')continue;
    const inspectedOnly=read&&mode==='inspectionOnly';
    const role=inspectedOnly?j:k;
    const likelihood=obs[read&&j!==k&&!inspectedOnly?2*y[i][0]+y[i][1]:4+2*role+y[i][role]];
    let z=0;
    for(let n=0;n<75;n++)z+=(w[n]*=likelihood[n]);
    for(let n=0;n<75;n++)w[n]=(23*w[n]/z+1/75)/24;
  }
  return {rank:rank(w),hits};
}
const modes=['paid','free','inspectionOnly','static'];
const sources=eligible.map(source=>{
  const group=rows.filter(r=>r.source===source);
  const input=group.map(r=>cases.find(c=>c.key===r.key));
  assert.equal(input.length,4);
  for(let i=0;i<2;i++)assert.deepEqual(input[i].values,input[i+2].values);
  assert.deepEqual(input[0].values.map(([a,b])=>[b,a]),input[1].values);
  const targets=input.map(c=>c.values.map(pair=>pair.map(x=>Number(x>=0&&x<=1000))));
  for(const [i,c] of input.entries())for(const mode of modes){
    const x=train(targets[i],c.draws.map(d=>d[1]),mode);
    assert.equal(x.hits,group[i].scores[mode].trainingHits);
    assert.equal(x.rank,group[i].scores[mode].rank);
  }
  // Standardize to a single series and average the two role orders. No
  // evaluation reads. Exclude training hits but charge all eight training reads.
  const expected=targets.slice(0,2).map(y=>[0,1].map(k=>y.slice(32).reduce((s,v)=>
    s+(H*v[k]+(grid-H)*v[k^1])/grid,0)));
  const trials=Array.from({length:256},(_,rep)=>{
    const tape=createHash('shake256',{outputLength:192}).update(JSON.stringify([seed,source,rep])).digest();
    const draws=Array.from({length:32},(_,i)=>tape.readUIntBE(i*6,6));
    return Object.fromEntries(modes.map(mode=>{
      const payoff=expected.reduce((s,v,i)=>s+v[train(targets[i],draws,mode).rank],0)/2;
      return [mode,10.5*payoff-2.2*64-(mode==='free'?0:8*.4)];
    }));
  });
  const gains=Object.fromEntries(modes.slice(1).map(k=>{
    const delta=trials.map(t=>t.paid-t[k]);
    return [k,{mean:delta.reduce((a,b)=>a+b,0)/delta.length,positive:delta.filter(x=>x>1e-9).length,
      negative:delta.filter(x=>x< -1e-9).length}];
  }));
  return {source,gains,trials};
});
const mean=Object.fromEntries(modes.slice(1).map(k=>[k,sources.reduce((s,r)=>s+r.gains[k].mean,0)/sources.length]));
const out={seed,kind:'post-hoc fixed files, training draw sensitivity only',sources,mean};
if(process.argv[2]==='--record')writeFileSync(new URL('training-draws.json',import.meta.url),JSON.stringify(out),{flag:'wx'});
else assert.deepEqual(out,read('training-draws.json'));
console.log(JSON.stringify({mean,perSource:sources.map(({source,gains})=>[source,gains.free])}));
