import {seed,simulate,cases,paths,read,drawsFor} from './replay.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const modes=JSON.parse(read('./inputs.json')).arms;
for(const [i,c] of cases.entries())for(const m of modes)simulate(i,m,c.coins,c.draws.slice(32).map(x=>x[1]),c.when,true);
const trials=[];
const fresh=()=>Object.fromEntries(modes.map(k=>[k,{hits:0,unpaid:0,switches:0,laterChange:0}]));
function add(s,b){for(const k of Object.keys(b))s[k]+=b[k];}
const sources=Object.fromEntries([...new Set(paths.map(x=>x.source))].map(i=>[i,fresh()]));
for(let rep=0;rep<64;rep++){
  const total=fresh();
  for(const [i,c] of cases.entries()){
    const {coins,draws,when}=drawsFor(rep,i);
    for(const k of modes){
      const result=simulate(i,k,coins,draws,when);
      add(total[k],result);
      add(sources[paths[i].source][k],result);
    }
  }
  for(const k of modes)assert.equal(total[k].laterChange,total[k].unpaid-total.frozen.unpaid);
  trials.push(total);
}
const summarize=xs=>({mean:xs.reduce((s,x)=>s+x,0)/xs.length,win:xs.filter(x=>x>0).length,
  tie:xs.filter(x=>x===0).length,loss:xs.filter(x=>x<0).length,min:Math.min(...xs),max:Math.max(...xs)});
const versus=Object.fromEntries(modes.slice(1).map(k=>[k,Object.fromEntries(['hits','unpaid'].map(f=>
  [f,summarize(trials.map(t=>t.timed[f]-t[k][f]))]))]));
const result={postHoc:false,seed,trainingFixed:true,engine:'non-native',versus,sources,trials};
if(process.argv[2]==='--record')writeFileSync(new URL('./sensitivity.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./sensitivity.json')));
console.log(JSON.stringify(versus));
