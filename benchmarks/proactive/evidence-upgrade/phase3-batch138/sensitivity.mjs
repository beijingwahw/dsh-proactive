import {seed,simulate,cases,paths,read,drawsFor} from './replay.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const grades=JSON.parse(read('./scores.json'));
const modes=JSON.parse(read('./inputs.json')).arms;
for(const [i,c] of cases.entries())for(const m of modes)simulate(i,m,c.coins,c.draws.slice(32).map(x=>x[1]),true);
const trials=[];
const fresh=()=>Object.fromEntries(modes.map(k=>[k,{hits:0,unpaid:0,conditional:0,peak:0,losses:0,charges:0,over:0}]));
const sources=Object.fromEntries(Object.keys(grades.sources).map(k=>[k,fresh()]));
const phases=[fresh(),fresh(),fresh(),fresh()];
for(let rep=0;rep<64;rep++){
  const total=fresh();
  for(const [i,c] of cases.entries()){
    const {coins,draws}=drawsFor(rep,i);
    for(const k of modes){
      const t=simulate(i,k,coins,draws);
      for(const row of [total[k],sources[paths[i].source][k],phases[c.phase][k]]){
        for(const field of ['hits','unpaid','conditional','charges'])row[field]+=t[field];
        for(const field of ['peak','losses'])row[field]=Math.max(row[field],t[field]);
        row.over+=Number(t.peak>4);
      }
    }
  }
  trials.push(total);
}
const summarize=xs=>({mean:xs.reduce((s,x)=>s+x,0)/xs.length,win:xs.filter(x=>x>0).length,
  tie:xs.filter(x=>x===0).length,loss:xs.filter(x=>x<0).length,min:Math.min(...xs),max:Math.max(...xs)});
const transfer=Object.fromEntries(modes.map(k=>[k,summarize(trials.map(t=>t.transfer.unpaid-t[k].unpaid))]));
const fit=JSON.parse(read('./fit.json')).winners;
if(fit.pooled.every((v,i)=>v===fit.transfer[i]))for(const t of trials)assert.deepEqual(t.transfer,t.pooled);
const gains=Object.values(sources).map(row=>row.transfer.unpaid-row.frozen.unpaid);
const majority=gains.filter(x=>x>0).length*2>gains.length;
const leaveOneOut=gains.every(x=>gains.reduce((s,v)=>s+v,0)>x);
const robust=majority&&leaveOneOut&&['frozen','adapt','reserve','fixed'].every(k=>transfer[k].mean>0)&&phases.every(p=>p.transfer.unpaid>p.frozen.unpaid);
const result={seed,trainingFixed:true,engine:'conditional simulation',robust,majority,leaveOneOut,primary:grades.primary,
  passes:grades.primary&&robust,promotion:false,transfer,trials,sources,phases};
if(process.argv[2]==='--record')writeFileSync(new URL('./sensitivity.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./sensitivity.json')));
console.log({robust,primary:grades.primary,transfer,phaseEffects:phases.map(t=>(t.transfer.unpaid-t.frozen.unpaid)/64)});
