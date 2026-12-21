import {strict as assert} from 'node:assert';
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {signalMask} from '../../../../src/runtime/file-inspection-support.ts';
import {auditSupport} from '../../../../src/runtime/file-inspection-audit-policy.ts';
import {supportEnvelope} from '../../../../src/runtime/file-inspection-envelope.ts';

const url=name=>new URL(name,import.meta.url);
const read=name=>readFileSync(url(name));
const raw=read('design.json');
assert.equal(createHash('sha256').update(raw).digest('hex'),'a58a97857dc7425578869e8159f8d2a4c0f941ee7f77b55036d85bc6459ae5da');
const design=JSON.parse(raw);
const base='../'+design.source+'/';
const trace=name=>JSON.parse(gunzipSync(read(base+name+'.json.gz')));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const {eligible,cases,protocol}=JSON.parse(read(base+'inputs.json'));
const cfg=JSON.parse(read(base+'protocol.json'));
const answerIndex=new Map();
assert.equal(eligible.length,9);
const all=eligible.map((source,i)=>[0,1,2,3].map(k=>{
  assert.equal(source,i);
  const {dates}=cfg.sources[source];
  const history=trace('traces/'+i+'-'+k+'-random').days.map(d=>signalMask(d.state.samples[0]));
  const {order}=cfg.cases[4*source+k];
  const t=trace('native/'+i+'-'+k+'-'+design.logger);
  const days=t.days.map(({admission,w},j)=>{
    const {plan}=JSON.parse(admission);
    assert.equal(plan.index,j+64);
    assert.equal(plan.mode,design.logger);
    const revision=hash(['paired',protocol,hash(cfg.sources[source]),dates.slice(0,8),dates[72+j],'valid-config-change.v1']);
    if(!k)answerIndex.set(revision,{i,index:j+64});
    return {revision,binding:w.binding,action:plan.action,fact:w.fact};
  });
  return {order,history,days};
}));
const record=process.argv[2]==='--record';
const original=record?null:JSON.parse(read('transfer.json'));
const paths=[];
const {caps,policies}=design;
for(let index=0;index<=all.length;index++){
  const groups=index===all.length?all:[all[index]];
  for(let k=0;k<4;k++){
    const mode=policies[(k+index)%4];
    const seen=new Set();
    const cpu=process.cpuUsage(),start=performance.now();
    const path=auditSupport(groups,mode,caps.reads,q=>{
      const {i,index:d}=answerIndex.get(q.revision);
      assert.ok(!seen.has(q.revision)&&(index===all.length||index===i));
      assert.equal(q.day,d);
      seen.add(q.revision);
      return {...q,hit:cases[4*i].values[d][q.site]<=1000};
    });
    const elapsed=performance.now()-start,usage=process.cpuUsage(cpu);
    assert.equal(seen.size,path.steps.length);
    const meter=record?{...usage,wall:elapsed}:original.paths[paths.length].meter;
    paths.push({index,path,meter});
  }
}
const bounds=all.map((panels,source)=>({source,logger:design.logger,...supportEnvelope(panels)}));
const result={bounds,paths};
if(record)writeFileSync(url('transfer.json'),JSON.stringify(result),{flag:'wx'});
else assert.deepEqual(result,original);
console.log('Checked',paths.length,'transfer paths over',all.length,'source pairs.');
