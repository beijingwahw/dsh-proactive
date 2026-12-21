import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {designInspectionAudit} from '../src/runtime/file-inspection-audit-design.ts';
import {signalMask} from '../src/runtime/file-inspection-support.ts';
import {acceptsFileConfiguration,fileDigest} from '../src/runtime/file-change-contract.ts';

// B180 collections are immutable. JSON encodes -0 as 0. Preserve every
// other difference, including shape, undefined values and nonfinite numbers.
function wire(x) {
  if (Object.is(x,-0)) return 0;
  if (Array.isArray(x)) return x.map(wire);
  if (x && typeof x==='object') return Object.fromEntries(Object.entries(x).map(([k,v])=>[k,wire(v)]));
  return x;
}
assert.deepEqual(wire({value:-0}),{value:0});
for (const v of [Number.EPSILON,NaN,undefined,null,Infinity])
  assert.notDeepEqual(wire({value:v}),{value:0});
assert.notDeepEqual(wire({value:undefined}),{});
const url=name=>new URL('../benchmarks/proactive/evidence-upgrade/phase3-batch180/'+name,import.meta.url);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const read=name=>readFileSync(url(name));
const trace=name=>JSON.parse(gunzipSync(read(name+'.json.gz')));
const {eligible,dates,protocol}=JSON.parse(read('inputs.json'));
const original=JSON.parse(read('protocol.json'));
const design=JSON.parse(read('design.json'));
const i=Number(process.argv[2]);
assert.ok(Number.isInteger(i)&&i>=0&&i<eligible.length);
const source=eligible[i];
const lookup=new Map();
const logged=[0,1,2,3].map(k=>trace('native/'+i+'-'+k+'-never'));
const panels=logged.map((t,k)=>{
  const history=trace('traces/'+i+'-'+k+'-random').days.map(d=>signalMask(d.state.samples[0]));
  assert.equal(t.mode,'never');
  assert.equal(t.source,i);
  assert.equal(t.panel,k);
  const days=t.days.map(({admission,w},j)=>{
    const {plan}=JSON.parse(admission);
    assert.equal(plan.mode,'never');
    assert.equal(plan.index,j+64);
    const revision=hash(['paired',protocol,original.sources[source].hash,dates[i].slice(0,8),dates[i][72+j],'valid-config-change.v1']);
    if(!k)lookup.set(revision,j);
    return {revision,binding:w.binding,action:plan.action,fact:w.fact};
  });
  return {order:k%2,history,days};
});
const name='audits/'+i+'.json';
assert.equal(process.argv.length,3);
const stored=JSON.parse(read(name));
const results=[];
for(let j=0;j<design.policies.length;j++){
  const mode=design.policies[(j+i)%design.policies.length];
  const asked=new Set();

  const result=designInspectionAudit(panels,mode,(q,decision)=>{
    const d=lookup.get(q.revision);
    assert.equal(d,q.day-64);
    assert.ok(!asked.has(d)&&asked.size<design.caps.auditReads);
    asked.add(d);
    // Restrict the simulated audit to one authenticated native byte string.
    const w=logged[0].days[d].w;
    const bytes=w.saved.records[0].observation.files['s'+q.site];
    const binding=hash([decision,w.binding,q.revision,q.site,fileDigest(bytes)]);
    return {...q,decision,binding,hit:acceptsFileConfiguration(bytes)};
  });

  const meter=stored.results[j].meter;
  assert.equal(result.log.length,asked.size);
  results.push({mode,result,meter});
}
const head=hash([protocol,i,results]);
const batch={protocol,i,results,head};
assert.deepEqual(wire(batch),stored);
console.log('Audit sealed',i,head);
