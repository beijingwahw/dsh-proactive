import assert from 'node:assert/strict';
import {sample} from './counter.mjs';
import {PairedStreamJournal} from '../../../../src/runtime/file-paired-journal.ts';

const cfg={tenantId:'a',series:'trial',scopes:['s0','s1'],mode:'active',firstAt:10000};
const instances=new Map();
const load=id=>{assert.ok(instances.has(id));return instances.get(id)};
let durable,fail,loop;
function persist(state){
  if(fail==='before')throw Error('injected before write');
  durable=structuredClone(state);
  if(fail==='after')throw Error('injected after write');
  if(fail==='recursive')loop.plan(13000);
}
const open=()=>new PairedStreamJournal(cfg,persist,durable,load);
loop=open();
fail='before';
assert.throws(()=>loop.plan(10000),/before write/);
assert.equal(durable,undefined);
assert.throws(()=>loop.plan(13000));
fail='after';
assert.throws(()=>loop.plan(10000),/after write/);
assert.ok(durable.pending);
fail=null;
loop=open();
const a=loop.plan(10000);
assert.deepEqual(a,durable.pending);
const domain=await sample(0,[1500,500]);
instances.set(a.id,domain);
const saved=domain.snapshot();
assert.throws(()=>loop.settle({...a,net:1234},domain));
fail='before';
assert.throws(()=>loop.settle(a,domain),/before write/);
assert.throws(()=>loop.plan(13000));
assert.equal(durable.rows.length,0);
assert.deepEqual(domain.snapshot(),saved);
fail=null;
loop=open();
const out=loop.settle(a,domain);
assert.deepEqual(out.labels,[false,true]);
assert.deepEqual(loop.settle(a,domain),out);
assert.equal(durable.rows.length,1);
assert.equal(durable.model.spent,1);
const b=loop.plan(13000);
assert.equal(b.enable,false);
const second=await sample(1,[500,1500],b.ordered,false);
instances.set(b.id,second);
fail='after';
assert.throws(()=>loop.settle(b,second),/after write/);
assert.equal(durable.rows.length,2);
assert.throws(()=>loop.plan(16000));
fail=null;
const retry=loop.settle(b,second);
assert.deepEqual(loop.settle(b,second),retry);
assert.equal(durable.rows.length,2);
loop=open();
assert.deepEqual(loop.settle(a,domain),out);
assert.deepEqual(loop.settle(b,second),retry);
assert.throws(()=>loop.settle(a,second));
assert.throws(()=>loop.settle(b,domain));
assert.throws(()=>loop.settle(a,{records:()=>domain.records()}));
const pristine=structuredClone(durable);
for(const alter of [
 s=>s.cfg.tenantId='other',s=>s.rows.reverse(),s=>s.rows.pop(),s=>s.model.weights[0]=.99,
 s=>s.model.previous='forged',s=>s.model.spent=0,s=>s.rows[0].result.sources=[],
 s=>s.rows[0].result.labels.reverse(),s=>s.rows[0].admission.joint[0]=.99,
 s=>s.rows[0].admission.previous='future',s=>s.rows[1].admission.wait=100,
 s=>s.rows[0].result.operationId='foreign',s=>s.rows[0].result.attempts=0,
 s=>s.rows[0].admission.probabilities=null
]){
  durable=structuredClone(pristine);alter(durable);
  assert.throws(open);
}
durable=pristine;
loop=open();
fail='recursive';
assert.throws(()=>loop.plan(16000),/busy/);
fail=null;
loop=open();
const c=loop.plan(16000);
assert.equal(c.budget.remaining,0);
assert.deepEqual(loop.plan(16000),c);
const invalid=structuredClone(durable);invalid.pending.price=0;
assert.throws(()=>new PairedStreamJournal(cfg,persist,invalid,load));
assert.throws(()=>new PairedStreamJournal({...cfg,mode:'static'},persist,durable,load));
const foreign=await sample(0,[1500,500],cfg.scopes,true,2**47,'b');
assert.throws(()=>new PairedStreamJournal(cfg,persist,durable,()=>foreign));
assert.deepEqual(domain.snapshot(),saved);
console.log(JSON.stringify({committed:durable.rows.length,charged:durable.model.spent,
  knownAction:saved.operations.records.at(-1).state,duplicateLearned:false,pending:c.id,corruptions:14}));
