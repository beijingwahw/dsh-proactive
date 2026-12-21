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
const modes=['regret','width','oldest','latest'];
const reference=JSON.parse(read('audit.json'));
const trials=JSON.parse(process.argv[2]==='--record'?'[]':read('meter-'+logger+'.json'));
for(let repeat=0;repeat<4;repeat++)for(let j=0;j<4;j++){
  const mode=modes[(repeat+j)%4];
  const sample={logger,mode,repeat};
  const accessed=new Set();
  const cpu=process.cpuUsage(),wall=performance.now();
  const path=auditSupport(groups,mode,4,q=>{
    const {i,index}=lookup.get(q.revision);
    assert.equal(index,q.day);
    assert.ok(!accessed.has(q.revision));
    accessed.add(q.revision);
    return {...q,hit:files[4*i].values[index][q.site]<=1000};
  });
  const elapsed=performance.now()-wall,usage=process.cpuUsage(cpu);
  const raw={user:usage.user,system:usage.system,wall:elapsed};
  const meter=process.argv[2]==='--record'?raw:trials[results.length%16].meter;
  assert.ok([meter.user,meter.system,meter.wall].every(v=>v>=0&&Number.isFinite(v)));
  const cpuMs=(meter.user+meter.system)/1000;
  const cost=cpuMs*.001+meter.wall*.0001+path.fee;
  const equivalent=reference.find(x=>x.logger===logger&&x.policy===mode);
  assert.deepEqual(path.steps,equivalent.steps.slice(0,4));
  assert.equal(path.steps.length,accessed.size);
  assert.ok(cpuMs<=3000&&meter.wall<=6000&&cost<=5.2);
  const lower=path.bounds.lower/10-cost;
  results.push({...sample,meter,reads:path.steps.length,cost,lower,verdict:path.verdict});
}
const file='meter-'+logger+'.json';
const samples=results.splice(0);
if(process.argv[2]==='--record')writeFileSync(url(file),JSON.stringify(samples),{flag:'wx'});
else assert.deepEqual(samples,trials);
console.log(logger,'fixed-budget decisions',samples.length);
}
