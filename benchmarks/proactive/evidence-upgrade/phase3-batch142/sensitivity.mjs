// Conditional randomization check. Redraw only evaluation choices and actions.
import {simulate,cases,paths,seed,drawsFor,read} from './replay.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const arms=JSON.parse(read('./inputs.json')).arms;
const filename='./sensitivity.json';
const record=process.argv[2]==='--record';
assert.ok(process.argv.length===(record?3:2));
const tests=JSON.parse(read('./scores.json'));
const grade=JSON.parse(read('./contrast.json'));
for(const [i,c] of cases.entries())for(const k of arms){
  const s=simulate(i,k,c.coins,c.draws.slice(32).map(x=>x[1]),true);
  const r=paths[i].scores[k].eval;
  assert.equal(s.unpaid,r.unpaidGoals);
  assert.equal(s.hits,r.hits);
  assert.equal(s.reads,r.reads);
  assert.ok(Math.abs(s.conditional-r.conditional)<1e-9);
}
console.log('Native paths, component weights and all decisions reproduced');
const trials=[];
for(let rep=0;rep<16;rep++){
  const rows=Object.fromEntries(arms.map(k=>[k,{hits:0,unpaid:0,reads:0,net:0}]));
  for(let i=0;i<cases.length;i++){
    const {coins,draws}=drawsFor(rep,i);
    for(const k of arms){
      const s=simulate(i,k,coins,draws);
      const r=rows[k];
      r.hits+=s.hits;
      r.unpaid+=s.unpaid;
      r.reads+=s.reads;
      assert.ok(s.reads<=16);
    }
  }
  for(const r of Object.values(rows))r.net=10.5*r.hits-2.2*64*cases.length-.4*r.reads;
  trials.push(rows);
}
const paired={};
for(const k of arms.slice(1)){
  const row={};
  for(const key of ['unpaid','net']){
    const d=trials.map(t=>t.horizon[key]-t[k][key]);
    row[key]={mean:d.reduce((a,b)=>a+b,0)/d.length,win:d.filter(x=>x>0).length,
      tie:d.filter(x=>x===0).length,loss:d.filter(x=>x<0).length,min:Math.min(...d),max:Math.max(...d)};
  }
  paired[k]=row;
}
const robust=Object.values(paired).every(x=>x.unpaid.mean>0&&x.net.mean>0);
const result={seed,trainingFixed:true,paired,trials,robust,primary:tests.primary,forecast:grade.passes,
  passes:robust&&tests.primary&&grade.passes,promotion:false};
if(record)writeFileSync(new URL(filename,import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read(filename)));
console.log(JSON.stringify({robust,primary:tests.primary,forecast:grade.passes,passes:result.passes}));
