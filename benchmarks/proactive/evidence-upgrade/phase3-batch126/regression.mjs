import assert from 'node:assert/strict';
import {sample} from '../phase3-batch125/counter.mjs';
import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {PairedStreamJournal} from '../../../../src/runtime/file-paired-journal.ts';

const cfg={tenantId:'a',series:'trial',scopes:['s0','s1'],mode:'blend',firstAt:10000,rule:'paired-switch.v1'};
const legacy=new PairedFileStream({...cfg,mode:'paced',rule:undefined});
const instances=new Map();
let saved;
const persist=x=>{saved=x};
const reload=()=>new PairedStreamJournal(cfg,persist,saved,id=>instances.get(id));
const train=[];
for(let i=0;i<32;i++){
  const a=legacy.plan(10000+3000*i);
  const d=await sample(i,[500,1500],a.ordered,a.enable);
  instances.set(a.id,d);
  legacy.settle(a,d);
  train.push([a,d]);
}
// A policy that forgets a strong learned preference on a single contrary
// window can be wrong. Never adapting also misses a persistent reversal.
const journal=reload();
const masked=new PairedFileStream({...cfg,mode:'blind'});
for(const [a,d] of train){
  for(const m of [journal,masked]){
    const p=m.plan(a.at);
    assert.deepEqual(p.ordered,a.ordered);
    assert.equal(p.enable,a.enable);
    m.settle(p,d);
  }
}
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-10);
let odds=1,switched=0,declined=0;
for(let i=32;i<80;i++){
  const a=journal.plan(10000+3000*i);
  const r=a.comparison;
  assert.equal(r.reference,0);
  assert.equal(a.enable,i%4===0);
  close(r.weight,odds/(1+odds));
  for(let k=0;k<4;k++)close(a.joint[k],(r.anchor[k]+odds*r.shadow[k])/(1+odds));
  assert.equal(a.ordered[0],a.enable?'s0':a.joint[1]>a.joint[2]+1e-12?'s1':'s0');
  const d=await sample(i,[1500,500],a.ordered,a.enable);
  instances.set(a.id,d);
  const y=journal.settle(a,d);
  const likelihood=p=>a.enable?p[1]:a.ordered[0]==='s0'?p[0]+p[1]:p[1]+p[3];
  odds*=likelihood(r.shadow)/likelihood(r.anchor);
  if(i===32){
    assert.deepEqual(y.labels,[false,true]);
    const z=masked.settle(masked.plan(a.at),d);
    assert.deepEqual(z.labels,[null,true]);
    assert.notDeepEqual(masked.plan(a.at+3000).joint,journal.plan(a.at+3000).joint);
  }
  if(!a.enable&&r.proposal===1){
    if(a.ordered[0]==='s1')switched++;
    else declined++;
  }
}
assert.ok(switched>0);
const last=journal.plan(250000);
assert.deepEqual(reload().plan(250000),last);
const clean=structuredClone(saved);
for(const mutate of [x=>x.model.anchor.reverse(),x=>x.model.logOdds=-123,x=>x.rows[33].admission.comparison.weight=.8,
  x=>x.rows[40].admission.comparison.shadow.fill(.25),x=>x.pending.comparison.reference=1]){
  saved=structuredClone(clean);
  mutate(saved);
  assert.throws(reload);
}
assert.throws(()=>new PairedFileStream({...cfg,mode:'shuffle',swaps:[0]}));
assert.throws(()=>new PairedFileStream({...cfg,rule:undefined}));
assert.throws(()=>new PairedFileStream({...cfg,rule:'unknown'}));
console.log({switched,declined,weight:last.comparison.weight});
