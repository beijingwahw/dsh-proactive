import {seed,simulate,cases,paths,read,drawsFor} from './replay.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const modes=JSON.parse(read('./inputs.json')).arms;
for(const [i,c] of cases.entries())for(const m of modes)simulate(i,m,c.coins,c.draws.slice(32).map(x=>x[1]),true);
function replay(slot){
const trials=[];
const fresh=()=>Object.fromEntries(modes.map(k=>[k,{hits:0,unpaid:0,switches:0,laterChange:0}]));
function add(s,b){for(const k of Object.keys(b))s[k]+=b[k];}
const sources=Object.fromEntries([...new Set(paths.map(x=>x.source))].map(i=>[i,fresh()]));
for(let rep=0;rep<64;rep++){
  const total=fresh();
  for(const [i,c] of cases.entries()){
    const {coins,draws}=drawsFor(rep,i);
    for(const k of modes){
      const result=simulate(i,k,coins,draws,false,slot);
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
  [f,summarize(trials.map(t=>t.minimax[f]-t[k][f]))]))]));
return {slot,versus,sources,trials};
}
const offsets=[0,1,2,3].map(replay);
const robust=offsets.every(o=>['frozen','adapt','guard','legacy'].every(k=>o.versus[k].unpaid.mean>0));
const primary=JSON.parse(read('./scores.json')).primary;
const result={postHoc:false,seed,trainingFixed:true,engine:'non-native',primary,robust,passes:primary&&robust,promotion:false,offsets};
if(process.argv[2]==='--record')writeFileSync(new URL('./sensitivity.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./sensitivity.json')));
console.log({primary,robust});for(const r of offsets)console.log(r.slot,r.versus.frozen.unpaid,r.versus.adapt.unpaid);
