// Offline only. This module consumes the hidden labels AFTER all policies finish.
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {compileInspectionAudit,designInspectionAudit} from '../../../../src/runtime/file-inspection-audit-design.ts';
import {signalMask} from '../../../../src/runtime/file-inspection-support.ts';
import {fileDigest,acceptsFileConfiguration} from '../../../../src/runtime/file-change-contract.ts';

const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const id=Number(process.argv[2]);
assert.ok([175,179,180].includes(id));
const url=name=>new URL('../phase3-batch'+id+'/'+name,import.meta.url);
const read=name=>JSON.parse(readFileSync(url(name+'.json')));
const trace=name=>JSON.parse(gunzipSync(readFileSync(url(name+'.json.gz'))));
const cfg=read('protocol'),input=read('inputs');
for(const [i,source] of input.eligible.entries()){
  const meta=cfg.sources[source],dates=input.dates?.[i]??meta.dates;
  const logs=[0,1,2,3].map(k=>trace('native/'+i+'-'+k+'-never'));
  const panels=logs.map((t,k)=>{
    const history=trace('traces/'+i+'-'+k+'-random').days.map(d=>signalMask(d.state.samples[0]));
    const days=t.days.map(({admission,w},j)=>{
      const revision=hash(['paired',input.protocol,meta.hash??hash(meta),dates.slice(0,8),dates[72+j],'valid-config-change.v1']);
      return {revision,binding:w.binding,action:JSON.parse(admission).plan.action,fact:w.fact};
    });
    return {order:k%2,history,days};
  });
  const answer=(q,decision)=>{
    const w=logs[0].days[q.day-64].w;
    const bytes=w.saved.records[0].observation.files['s'+q.site];
    return {...q,decision,hit:acceptsFileConfiguration(bytes),binding:hash([decision,w.binding,q.revision,q.site,fileDigest(bytes)])};
  };
  const paths=id===175?Object.fromEntries(['tree','width','one','flat'].map(m=>
    [m,designInspectionAudit(panels,m,answer)])):Object.fromEntries(read('audits/'+i).results.map(x=>[x.mode,x.result]));
  const {values,queries}=compileInspectionAudit(panels);
  const truth=queries.reduce((x,q,j)=>x|(Number(answer(q,'offline').hit)<<j),0);
  // Index by agreement with the actual answers. A question set S retains
  // exactly the worlds whose agreement set contains S. Superset transform.
  const all=values.length-1;
  const lo=values.map((_,s)=>values[all^s^truth]),hi=lo.slice();
  for(let bit=1;bit<=all;bit*=2)for(let s=0;s<=all;s++)if(!(s&bit)){
    lo[s]=Math.min(lo[s],lo[s|bit]);
    hi[s]=Math.max(hi[s],hi[s|bit]);
  }
  console.log(JSON.stringify({i,truth,paths,lo,hi}));
}
