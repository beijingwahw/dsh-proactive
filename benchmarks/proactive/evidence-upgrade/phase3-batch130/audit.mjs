import assert from 'node:assert/strict';
import {PairedStreamJournal} from '../../../../src/runtime/file-paired-journal.ts';
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,resolve,join} from 'node:path';
import {gunzipSync} from 'node:zlib';

const inputs=JSON.parse(readFileSync(new URL('./inputs.json',import.meta.url)));
const rows=[];
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,[a,b].join(' / '));
const read=name=>JSON.parse(readFileSync(new URL('./'+name+'.json',import.meta.url)));
const {paths}=read('scores');
const offers=new Map(read('increments').events.map(x=>[x.decision,x]));
const evidence=read('support');
const verified=Object.fromEntries(['training','standard'].map(k=>[k,new Map(evidence[k].events.map(x=>[x.decision,x]))]));
for(const {key} of inputs.cases){
  const t=JSON.parse(gunzipSync(readFileSync(new URL('./traces/'+key+'-adapt.json.gz',import.meta.url))));
  const domains=new Map();
  let state;
  const write=x=>{state=x};
  const journal=new PairedStreamJournal(t.cfg,write);
  assert.throws(()=>journal.auditRetention(),/incomplete/);
  for(const w of t.windows){
    const a=JSON.parse(w.receipt);
    assert.deepEqual(journal.plan(a.at),a);
    const root=mkdtempSync(join(tmpdir(),'b130-overlap-'));
    try{
      const {saved,artifacts}=w;
      mkdirSync(join(root,'input'));mkdirSync(join(root,'artifacts'));
      for(const s of ['s0','s1']){
        writeFileSync(join(root,'input',s+'.txt'), Buffer.from(saved.records[0].observation.files[s],'base64'));
      }
      for(const [id,bytes] of Object.entries(artifacts)){
        assert.match(id,/^op1\.[0-9a-f]{64}\.json$/);
        writeFileSync(join(root,'artifacts',id),bytes);
      }
      writeFileSync(join(root,'state.json'),JSON.stringify(saved));
      const d=new FileChangeDomain({...saved.config,root,now:()=>a.deadlineAt,
        actionEntropy:{...saved.config.actionEntropy,draw:()=>{throw Error('redraw')}}});
      domains.set(a.id,d);
      assert.deepEqual(journal.settle(a,d),w.result);
    }finally{
      assert.equal(dirname(resolve(root)),resolve(tmpdir()));
      rmSync(root,{recursive:true,force:true});
    }
  }
  const report=journal.auditRetention();
  const open=x=>new PairedStreamJournal(t.cfg,write,x,id=>domains.get(id));
  assert.deepEqual(open(state).auditRetention(),report);
  const index=rows.length;
  assert.equal(paths[index].key,key);
  const path=paths[index].scores.adapt;
  near(report.mixtureLoss,path.mixtureLoss);
  assert.equal(report.losses.length,path.componentLoss.length);
  report.losses.forEach((x,k)=>near(x,path.componentLoss[k]));
  assert.equal(report.policyReturnIdentifiable,false);
  assert.equal(report.skipped,0);
  assert.equal(report.readings.length,16);
  for(const q of report.readings){
    const v=offers.get(q.action);
    assert.equal(q.task,v.task);
    near(q.predictedIncrement,v.expectedPrediction);
    near(q.predictedNet,v.hostForecastLogical);
    offers.delete(q.action);
  }
  for(const k of ['training','standard']){
    const set=verified[k],list=report[k];
    let l=0,h=0,mass=0,squares=0;
    for(const ev of list.events){
      const v=set.get(ev.decision);
      assert.equal(ev.task,v.task);
      assert.equal(ev.selected,'s'+v.observed);
      near(ev.weight,v.weight);
      near(ev.lower,v.low);near(ev.upper,v.high);
      l+=v.low;h+=v.high;mass+=v.weight;squares+=v.weight**2;
      set.delete(ev.decision);
    }
    near(list.hitBounds[0],l);near(list.hitBounds[1],h);
    near(list.netBounds[0],10.5*l);near(list.netBounds[1],10.5*h);
    near(list.weightSum,mass);near(list.weightSquares,squares);
    near(list.ess,squares?mass*mass/squares:0);
    assert.equal(list.missing,0);
  }
  rows.push(key);
}
assert.equal(offers.size,0);
assert.equal(verified.training.size+verified.standard.size,0);
assert.equal(rows.length,paths.length);
console.log(rows.length,'verified recovered journal audits');
