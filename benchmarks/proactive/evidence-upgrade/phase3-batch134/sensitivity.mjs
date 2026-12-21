import {seed,simulate,cases,paths,read,drawsFor} from './replay.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const grades=JSON.parse(read('./scores.json'));
const modes=JSON.parse(read('./inputs.json')).arms;
for(const [i,c] of cases.entries())for(const m of modes)simulate(i,m,c.coins,c.draws.slice(32).map(x=>x[1]),true);
const trials=[];
const fresh=()=>Object.fromEntries(modes.map(k=>[k,{hits:0,unpaid:0,conditional:0,writes:0,decoded:0,over:0,matched:0}]));
const sources=Object.fromEntries(Object.keys(grades.sources).map(k=>[k,fresh()]));
for(let rep=0;rep<64;rep++){
  const total=fresh();
  for(const [i,c] of cases.entries()){
    const {coins,draws}=drawsFor(rep,i);
    const rows=Object.fromEntries(modes.map(k=>[k,simulate(i,k,coins,draws)]));
    const full=rows.full;
    for(const [k,t] of Object.entries(rows)){
      t.matched=Number(JSON.stringify(t.trace)===JSON.stringify(full.trace));
      if(k==='compact'&&!t.over){
        assert.ok(t.matched);assert.equal(t.writes+t.decoded,full.writes);
      }
      for(const row of [total[k],sources[paths[i].source][k]])for(const f of Object.keys(row))row[f]+=t[f];
    }
  }
  trials.push(total);
}
const summarize=xs=>({mean:xs.reduce((s,x)=>s+x,0)/xs.length,win:xs.filter(x=>x>0).length,
  tie:xs.filter(x=>x===0).length,loss:xs.filter(x=>x<0).length,min:Math.min(...xs),max:Math.max(...xs)});
const compare=key=>Object.fromEntries(modes.map(k=>[k,summarize(trials.map(t=>t[key].unpaid-t[k].unpaid))]));
const full=compare('full'),select=compare('select');
const memory=grades.memoryNative&&full.aware.mean>0;
const selection=grades.selectionNative&&['first','next','entropy','aware'].every(k=>select[k].mean>0);
const result={seed,trainingFixed:true,engine:'non-native',memory,selection,compression:grades.compression,
  promotion:false,full,select,trials,sources};
if(process.argv[2]==='--record')writeFileSync(new URL('./sensitivity.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./sensitivity.json')));
console.log({memory,selection,compression:result.compression,fullVsAware:full.aware,selectVsAware:select.aware});
