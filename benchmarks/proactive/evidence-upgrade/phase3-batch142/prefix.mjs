// Post-hoc diagnostic. Every trial restores the actual *pre*-inspection
// history, then randomizes only the 16-window block. No refitting.
import {RetentionFilter} from '../../../../src/runtime/file-paired-retention.ts';
import {planAcquisition} from '../../../../src/runtime/file-paired-acquisition.ts';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';

const read=name=>readFileSync(new URL(name,import.meta.url));
const {cases}=JSON.parse(read('./inputs.json'));
const {rows}=JSON.parse(read('./contrast.json'));
const record=process.argv[2]==='--record';
assert.equal(process.argv.length,record?3:2);
const seed='b142-fixed-history-1',trials=64;
const grid=2**48,H=Math.floor(grid*19/20)/grid,L=Math.floor(grid/20)/grid;
const worlds=[];
for(let i=1;i<10;i+=2)for(let j=1;j<10;j+=2)for(const r of [0,1,2]){
  const x=i/10,y=j/10;
  const q=.25*x*y+.75*(r===0?Math.max(0,x+y-1):r===1?x*y:Math.min(x,y));
  worlds.push([1-x-y+q,y-q,x-q,q]);
}
const sum=a=>a.reduce((s,x)=>x+s,0);
const mean=a=>sum(a)/a.length;
const sign=x=>Math.abs(x)<1e-10?0:Math.sign(x);
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,JSON.stringify({a,b}));

function fixed(c,trace,row){
  const i=row.t;
  const plan=JSON.parse(trace.windows[i].receipt);
  assert.equal(plan.id,row.decision);
  const {reference}=plan.retention;
  const restore=()=>{
    const filter=new RetentionFilter('adapt',worlds,trace.checkpoints[0].weights);
    for(let k=32;k<i;k++)filter.observe(trace.windows[k].result.labels);
    return filter;
  };
  restore().plan(reference,null).joint.forEach((x,k)=>close(x,plan.joint[k]));
  function run(role,actions,coins,check){
    const filter=restore(),scores=[0,0],path=[];
    for(let j=0;j<16;j++){
      const world=filter.plan(reference,null);
      let first=world.preferred,paid=false;
      if(!j){first=role;paid=true;}
      else if(j%4===0){
        const a=planAcquisition({rule:'paired-acquisition.v1',mode:'impact',coins},i+j,filter,world);
        first=a.first;paid=a.read;
      }
      const y=c.values[i+j].map(v=>Number(0<=v&&v<=1000));
      if(j%4)scores[Number(j>3)]+=H*y[first]+(1-H)*y[first^1];
      const chosen=actions[j]<grid*(paid&&!y[first]?L:H)?first:first^1;
      path.push([first,Number(paid),chosen,y[chosen]]);
      filter.observe(y.map((v,k)=>k===chosen||(paid&&k===first)?Boolean(v):null));
    }
    if(check)assert.deepEqual(path,row.paths[role+1]);
    return scores;
  }
  function pair(actions,coins,check=false){
    const left=run(0,actions,coins,check),right=run(1,actions,coins,check);
    const d=left.map((a,k)=>a-right[k]);
    return [d[0],d[1],sum(d)];
  }
  const actual=pair(c.draws.slice(i,i+16).map(d=>d[1]),c.coins,true);
  const names=['near','tail','total'];
  names.forEach((name,k)=>close(actual[k],row.truth[name]));
  const values=Array.from({length:trials},(_,rep)=>{
    const raw=createHash('shake256',{outputLength:32*6}).update(JSON.stringify(
      [seed,row.source,trace.repeat,i,rep])).digest();
    const u=Array.from({length:32},(_,k)=>raw.readUIntBE(6*k,6));
    return pair(u.slice(0,16),u.slice(16));
  });
  const stats=Object.fromEntries(names.map((name,k)=>{
    const xs=values.map(v=>v[k]),p=row.forecast[name];
    const up=xs.filter(x=>sign(x)>0).length,down=xs.filter(x=>sign(x)<0).length;
    return [name,{mean:mean(xs),up,down,ties:trials-up-down,
      mse:mean(xs.map(x=>(x-p)**2)),zero:mean(xs.map(x=>x*x)),
      short:mean(xs.map(x=>(x-row.forecast.near)**2))}];
  }));
  return {key:row.key,source:row.source,t:i,decision:row.decision,forecast:row.forecast,
    original:row.truth,impact:row.impact,eligible:row.eligible,stats};
}

const meta=JSON.parse(read('./protocol.json')).cases;
const all=cases.flatMap(c=>{
  const trace=JSON.parse(gunzipSync(read('./traces/'+c.key+'-horizon.json.gz')));
  assert.equal(c.key,trace.key);
  trace.repeat=meta.find(r=>r.key===c.key).repeat;
  return rows.filter(r=>r.key===c.key).map(r=>fixed(c,trace,r));
});
assert.equal(all.length,cases.length*4);

function summarize(group){
  const scores={};
  for(const name of ['near','tail','total']){
    const a=group.map(r=>r.stats[name]);
    scores[name]={mse:mean(a.map(s=>s.mse)),zero:mean(a.map(s=>s.zero)),
      short:mean(a.map(s=>s.short)),different:sum(a.map(s=>s.up+s.down)),
      ever:a.filter(s=>s.up+s.down>0).length,
      reversal:a.filter(s=>s.up&&s.down).length};
  }
  const gap={};
  for(const k of ['impact','near','total']){
    gap[k]=13/32*sum(group.filter(r=>r.eligible).map(r=>
      r.stats.total.mean*sign(k==='impact'?r.impact:r.forecast[k])));
  }
  return {contexts:group.length,scores,gap};
}
const bySource=Object.fromEntries([...new Set(all.map(r=>r.source))].map(
  s=>[s,summarize(all.filter(r=>r.source===s))]));
const out={seed,trials,scope:'Descriptive only. Histories from horizon, fixed revisions, impact continuation.',
  overall:summarize(all),bySource,rows:all};
console.log(JSON.stringify(out.overall));
if(record)writeFileSync(new URL('./prefix.json',import.meta.url),JSON.stringify(out,null,2),{flag:'wx'});
else assert.deepEqual(out,JSON.parse(read('./prefix.json')));
