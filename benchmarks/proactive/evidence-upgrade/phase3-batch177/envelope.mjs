// Post hoc. The solver only receives released observations from one policy.
// Group revisions by immutable source index and calibration, before column swap.
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {strict as assert} from 'node:assert';
import {signalMask} from '../../../../src/runtime/file-inspection-support.ts';
import {supportEnvelope} from '../../../../src/runtime/file-inspection-envelope.ts';
const url=name=>new URL(name,import.meta.url);
const read=name=>readFileSync(url(name));
const trace=name=>JSON.parse(gunzipSync(read(name+'.json.gz')));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const {eligible,dates,protocol}=JSON.parse(read('inputs.json'));
const cfg=JSON.parse(read('protocol.json'));
const results=[];
for(const [i,source] of eligible.entries())for(const logger of ['never','prudent','support']){
  const panels=[0,1,2,3].map(k=>{
    const history=trace('traces/'+i+'-'+k+'-random').days.map(d=>signalMask(d.state.samples[0]));
    const {order}=cfg.cases[4*source+k];
    const t=trace('native/'+i+'-'+k+'-'+logger);
    const days=t.days.map(({admission,w},j)=>{
      const {plan}=JSON.parse(admission);
      assert.equal(plan.index,j+64);
      assert.equal(plan.mode,logger);
      const revision=hash(['paired',protocol,cfg.sources[source].hash,dates[i].slice(0,8),dates[i][72+j],'valid-config-change.v1']);
      return {revision,binding:w.binding,action:plan.action,fact:w.fact};
    });
    return {order,history,days};
  });
  const {queries,...bounds}=supportEnvelope(panels);
  if(!i&&logger==='never'){
    for(const change of [
      p=>p[1].days[1].binding=p[0].days[1].binding,
      p=>p[1].days[5].revision=p[1].days[6].revision,
      p=>p[2].days[5].fact.inspected=true,
      p=>p[1].order=0,
      p=>p[1].history.pop(),
      p=>p[0].days[0].action+=2,
      p=>{
        const a=p[0].days[1],b=p[2].days[1];
        b.action=a.action;
        b.fact={...a.fact,hit:!a.fact.hit};
      }
    ]){
      const damaged=structuredClone(panels);
      change(damaged);
      assert.throws(()=>supportEnvelope(damaged));
    }
  }
  results.push({source:i,logger,...bounds});
}
const raw=JSON.stringify(results);
if(process.argv[2]==='--record')writeFileSync(url('envelope.json'),raw,{flag:'wx'});
else assert.equal(raw,read('envelope.json').toString());
console.log('Joint bounds on',results.length,'streams, states',results.reduce((s,x)=>s+x.states,0));
