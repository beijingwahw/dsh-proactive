// B143 risk gate with a fixed 0.5 net-value margin chosen before evaluation.
import {simulate,cases,drawsFor} from './replay.mjs';
const rows=[];
for(let rep=0;rep<16;rep++){
 const all=Object.fromEntries(['risk','impact','noRead'].map(k=>[k,{unpaid:0,hits:0,reads:0}]));
 for(const [i,c] of cases.entries()){const d=drawsFor(rep,i);for(const k of Object.keys(all)){
  const s=simulate(i,k,d.coins,d.draws);all[k].unpaid+=s.unpaid;all[k].hits+=s.hits;all[k].reads+=s.reads;
 }}
 for(const k of Object.keys(all))all[k].net=10.5*all[k].hits-2.2*64*cases.length-.4*all[k].reads;
 rows.push(all);
}
const paired={};
for(const k of ['impact','noRead']){
 const d=rows.map(r=>r.risk.unpaid-r[k].unpaid),n=rows.map(r=>r.risk.net-r[k].net);
 paired[k]={unpaid:{mean:d.reduce((a,b)=>a+b,0)/d.length,win:d.filter(x=>x>0).length,tie:d.filter(x=>x===0).length,loss:d.filter(x=>x<0).length},
  net:{mean:n.reduce((a,b)=>a+b,0)/n.length,win:n.filter(x=>x>0).length,tie:n.filter(x=>x===0).length,loss:n.filter(x=>x<0).length}};
}
const result={trainingFixed:true,margin:.5,redraws:16,paired};
console.log(JSON.stringify(result,null,2));
