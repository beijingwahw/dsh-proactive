import { RetentionFilter } from '../../../../src/runtime/file-paired-retention.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const raw=readFileSync(new URL('./corpus.json',import.meta.url));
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
  const bytes=createHash('shake256',{outputLength:32*6}).update(JSON.stringify(['b139-fit',d.batch,d.index,r])).digest();
  return Array.from({length:32},(_,i)=>bytes.readUIntBE(i*6,6));
}
// Rebuild the Python branches by running the native filter from the start
// of each episode. No copied posteriors or Python-generated decisions.
function play(w,reference,Y,tape,phase,stop,special,free){
  const filter=new RetentionFilter('adapt',worlds,w);
  let remaining=4,total=0;
  const offers=[];
  for(let t=0;t<stop;t++){
    const paid=t%4===phase;
    const plan=filter.plan(reference,paid?tape[28+(t>>2)]:null);
    assert.equal(plan.kernels[0],'stay');
    const rival=reference^1,stay=plan.forecasts[0];
    const rate=j=>plan.joint.reduce((s,p,i)=>s+p*(H*(j?i&1:i>>1)+(1-H)*(j?i>>1:i&1)),0);
    const gain=rate(rival)-rate(reference);
    let k=paid?plan.first:reference;
    const eligible=!paid&&remaining>0&&plan.preferred!==reference;
    if(eligible){
      const stable=stay[1+reference]>stay[2-reference]+1e-12;
      const bin=(stable?3:0)+(gain>=.15-1e-12?2:gain>=.05-1e-12?1:0);
      offers.push([t,bin]);
      if(gain-.1*(1-rate(rival))>1e-12)k=rival;
    }
    if(t===special?.t){
      assert.ok(eligible);
      k=special.k;
    }
    const {chosen,labels}=act(Y[t],k,paid,tape[12+t]);
    if(!paid&&k!==reference&&!Y[t][chosen]&&!(t===special?.t&&free))remaining--;
    if(!paid&&t>special?.t)total+=Number(Y[t][k])-Number(Y[t][reference]);
    filter.observe(labels);
  }
  return {offers,total,remaining};
}
const events=[];
for(const [i,d] of data.entries()){
  const bits=d.archive.slice(8).map(r=>[1,2].map(j=>{
    const x=d.archive.slice(0,8).map(day=>day[j]).sort((a,b)=>a-b);
    return Math.floor(2000*r[j]/(x[3]+x[4]))<=1000;
  }));
  for(let rep=0;rep<2;rep++)for(let order=0;order<2;order++){
    const draws=tape(d,rep);
    const y=order?bits.map(([a,b])=>[b,a]):bits;
    const base=new RetentionFilter('track',worlds,Array(75).fill(1/75));
    for(let j=0;j<12;j++){
      const k=base.plan(0,null).preferred;
      base.observe(act(y[j],k,j%4===0,draws[j]).labels);
    }
    const w=base.weights(),ref=base.plan(0,null).preferred,Y=y.slice(12);
    for(let h=0;h<4;h++){
      for(const [t,cell] of play(w,ref,Y,draws,h,13).offers){
        const branch=(k,free=false)=>play(w,ref,Y,draws,h,t+4,{t,k},free).total;
        const a=branch(ref),b=branch(1-ref,true),c=branch(1-ref);
        events.push([i,rep,order,h,t,cell,Number(Y[t][1-ref])-Number(Y[t][ref]),b-a,c-b]);
      }
    }
  }
}
const fitted=JSON.parse(readFileSync(new URL('./fit.json',import.meta.url)));
assert.deepEqual(events,fitted.events);
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
const check=(a,b)=>assert.ok(Math.abs(a-b)<1e-12);
for(const [i,r] of fitted.table.entries()){
  const found=events.filter(e=>e[5]===i);
  assert.equal(found.length,r.events);
  const groups=[...new Set(found.map(e=>e[0]))].map(j=>found.filter(e=>e[0]===j));
  assert.equal(groups.length,r.sources);
  const by=groups.map(rows=>[6,7,8].map(k=>mean(rows.map(e=>e[k]))*(2*H-1)));
  for(let j=0;j<3;j++)check(mean(by.map(x=>x[j])),r.mean[j]);
  for(const [j,k] of ['now','ignoreCost','calibrated'].entries()){
    const sums=by.map(row=>row.slice(0,j+1).reduce((s,x)=>s+x,0));
    const leaveOut=sums.map((_,idx)=>mean(sums.filter((_,n)=>n!==idx)));
    check(Math.min(...leaveOut),r[k]);
    if(j===2)check(mean(sums),r.pooled);
    assert.ok(r[k]<0&&r.pooled<0);
  }
}
console.log(events.length,'native branches agree; no positive bin');
