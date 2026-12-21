// Enumerate all outcomes on the common tail without sending any hidden labels.
import {GuardedInspection} from '../../../../src/runtime/file-inspection-guard.ts';
import {InspectionStopping} from '../../../../src/runtime/file-inspection-stopping.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url)));
const joint=read('cases').joint;
const prefix=read('../phase3-batch156/threshold')[1].trace.transcript.slice(0,10).map(s=>s.next);
const truth=new Map(read('../phase3-batch156/query').input.direct.map(x=>[x.operation,x.qualifies]));
const inv=read('../phase3-batch156/inventory');
for(const [op,x] of Object.entries(inv.entries)){
  const doc=read('../phase3-batch156/archive/'+op);
  const ms=Number(/^responseTime: (\d+)\s*$/m.exec(doc.raw)[1]);
  truth.set(op,Math.floor(2000*ms/x.normalizer)<=1000);
}
const known=new Map(joint.direct.map(x=>[x.revision,x]));
const vars=new Map();
for(const x of joint.available)if(!known.has(x.revision)&&!vars.has(x.revision))vars.set(x.revision,x);
for(const x of prefix){
  assert.ok(vars.delete(x.revision));
  known.set(x.revision,{...x,qualifies:truth.get(x.operation)});
}
const group=new Map();
for(const t of joint.terms)group.set(t.revision,(group.get(t.revision)??0)+t.sign);
const cert=[...known.values()].filter(x=>group.has(x.revision));
const offset=cert.reduce((s,x)=>s+group.get(x.revision)*Number(x.qualifies),0);
assert.equal(offset,5);
const keys=[...vars.keys()].sort();
assert.equal(keys.length,14);
assert.ok(keys.every(k=>group.get(k)===-1));
const event=i=>i.toString(16).padStart(64,'0');
const fixed=event(1234567);
const input={
  retainReads:192,maskReads:192,available:keys.map(k=>vars.get(k)),
  terms:[...keys.map((revision,i)=>({revision,sign:-1,event:event(i)})),
    ...Array.from({length:offset},(_,i)=>({revision:fixed,sign:1,event:event(i+keys.length)}))],
  forecasts:[...joint.forecasts.filter(f=>vars.has(f.revision)),{revision:fixed,numerator:512}],
  direct:[{revision:fixed,operation:'op1.'+fixed,qualifies:true}]
};
const output={keys,policies:{}};
// At a shared decision prefix the next query is fixed across every compatible
// completion. Store each prefix once. The offline checker visits both branches.
for(const name of ['width','guard0','guard1','guard2','threshold']){
  const guarded=name.startsWith('guard');
  const rows=[];
  function visit(problem){
    const engine=guarded?new GuardedInspection(input,192,Number(name.slice(5))):new InspectionStopping(input,name,192);
    for(const w of problem)engine.accept(w);
    const {next,reason,guard}=engine.status();
    if(!next)return reason;
    const id=rows.length;
    const index=keys.indexOf(next.revision);
    assert.ok(index>=0);
    rows.push([index,guard?.earliest??null,guard?.charged??null]);
    for(const qualifies of [false,true])rows[id].push(visit([...problem,{...next,qualifies}]));
    return id;
  }
  assert.equal(visit([]),0);
  console.log(name,rows.length);
  output.policies[name]=rows;
}
if(process.argv[2]==='--record')writeFileSync(new URL('trees.json',import.meta.url),JSON.stringify(output),{flag:'wx'});
else assert.deepEqual(output,read('trees'));
