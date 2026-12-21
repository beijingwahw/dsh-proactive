// B143 safety-gated replay. No new data or policy fit.
import {simulate,cases,drawsFor} from './replay.mjs';
import assert from 'node:assert/strict';
const rows=[];
for(let rep=0;rep<16;rep++){
 const all=Object.fromEntries(['safe','impact','short'].map(k=>[k,{unpaid:0,hits:0,reads:0}]));
 for(const [i,c] of cases.entries()){const d=drawsFor(rep,i);for(const k of Object.keys(all)){
  const s=simulate(i,k,d.coins,d.draws);all[k].unpaid+=s.unpaid;all[k].hits+=s.hits;all[k].reads+=s.reads;
 }}
 for(const k of Object.keys(all))all[k].net=10.5*all[k].hits-2.2*64*cases.length-.4*all[k].reads;
 rows.push(all);
}
const paired={};
for(const k of ['impact','short']){
 const d=rows.map(r=>r.safe.unpaid-r[k].unpaid),n=rows.map(r=>r.safe.net-r[k].net);
 paired[k]={unpaid:{mean:d.reduce((a,b)=>a+b,0)/d.length,win:d.filter(x=>x>0).length,tie:d.filter(x=>x===0).length,loss:d.filter(x=>x<0).length},
  net:{mean:n.reduce((a,b)=>a+b,0)/n.length,win:n.filter(x=>x>0).length,tie:n.filter(x=>x===0).length,loss:n.filter(x=>x<0).length}};
}
const result={trainingFixed:true,redraws:16,paired,pass:paired.impact.unpaid.loss===0&&paired.impact.net.loss===0&&paired.impact.unpaid.mean===0&&paired.impact.net.mean===0};
console.log(JSON.stringify(result,null,2));assert.ok(result.pass);
