import {strict as assert} from 'node:assert';
import {sample, oldCase} from './counter.mjs';
import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';

const cfg={tenantId:'a',series:'trial',scopes:['s0','s1'],firstAt:10000,mode:'active'};
assert.deepEqual(await oldCase(),{relation:'equal',closed:-2.2,paid:7.9});
const s=new PairedFileStream(cfg);
const a=s.plan(10000);
assert.ok(a.enable);
assert.ok(Math.abs(a.joint[3]-.25)<1e-12);
assert.ok(Math.abs(a.gross-2.3625)<1e-12);
assert.throws(()=>s.plan(13000));
const saved=s.snapshot();
const paid=await sample(0,[1500,500]);
const foreign=await sample(0,[1500,500],cfg.scopes,true,2**47,'other');
assert.throws(()=>s.settle(a,foreign));
const other=await sample(1,[1500,500]);
assert.throws(()=>s.settle(a,other));
assert.throws(()=>s.settle({...a,wait:999},paid));
assert.deepEqual(s.snapshot(),saved);
const out=s.settle(a,paid);
assert.deepEqual(out.labels,[false,true]);
assert.equal(out.sources.length,2);
assert.throws(()=>s.settle(a,paid));
const b=s.plan(13000);
assert.deepEqual(b.ordered,['s1','s0']);
assert.equal(b.enable,false);
assert.deepEqual(b.candidates,['none']);
assert.equal(b.budget.remaining,0);
const no=await sample(1,[1500,500],b.ordered,false);
assert.deepEqual(s.settle(b,no).labels,[null,true]);

// The unselected byte is not a learning label.
const xs=[];
for(const second of [500,1500]){
  const stream=new PairedFileStream(cfg);
  const r=stream.settle(stream.plan(10000),await sample(0,[500,second]));
  assert.deepEqual(r.labels,[true,null]);
  assert.equal(r.sources.length,1);
  const p=stream.plan(13000);
  // Observing one success weights a marginal grid with E[p^2]=.33.
  assert.ok(Math.abs(p.forecasts.s0-(.66*23/24+.5/24))<1e-12);
  assert.ok(Math.abs(p.forecasts.s1-.5)<1e-12);
  xs.push(p.joint);
}
assert.deepEqual(...xs);
const same=new PairedFileStream(cfg);
same.settle(same.plan(10000),await sample(0,[1500,1500]));
const p=same.plan(13000);
assert.ok(p.discordance>0&&p.discordance<.5);
assert.ok(p.net>0);
assert.equal(p.enable,false); // group budget is spent, not a permanent prohibition
const masked=new PairedFileStream({...cfg,mode:'masked'});
const feedback=masked.settle(masked.plan(10000),paid);
assert.deepEqual(feedback.labels,[null,true]);
assert.equal(feedback.sources.length,1);
assert.notDeepEqual(masked.plan(13000).joint,b.joint);
console.log('selection, hidden outcomes, posterior, receipt and budget passed');
