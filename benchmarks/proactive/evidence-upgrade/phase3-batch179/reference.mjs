// Mechanism regression only. Reuse two known B175 histories to exercise
// branching and rejected answers before inspecting B179 outcomes.
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {designInspectionAudit} from '../../../../src/runtime/file-inspection-audit-design.ts';
import {signalMask} from '../../../../src/runtime/file-inspection-support.ts';
import {fileDigest,acceptsFileConfiguration} from '../../../../src/runtime/file-change-contract.ts';
const url=name=>new URL('../phase3-batch175/'+name,import.meta.url);
const read=name=>readFileSync(url(name));
const trace=name=>JSON.parse(gunzipSync(read(name+'.json.gz')));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const cfg=JSON.parse(read('protocol.json')),protocol=JSON.parse(read('inputs.json')).protocol;
for(const i of [2,4,8]){
  const dates=cfg.sources[i].dates;
  const logs=[0,1,2,3].map(k=>trace('native/'+i+'-'+k+'-never'));
  const panels=logs.map((t,k)=>{
    const history=trace('traces/'+i+'-'+k+'-random').days.map(d=>signalMask(d.state.samples[0]));
    const days=t.days.map(({admission,w},j)=>{
      const revision=hash(['paired',protocol,hash(cfg.sources[i]),dates.slice(0,8),dates[72+j],'valid-config-change.v1']);
      return {revision,binding:w.binding,action:JSON.parse(admission).plan.action,fact:w.fact};
    });
    return {order:k%2,history,days};
  });
  for(const mode of ['tree','one','flat','width','regret','oldest','latest','zero']){
    const r=designInspectionAudit(panels,mode,(q,decision)=>{
      const w=logs[0].days[q.day-64].w;
      const bytes=w.saved.records[0].observation.files['s'+q.site];
      return {...q,decision,hit:acceptsFileConfiguration(bytes),binding:hash([decision,w.binding,q.revision,q.site,fileDigest(bytes)])};
    });
    console.log(JSON.stringify({i,mode,r}));
  }
}
