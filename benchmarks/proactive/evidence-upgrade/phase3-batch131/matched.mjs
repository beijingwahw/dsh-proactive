// Post-hoc replay of identical acquisition dates under different learning
// rules. A schedule from another trajectory is an offline intervention,
// not an admissible independent policy. Keep it out of the actor.
import {read,simulate,cases,paths,drawsFor,seed} from './replay.mjs';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';

function one(i,coins,draws,when){
  const dates=[],paidActions=new Map();
  const full=simulate(i,'timed',coins,draws,when,false,null,{dates,paidActions});
  const replay=mode=>simulate(i,mode,coins,draws,when,false,null,{force:dates,paidActions});
  assert.deepEqual(replay('uniform'),full);
  assert.equal(dates.length,64);
  assert.equal(dates.filter(Boolean).length,16);
  const row={};
  for(const k of ['frozen','masked','reset','shuffle']){
    const r=replay(k);
    row[k]={all:full.hits-r.hits,common:full.unpaid-r.unpaid};
  }
  const skip=simulate(i,'noRead',coins,draws,when);
  row.skip={all:full.hits-skip.hits,common:full.unpaid-skip.unpaid};
  // Keep the inspection and its role draw. If the filter is frozen, the
  // paid action has to be identical, so all differences are unpaid.
  return row;
}

function summary(rows){
  const sum={};
  for(const k in rows[0]){
    sum[k]={};
    for(const f of ['all','common'])sum[k][f]=rows.reduce((n,r)=>n+r[k][f],0);
  }
  return sum;
}
const actual=cases.map((c,i)=>one(i,c.coins,c.draws.slice(32).map(x=>x[1]),c.when));
for(const [i,p] of paths.entries())assert.equal(actual[i].frozen.common,p.scores.timed.eval.unpaidGoals-p.scores.frozen.eval.unpaidGoals);
const trials=[];
const src=Object.fromEntries([...new Set(paths.map(p=>p.source))].map(n=>[n,[]]));
for(let rep=0;rep<64;rep++){
  const results=cases.map((c,i)=>{
    const {coins,draws,when}=drawsFor(rep,i);
    const r=one(i,coins,draws,when);
    src[paths[i].source].push(r);
    return r;
  });
  trials.push(summary(results));
}
const mean=rows=>{
  const stats=summary(rows);
  for(const k in stats)for(const f in stats[k])stats[k][f]/=64;
  return stats;
};
const result={postHoc:true,seed,scope:'timed minus control at forced timed dates except skip',
  observed:summary(actual),mean:mean(trials),sources:Object.fromEntries(Object.entries(src).map(([n,xs])=>[n,mean(xs)])),trials};
if(process.argv[2]==='--record')writeFileSync(new URL('./matched.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./matched.json')));
console.log(result.observed,result.mean);
