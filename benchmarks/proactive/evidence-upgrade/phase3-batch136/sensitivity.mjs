import {seed,simulate,cases,paths,read,drawsFor} from './replay.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const grades=JSON.parse(read('./scores.json'));
const modes=JSON.parse(read('./inputs.json')).arms;
for(const [i,c] of cases.entries())for(const m of modes)simulate(i,m,c.coins,c.draws.slice(32).map(x=>x[1]),true);
const trials=[];
const fresh=()=>Object.fromEntries(modes.map(k=>[k,{hits:0,unpaid:0,conditional:0}]));
const sources=Object.fromEntries(Object.keys(grades.sources).map(k=>[k,fresh()]));
for(let rep=0;rep<64;rep++){
  const total=fresh();
  for(const [i,c] of cases.entries()){
    const {coins,draws}=drawsFor(rep,i);
    const rows=Object.fromEntries(modes.map(k=>[k,simulate(i,k,coins,draws)]));

    for(const [k,t] of Object.entries(rows)){
      for(const row of [total[k],sources[paths[i].source][k]])for(const f of Object.keys(row))row[f]+=t[f];
    }
  }
  trials.push(total);
}
const summarize=xs=>({mean:xs.reduce((s,x)=>s+x,0)/xs.length,win:xs.filter(x=>x>0).length,
  tie:xs.filter(x=>x===0).length,loss:xs.filter(x=>x<0).length,min:Math.min(...xs),max:Math.max(...xs)});
const compare=key=>Object.fromEntries(modes.map(k=>[k,summarize(trials.map(t=>t[key].unpaid-t[k].unpaid))]));
const tree=compare('tree');
const robust=['fair','weak','strong','one','open'].every(k=>tree[k].mean>0);
const result={seed,trainingFixed:true,engine:'conditional simulation',robust,primary:grades.primary,
  passes:grades.primary&&robust,promotion:false,tree,trials,sources};
if(process.argv[2]==='--record')writeFileSync(new URL('./sensitivity.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./sensitivity.json')));
console.log({robust,primary:grades.primary,tree});
