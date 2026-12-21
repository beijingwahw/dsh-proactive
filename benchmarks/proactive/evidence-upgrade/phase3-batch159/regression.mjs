import {inspectionSample,designInspection,collectInspection} from '../../../../src/runtime/file-inspection-design.ts';
import {InspectionTrial} from '../../../../src/runtime/file-inspection-design-trial.ts';
import {InspectionExperiment} from './experiment.ts';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const prior=JSON.parse(readFileSync(new URL('./prior.json',import.meta.url)));
const G=2**48,L=Math.floor(G/20),H=Math.floor(19*G/20);
let bins=0;
for(let n=1;n<=64;n++)for(let k=0;k<n;k++){
  const scores=Array(n).fill(1);
  const x=Math.floor(k*G/4/n),y=Math.floor((k+1)*G/4/n);
  for(const c of [x,y-1,G/4,G-1]){
    const {greedy,selected,probabilities:p}=collectInspection(scores,n-1,c);
    assert.equal(greedy,n-1);
    assert.equal(selected,c>=G/4?n-1:k);
    assert.equal(p[k+1]*G,y-x+(k===n-1?3*G/4:0));
    assert.equal(p.reduce((a,b)=>a+b),1);
    assert.equal(p[0],0);
    bins++;
  }
}
assert.throws(()=>collectInspection([NaN],0,0));
assert.throws(()=>collectInspection([1],0,G));
for(const first of [0,1])for(const draw of [0,L-1,L,H-1,H,G-1])
for(const a of [true,false])for(const b of [true,false])for(const paid of [true,false]){
  const inspected=paid?a:null;
  const chosen=draw>=(paid&&!a?L:H)?1-first:first;
  const hit=chosen===first?a:b;
  const s=inspectionSample({chosen,hit,draw,inspected},first,paid);
  assert.deepEqual(s,{role:draw<H?first:1-first,hit:draw<H?a:b,
    disclosed:!paid||chosen===first?null:draw<H?b:a});
  assert.throws(()=>inspectionSample({chosen,hit:null,draw,inspected},first,paid));
  assert.throws(()=>inspectionSample({chosen,hit,draw,inspected:paid?null:a},first,paid));
}
const coins=Array(96).fill(L);
const cfg={tenantId:'replay',series:'counter',streams:['a','b'],mode:'design',firstAt:0,
  coinCommitment:createHash('sha256').update(JSON.stringify(coins)).digest('hex')};
const db=new DatabaseSync(':memory:');
const q=InspectionExperiment.create(db,cfg,prior,coins);
const reopen=()=>InspectionExperiment.open(db,cfg,prior,coins,()=>assert.fail('redraw'));
const stale=reopen();
const task=q.plan([0,1]);
assert.throws(()=>q.commit(task.key),/incomplete/);
assert.throws(()=>stale.plan([0,1]),/stale/);
assert.deepEqual(reopen().plan([0,1]),task);
const ev=JSON.parse(db.prepare('SELECT payload FROM trial_log').get().payload);
ev.batch.plan.design=[];
db.prepare('UPDATE trial_log SET payload=? WHERE seq=1').run(JSON.stringify(ev));
assert.throws(reopen,/changed trial event/);
db.close();
const samples=[];
for(const n of [1,2,3,5]){
  const states=Array.from({length:n},(_,j)=>{
    function law(k){
      const w=prior.cells.map((_,i)=>1+((i*37+j*11+3)**2+k*i)%47);
      const sum=w.reduce((a,b)=>a+b);
      return w.map(x=>x/sum);
    }
    return {direct:law(1),allocation:law(5)};
  });
  const first=states.map((_,i)=>i%2);
  const design=designInspection(prior.cells,states,first);
  samples.push({states,first,design});
}
const runs=[];
for(const mode of ['design','design-round','design-fixed','design-now','design-shuffle','design-random','design-mask','design-continuous']){
  const instance=new InspectionTrial(prior,mode,3);
  for(let i=0;i<96;i++){
    const coin=[0,L,G/4-1,G/4,H,G-1][i%6];
    const p=instance.plan([0,0,0],coin);
    const facts=p.reference.map(({first},j)=>{
      const draw=[0,L,H-1,H][(i+j)%4];
      const values=[(i+j)%5===0,(i+j)%3===1];
      const inspected=p.selected===j?values[first]:null;
      const chosen=first^Number(draw>=(inspected===false?L:H));
      return {draw,inspected,chosen,hit:values[chosen]};
    });
    assert.throws(()=>instance.plan([0,0,0],coin));
    assert.throws(()=>instance.settle([]));
    assert.throws(()=>instance.settle(facts.map(f=>({...f,hit:null}))));
    const plan=structuredClone(p);
    p.selected=4;
    if(p.design)p.design[0].moving=Infinity;
    const state=instance.settle(facts);
    assert.throws(()=>instance.settle(facts));
    runs.push({plan,facts,state});
  }
}
console.log(JSON.stringify({samples,runs,bins}));
