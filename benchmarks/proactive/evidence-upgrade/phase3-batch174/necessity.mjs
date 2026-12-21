import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {sampleFileAction} from '../../../../src/runtime/file-action-sampling.ts';
import {inspectionSample} from '../../../../src/runtime/file-inspection-design.ts';
import {planTiming,resolveTiming,closeTiming} from '../../../../src/runtime/file-inspection-timing.ts';
import {BoundedTiming} from '../../../../src/runtime/file-inspection-bounded-timing.ts';

const {prior,history,expected,worlds,bins}=JSON.parse(execFileSync('python',['-B',fileURLToPath(new URL('necessity.py',import.meta.url))]));
const h=[history];
const {plan,certificate}=new BoundedTiming(prior).plan(h,'flex');
assert.equal(certificate.skipped,false);
assert.equal(plan.choice,'archive');
assert.deepEqual(plan,planTiming(prior,h,'flex'));
const q=plan.alternatives;
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' vs '+b);
for(const [label,v] of Object.entries(expected))close(q.baseline+(q[label]??0),v);
function act(a,z,draw){
  const f=a%2;
  const ordered=['s'+f,'s'+(1-f)];
  const test=j=>Boolean(z&(2>>j));
  const inspected=a>=2?test(f):null;
  const {chosen}=sampleFileAction(ordered,ordered[Number(inspected===false)],draw);
  const j=Number(chosen[1]);
  const sample=inspectionSample({draw,chosen:j,hit:test(j),inspected},f,a>=2);
  return {sample,units:105*Number(test(j))-22-4*Number(a>=2)};
}
const wait=planTiming(prior,h,'wait');
const never=planTiming(prior,h,'never');
// Compare each live ordering as an intervention on the opening action.
const probe=a=>({...never,actions:[a],choice:'live'});
const values={};
for(const [name,p] of Object.entries({archive:plan,reserve:wait,direct:never,probe0:probe(2),probe1:probe(3)})){
  let value=0;
  for(const w of worlds)for(const first of bins){
    const r=resolveTiming(prior,h,p,p.request?{...p.request,hit:w.answer}:null);
    const a=act(r.actions[0],w.x,first.draw);
    const next=[r.streams[0].concat(a.sample)];
    const b=closeTiming(prior,next,p.choice==='wait');
    for(const last of bins){
      const c=act(b.actions[0],w.y,last.draw);
      value+=w.p*first.p*last.p*(a.units+c.units-4*Number(Boolean(p.request)))/10;
    }
  }
  values[name]=value;
  if(!name.startsWith('probe'))close(value,expected[name]);
}
close(Math.max(values.probe0,values.probe1),expected.live);
console.log('Synthetic complete path values',values,expected);
