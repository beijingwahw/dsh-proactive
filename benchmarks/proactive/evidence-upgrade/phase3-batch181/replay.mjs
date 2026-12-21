import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {InspectionReserve} from '../../../../src/runtime/file-inspection-reserve.ts';
import {inspectionSample} from '../../../../src/runtime/file-inspection-design.ts';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const read=name=>readFileSync(new URL(name,import.meta.url));
const trace=name=>JSON.parse(gunzipSync(read(name+'.json.gz')));
const protocol=JSON.parse(read('protocol.json'));
const inputs=JSON.parse(read('inputs.json'));
const prior=JSON.parse(read('../phase3-batch172/prior.json'));
let planCount=0,restored=0,checks=0;
const design=JSON.parse(read('design.json'));
for(const [i,source] of inputs.eligible.entries())for(let k=0;k<4;k++){
  const prefix=trace('traces/'+i+'-'+k+'-random');
  const c=inputs.cases[4*i+k];
  let history=prefix.days.map(d=>{
    const plan=JSON.parse(d.admission).plan;
    return inspectionSample(d.windows[0].fact,plan.quotes[0].first,plan.selected===0);
  });
  let anchor=prefix.days.at(-1).status.head;
  for(const mode of protocol.modes){
    const t=trace('native/'+i+'-'+k+'-'+mode);
    const scope=hash([inputs.protocol,i,k,t.series,c.key,anchor]);
    const config={scope,mode,flips:c.flips};
    const fresh=()=>new InspectionReserve(prior,history,config);
    const restart=s=>InspectionReserve.reopen(prior,history,config,s);
    let model=fresh();
    let first;
    for(const [j,row] of t.days.entries()){
      const p=JSON.parse(row.admission);
      assert.deepEqual(model.plan(),p);
      if(row.pending){
        assert.deepEqual(model.snapshot(),row.pending);
        model=restart(row.pending);
        restored++;
        assert.deepEqual(model.plan(),p);
      }
      const event={key:p.key,binding:row.w.binding,fact:row.w.fact};
      if(!j)first=event;
      assert.deepEqual(model.settle(event),row.status);
      if(row.checkpoint){
        assert.deepEqual(model.snapshot(),row.checkpoint);
        model=restart(row.checkpoint);
        restored++;
      }
      assert.deepEqual(model.settle(first),row.status);
      planCount++;
    }
    assert.deepEqual(model.snapshot(),t.saved);
    assert.throws(()=>model.plan());
    if(k===0&&mode==='reserve'){
      const tests=[
        s=>s.events[0].key='0'.repeat(64),
        s=>s.events[1].binding=s.events[0].binding,
        s=>s.events[3].fact.hit=!s.events[3].fact.hit,
        s=>s.events.splice(0,1),
        s=>s.head='1'.repeat(64),
        s=>s.ranking[0]+=.01,
        s=>s.masks[0]=99,
        s=>s.gainTenths++,
        s=>s.reads++,
        s=>s.balance++,
        s=>s.rescues++,
      ];
      for(const corrupt of tests){
        const bad=structuredClone(t.saved);
        corrupt(bad);
        assert.throws(()=>restart(bad));
        checks++;
      }
      const pending=structuredClone(t.days[15].pending);
      pending.pending.plan.quote.net+=.01;
      assert.throws(()=>restart(pending));
      const unbound=fresh();
      unbound.plan();
      const before=unbound.snapshot();
      assert.throws(()=>unbound.settle({...first,key:'a'.repeat(64)}));
      assert.throws(()=>unbound.settle({...first,fact:{...first.fact,inspected:true}}));
      assert.deepEqual(before,unbound.snapshot());
      unbound.settle(first);
      assert.throws(()=>unbound.settle({...first,fact:{...first.fact,hit:!first.fact.hit}}));
      checks+=4;
    }
  }
}
assert.equal(planCount,inputs.cases.length*(32*protocol.modes.length));
assert.equal(restored,inputs.cases.length*2*(protocol.modes.length));
console.log({planCount,restored,checks});
