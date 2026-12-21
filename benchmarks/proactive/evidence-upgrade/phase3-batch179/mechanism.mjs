import {strict as assert} from 'node:assert';
import {chooseAuditTree} from '../../../../src/runtime/file-inspection-audit-tree.ts';
import {designInspectionAudit,compileInspectionAudit} from '../../../../src/runtime/file-inspection-audit-design.ts';
import {signalMask} from '../../../../src/runtime/file-inspection-support.ts';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const data=JSON.parse(readFileSync(0,'utf8'));
function compare(actual,x){
  assert.equal(actual.lower,x.l);
  assert.equal(actual.upper,x.h);
  assert.equal(actual.next,x.j);
  assert.ok(Math.abs(actual.value-x.v)<1e-9);
  assert.equal(actual.menu.length,x.menu.length);
  actual.menu.forEach(({index,value},j)=>{
    assert.equal(index,x.menu[j][0]);
    assert.ok(Math.abs(value-x.menu[j][1])<1e-9);
  });
  assert.equal(actual.children.length,x.children.length);
  x.children.forEach((v,i)=>compare(actual.children[i],v));
}
for(const {v,p,d,expected} of data)compare(chooseAuditTree(v,p,d),expected);

// Negative controls use known historical data, independent of B179 inputs.
const trace=name=>JSON.parse(gunzipSync(readFileSync(new URL('../phase3-batch175/'+name+'.json.gz',import.meta.url))));
const group=[0,1,2,3].map(k=>{
  const history=trace('traces/2-'+k+'-random').days.map(d=>signalMask(d.state.samples[0]));
  const days=trace('native/2-'+k+'-never').days.map(({admission,w},j)=>({
    revision:hash([2,j]),binding:w.binding,action:JSON.parse(admission).plan.action,fact:w.fact,
  }));
  return {order:k%2,history,days};
});
const {values,queries}=compileInspectionAudit(group);
assert.equal(queries.length,16);
assert.equal(values.length,65536);
const read=(q,decision)=>({...q,decision,hit:false,binding:hash(q)});
const run=f=>designInspectionAudit(group,'width',f);
const r=run(read);
assert.equal(r.choice,'never');
assert.ok(r.log.length>0);
for(const change of [
  a=>a.site=1-a.site,a=>a.revision='a'.repeat(64),a=>a.decision='f'.repeat(64),
  a=>a.hit=null,a=>a.binding='',a=>a.day++
])assert.throws(()=>run((q,key)=>{const a=read(q,key);change(a);return a;}),/unbound/);
for(const change of [
  p=>p[0].days[1].action+=2,p=>p[0].days[0].revision=p[0].days[1].revision,
  p=>p[3].days[3].binding=p[1].days[3].binding,p=>p[1].order=0,
  p=>{p[0].history[0]=1;p[1].history[0]=8;},p=>p[0].history.pop()
]){
  const damaged=structuredClone(group);
  change(damaged);
  assert.throws(()=>compileInspectionAudit(damaged));
}
assert.deepEqual(run(read),r);
console.log('Checked',data.length,'independent trees and 12 malformed panels and answers.');
