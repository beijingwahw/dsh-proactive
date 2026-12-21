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
    let common;
    for(const k of modes){
      const t=simulate(i,k,coins,draws);
      if(k==='calibrated')common=t.trace;
      if(['frozen','masked','shuffle','now','ignoreCost','pooled'].includes(k))assert.deepEqual(t.trace,common);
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
const calibrated=Object.fromEntries(modes.map(k=>[k,summarize(trials.map(t=>t.calibrated.unpaid-t[k].unpaid))]));
// The frozen table has no positive cells. Verify the implied path
// equality on every paired draw even for controls with different beliefs.
for(const row of trials){
  for(const mode of ['now','ignoreCost','pooled','frozen','masked','shuffle'])
    assert.deepEqual(row[mode],row.calibrated);
}
const gains=Object.values(sources).map(row=>row.calibrated.unpaid-row.frozen.unpaid);
const majority=gains.filter(x=>x>0).length*2>gains.length;
const leaveOneOut=gains.every(x=>gains.reduce((s,v)=>s+v,0)>x);
const robust=majority&&leaveOneOut&&modes.filter(k=>k!=='calibrated').every(k=>calibrated[k].mean>0)&&phases.every(p=>p.calibrated.unpaid>p.frozen.unpaid);
const result={seed,trainingFixed:true,engine:'conditional simulation',robust,majority,leaveOneOut,primary:grades.primary,
  passes:grades.primary&&robust,promotion:false,calibrated,trials,sources,phases};
if(process.argv[2]==='--record')writeFileSync(new URL('./sensitivity.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./sensitivity.json')));
console.log({robust,primary:grades.primary,calibrated,phaseEffects:phases.map(t=>(t.calibrated.unpaid-t.frozen.unpaid)/64)});
