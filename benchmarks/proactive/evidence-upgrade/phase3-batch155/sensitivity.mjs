// Diagnostic reruns only. Refit every state and reallocate on the smaller set.
import {InspectionTrial} from '../../../../src/runtime/file-inspection-trial.ts';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=k=>JSON.parse(readFileSync(new URL(k+'.json',import.meta.url)));
const prior=read('prior'),cfg=read('protocol'),inputs=read('inputs'),scores=read('scores');
const {eligible}=inputs;
const clean=eligible.filter(k=>{const s=scores.overlap[k];return !(s.peers.length||s.unknown||s.previous||s.training);});
const panels=Array.from({length:4},(_,p)=>inputs.cases.filter((_,i)=>i%4===p));
const H=Math.floor(2**48*19/20),L=Math.floor(2**48/20);
function run(ids,p,rep){
  const cases=panels[p].filter((c,j)=>ids.includes(eligible[j]));
  const seed=ids.map(id=>createHash('shake256',{outputLength:608}).update(JSON.stringify(['inspection-trial.v1',id,Math.floor(p/2),rep])).digest());
  const trial=new InspectionTrial(prior,'randomized',cases.length);
  let total=0,late=0,changed=0,wr=0,wm=0;
  const byStream=ids.map(()=>0);
  for(let i=0;i<96;i++){
    const orders=cases.map((c,j)=>i<32?(rep<0?c.swaps[i]:seed[j][i]%2):0);
    const a=trial.plan(orders,cfg.tapes[p][i]);
    const facts=cases.map((c,j)=>{
      const draw=rep<0?c.draws[i][1]:seed[j].readUIntBE(32+i*6,6);
      const first=a.quotes[j].first,labels=c.values[i].map(v=>v<=1000);
      const inspected=a.selected===j?labels[first]:null;
      const chosen=first^Number(draw>=(inspected===false?L:H));
      return {chosen,draw,hit:labels[chosen],inspected};
    });
    trial.settle(facts);
    if(i<48)continue;
    if(a.retain!==a.mask)changed++;
    const credit=(j,sign)=>{
      if(j===null)return 0;
      const d=facts[j].draw,u=a.quotes[j].first;
      const v=105*Number(d>=L&&d<H&&cases[j].values[i][u]>1000&&cases[j].values[i][1-u]<=1000)-4;
      byStream[j]+=sign*v;
      return v;
    };
    const r=credit(a.retain,1),m=credit(a.mask,-1);
    wr+=r;wm+=m;total+=r-m;
    if(i>=72)late+=r-m;
  }
  if(rep<0&&ids.length===eligible.length){
    const s=scores.panels[p];
    for(const [arm,v] of [['retain',wr],['mask',wm]])assert.equal(105*s[arm].rescues-4*s[arm].testReads,v);
    assert.equal(Math.round((s.retain.late-s.mask.late)*10),late);
  }
  return {total,late,changed,byStream};
}
function study(ids,rep){
  const rows=panels.map((_,p)=>run(ids,p,rep));
  const add=f=>rows.reduce((n,x)=>n+f(x),0);
  return {rep,ids,total:add(x=>x.total)/10,late:add(x=>x.late)/10,changed:add(x=>x.changed),
    byStream:ids.map((_,j)=>add(x=>x.byStream[j])/10)};
}
const groups={original:eligible,clean,...Object.fromEntries(eligible.map(k=>['omit-'+k,eligible.filter(i=>i!==k)]))};
const output={postHoc:true,fixed:{},draws:{}};
for(const [name,ids] of Object.entries(groups)){
  if(!ids.length)continue;
  const a=output.fixed[name]=study(ids,-1);
  console.log(name,a.total,a.late,a.changed,a.byStream);
  if(['original','clean'].includes(name)){
    const runs=output.draws[name]=Array.from({length:32},(_,i)=>study(ids,i));
    console.log(name,'redraw average',runs.reduce((s,x)=>s+x.total,0)/32,'wins',runs.filter(x=>x.total>0).length,'losses',runs.filter(x=>x.total<0).length);
  }
}
if(process.argv[2]==='--record')writeFileSync(new URL('sensitivity.json',import.meta.url),JSON.stringify(output),{flag:'wx'});
else assert.deepEqual(read('sensitivity'),output);
