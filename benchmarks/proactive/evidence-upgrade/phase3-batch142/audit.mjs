import {planHorizon} from '../../../../src/runtime/file-paired-horizon.ts';
import {horizonCoefficients} from '../../../../src/runtime/file-paired-horizon-table.ts';
import { RetentionFilter } from '../../../../src/runtime/file-paired-retention.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const raw=readFileSync(new URL('../phase3-batch139/corpus.json',import.meta.url));
const corpusHash=createHash('sha256').update(raw).digest('hex');
assert.equal(corpusHash,'5f7b6190f470abf5a027d1e6ced7db557a9ff9f8e7f7c2b502405a45aa7ac398');
const data=JSON.parse(raw);
const grid=2**48,H=Math.floor(19*grid/20)/grid,L=Math.floor(grid/20)/grid;
const worlds=[];
for(const x of [.1,.3,.5,.7,.9])for(const y of [.1,.3,.5,.7,.9])for(const r of [-.75,0,.75]){
  const xy=x*y+Math.abs(r)*((r<0?Math.max(0,x+y-1):Math.min(x,y))-x*y);
  worlds.push([1-x-y+xy,y-xy,x-xy,xy]);
}
function act(y,k,paid,u){
  const chosen=u<(paid&&!y[k]?L:H)*grid?k:k^1;
  const labels=[null,null];
  labels[chosen]=y[chosen];
  if(paid)labels[k]=y[k];
  return {labels,chosen};
}
function tape(d,r){
  const bytes=createHash('shake256',{outputLength:32*6}).update(JSON.stringify(['b142-fit',d.batch,d.index,r])).digest();
  return Array.from({length:32},(_,i)=>bytes.readUIntBE(i*6,6));
}
const events=[];
for(const [i,d] of data.entries()){
  const bits=d.archive.slice(8).map(r=>[1,2].map(j=>{
    const x=d.archive.slice(0,8).map(day=>day[j]).sort((a,b)=>a-b);
    return Math.floor(2000*r[j]/(x[3]+x[4]))<=1000;
  }));
  for(let rep=0;rep<4;rep++)for(let order=0;order<2;order++){
    const draws=tape(d,rep);
    const y=order?bits.map(([a,b])=>[b,a]):bits;
    const base=new RetentionFilter('track',worlds,Array(75).fill(1/75));
    for(let j=0;j<12;j++){
      const k=base.plan(0,null).preferred;
      base.observe(act(y[j],k,j%4===0,draws[j]).labels);
    }
    const w=base.weights(),ref=base.plan(0,null).preferred,Y=y.slice(12);
    const cfg={rule:'paired-horizon.v1',mode:'horizon',coins:draws.slice(28)};
    const filter=new RetentionFilter('adapt',worlds,w);
    const x=planHorizon(cfg,32,filter,filter.plan(ref,null)).contrast.features;
    function branch(first){
      const policy=new RetentionFilter('adapt',worlds,w),score=[0,0];
      for(let j=0;j<16;j++){
        const p=policy.plan(ref,null);
        let k=p.preferred,read=false;
        if(!j){k=first;read=true;}
        else if(j%4===0){
          const decision=planHorizon(cfg,j+32,policy,p);
          assert.equal(decision.contrast,undefined);
          k=decision.first;read=decision.read;
        }else{
          score[Number(j>=4)]+=H*Y[j][k]+(1-H)*Y[j][k^1];
        }
        policy.observe(act(Y[j],k,read,draws[12+j]).labels);
      }
      return score;
    }
    const left=branch(0),right=branch(1);
    events.push([i,rep,order,x,left.map((v,j)=>v-right[j])]);
  }
}
const fitted=JSON.parse(readFileSync(new URL('./fit.json',import.meta.url)));
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,JSON.stringify({x,y}));
assert.equal(events.length,408);
assert.equal(fitted.events.length,events.length);
for(const [j,row] of events.entries()){
  const expected=fitted.events[j];
  assert.deepEqual(row.slice(0,3),expected.slice(0,3));
  for(const k of [3,4])row[k].forEach((v,t)=>close(v,expected[k][t]));
}
// Verify the first-order conditions in original units. Positive diagonal
// penalty makes the stationary point unique, without replicating the solver.
const mean=xs=>xs.reduce((x,y)=>x+y,0)/xs.length;
assert.deepEqual(horizonCoefficients,fitted.coef);
for(const [j,w] of horizonCoefficients.entries()){
  for(let k=0;k<7;k++){
    const penalty=Math.max(1e-8,mean(events.map(e=>e[3][k]**2)));
    const moment=mean(events.map(([,,,x,y])=>x[k]*(y[j]-x.reduce((s,v,t)=>s+v*w[t],0))));
    close(moment,penalty*w[k]);
  }
}
console.log('Verified paired rollout targets and ridge stationarity on',events.length,'training rows.');
