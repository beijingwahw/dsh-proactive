// Train an outer decision rule on archived, exogenous training pairs only.
// Each candidate runs on its own observable history. Ground truth goes to
// the environment and objective, never to the proposal or price function.
import { RetentionFilter } from '../../../../src/runtime/file-paired-retention.ts';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const raw=readFileSync(new URL('./corpus.json',import.meta.url));
const corpusHash=createHash('sha256').update(raw).digest('hex');
assert.equal(corpusHash,'317d814b02fe819c8d8cb9dbb2c88fb06edb57102979a47e731f588dc8faabfa');
const data=JSON.parse(raw);
const grid=2**48,H=Math.floor(19*grid/20)/grid,L=Math.floor(grid/20)/grid;
const worlds=[];
for(const x of [.1,.3,.5,.7,.9])for(const y of [.1,.3,.5,.7,.9])for(const r of [-.75,0,.75]){
  const xy=x*y+Math.abs(r)*((r<0?Math.max(0,x+y-1):Math.min(x,y))-x*y);
  worlds.push([1-x-y+xy,y-xy,x-xy,xy]);
}
const choices=[0,5,10,20,40,100];
const policies=choices.flatMap(a=>choices.map(b=>[a,b]));
const rows=policies.map(cents=>({cents,gains:[],support:[0,0],takes:[0,0]}));
function act(y,k,paid,u){
  const chosen=u<(paid&&!y[k]?L:H)*grid?k:k^1;
  const labels=[null,null];
  labels[chosen]=y[chosen];
  if(paid)labels[k]=y[k];
  return {labels,chosen};
}
function tape(d,r){
  const bytes=createHash('shake256',{outputLength:23*6}).update(JSON.stringify(['b138-outer-v1',d.batch,d.index,r])).digest();
  return Array.from({length:23},(_,i)=>bytes.readUIntBE(i*6,6));
}
for(const d of data){
  assert.ok(d.archive.length===28&&d.archive.every(row=>row[0]<='2026-09-30'));
  const y=d.archive.slice(8).map(row=>[1,2].map(j=>{
    const x=d.archive.slice(0,8).map(r=>r[j]).sort((a,b)=>a-b);
    return Math.floor(2000*row[j]/(x[3]+x[4]))<=1000;
  }));
  const totals=rows.map(()=>0);
  for(let rep=0;rep<4;rep++)for(const reverse of [false,true]){
    const draws=tape(d,rep);
    const truth=reverse?y.map(b=>[b[1],b[0]]):y;
    const original=new RetentionFilter('track',worlds,Array(75).fill(1/75));
    for(let t=0;t<8;t++){
      const k=original.plan(0,null).preferred;
      original.observe(act(truth[t],k,t%4===0,draws[t]).labels);
    }
    const reference=original.plan(0,null).preferred;
    for(let phase=0;phase<4;phase++){
      for(const [idx,row] of rows.entries()){
        let remaining=4;
        const filter=new RetentionFilter('adapt',worlds,original.weights());
        for(let t=0;t<12;t++){
          const paid=t%4===phase,coin=paid?draws[20+(t>>2)]:null;
          const plan=filter.plan(reference,coin);
          const j=plan.preferred;
          let k=paid?plan.first:reference;
          if(!paid&&j!==reference&&remaining){
            const support=plan.forecasts.reduce((s,p,i)=>s+(p[1+reference]>p[2-reference]+1e-12?plan.probabilities[i]:0),0);
            const branch=Number(support>=2/3-1e-12);
            row.support[branch]++;
            const q=plan.joint;
            const success=a=>q[3]+H*q[2-a]+(1-H)*q[1+a];
            if(success(j)-success(reference)>row.cents[branch]/100*(1-success(j))+1e-12){
              k=j;row.takes[branch]++;
            }
          }
          const bits=truth[t+8];
          const {labels,chosen}=act(bits,k,paid,draws[t+8]);
          if(!paid&&k!==reference){
            totals[idx]+=(Number(bits[k])-Number(bits[reference]));
            if(!bits[chosen])remaining--;
          }
          filter.observe(labels);
        }
      }
    }
  }
  rows.forEach((row,i)=>row.gains.push(totals[i]));
}
const clip=x=>Math.max(-1,Math.min(1,x));
for(const r of rows){
  const scaled=r.gains.map(x=>x*(2*H-1)/32);
  r.clipped=scaled.reduce((s,x)=>s+clip(x),0)/data.length;
  r.pooled=scaled.reduce((s,x)=>s+x,0)/data.length;
}
const distance=r=>r.cents.reduce((s,x)=>s+Math.abs(10-x),0);
function winner(key,constant=false){
  return rows.filter(r=>!constant||r.cents[0]===r.cents[1]).sort((a,b)=>
    Math.round(b[key]*1e10)-Math.round(a[key]*1e10)||distance(a)-distance(b)||
    a.cents[0]-b.cents[0]||a.cents[1]-b.cents[1])[0].cents;
}
const winners={transfer:winner('clipped'),pooled:winner('pooled'),global:winner('clipped',true)};
const result={corpusHash,winners,rows};
const url=new URL('./fit.json',import.meta.url);
if(process.argv[2]==='--record')writeFileSync(url,JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(readFileSync(url)));
console.log(winners);
