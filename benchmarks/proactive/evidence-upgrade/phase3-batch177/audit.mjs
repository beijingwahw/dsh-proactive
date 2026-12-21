// Post hoc. The solver only receives released observations from one policy.
// Group revisions by immutable source index and calibration, before column swap.
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {strict as assert} from 'node:assert';
import {signalMask} from '../../../../src/runtime/file-inspection-support.ts';
import {auditSupport} from '../../../../src/runtime/file-inspection-audit-policy.ts';
const url=name=>new URL(name,import.meta.url);
const read=name=>readFileSync(url(name));
const trace=name=>JSON.parse(gunzipSync(read(name+'.json.gz')));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const {eligible,dates,protocol}=JSON.parse(read('inputs.json'));
const cfg=JSON.parse(read('protocol.json'));
const results=[];
const files=JSON.parse(read('inputs.json')).cases;
for(const logger of ['never','prudent']){
const lookup=new Map(),groups=[];
for(const [i,source] of eligible.entries()){
  const panels=[0,1,2,3].map(k=>{
    const history=trace('traces/'+i+'-'+k+'-random').days.map(d=>signalMask(d.state.samples[0]));
    const {order}=cfg.cases[4*source+k];
    const t=trace('native/'+i+'-'+k+'-'+logger);
    const days=t.days.map(({admission,w},j)=>{
      const {plan}=JSON.parse(admission);
      assert.equal(plan.index,j+64);
      assert.equal(plan.mode,logger);
      const revision=hash(['paired',protocol,cfg.sources[source].hash,dates[i].slice(0,8),dates[i][72+j],'valid-config-change.v1']);
      if(!k)lookup.set(revision,{i,index:j+64});
      return {revision,binding:w.binding,action:plan.action,fact:w.fact};
    });
    return {order,history,days};
  });
  groups.push(panels);
}
for(const mode of ['regret','width','oldest','latest']){
  const accessed=new Set();
  const path=auditSupport(groups,mode,64,q=>{
    const {i,index}=lookup.get(q.revision);
    assert.equal(index,q.day);
    assert.ok(!accessed.has(q.revision));
    accessed.add(q.revision);
    return {...q,hit:files[4*i].values[index][q.site]<=1000};
  });
  assert.equal(accessed.size,path.steps.length);
  results.push({logger,...path});
  console.log(logger,mode,path.steps.length,path.bounds,path.verdict);
}
if(logger==='never'){
  assert.throws(()=>auditSupport(groups,'regret',1,q=>({...q,site:1-q.site,hit:true})),/wrong audit/);
  assert.throws(()=>auditSupport(groups,'width',1,q=>({...q,hit:null})),/wrong audit/);
  assert.throws(()=>auditSupport([groups[0],groups[0]],'width',1,()=>null),/duplicate revision/);
}
}
const raw=JSON.stringify(results);
if(process.argv[2]==='--record')writeFileSync(url('audit.json'),raw,{flag:'wx'});
else assert.equal(raw,read('audit.json').toString());
