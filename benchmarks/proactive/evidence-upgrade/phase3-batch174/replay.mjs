// Rebuild each complete decision prefix for fresh controllers. No file task
// or operation is dispatched on replay.
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {strict as assert} from 'node:assert';
import {BoundedTiming} from '../../../../src/runtime/file-inspection-bounded-timing.ts';
import {planTiming,resolveTiming,closeTiming} from '../../../../src/runtime/file-inspection-timing.ts';
import {inspectionSample} from '../../../../src/runtime/file-inspection-design.ts';
const read=name=>readFileSync(new URL(name,import.meta.url));
const trace=name=>JSON.parse(gunzipSync(read(name+'.json.gz')));
const prior=JSON.parse(read('../phase3-batch172/prior.json'));
const cfg=JSON.parse(read('protocol.json'));
const roles=['s0','s1'];
let decisions=0;
for(let k=0;k<4;k++){
  const prefix=trace('traces/'+k+'-random').days;
  assert.equal(prefix.length,64);
  const n=prefix[0].windows.length;
  for(const mode of cfg.modes){
    let history=Array.from({length:n},(_,j)=>['wait-static','wait-reset'].includes(mode)?[]:prefix.map(d=>d.state.samples[j]));
    const policy=mode==='bounded'?'flex':mode.startsWith('wait-')?'wait':mode;
    let waiting=false;
    for(const [d,row] of trace('native/'+k+'-'+mode).days.entries()){
      const rotation=(32+d)%n;
      const admission=JSON.parse(row.admission);
      const decision=mode==='bounded'&&d%2===0?new BoundedTiming(prior).plan(history,'flex'):null;
      const plan=d%2===0?decision?.plan??planTiming(prior,history,policy,rotation):null;
      assert.deepEqual(row.certificate,decision?.certificate??null);
      assert.deepEqual(JSON.parse(admission.proposal),plan);
      const r=admission.reply;
      const settled=plan?resolveTiming(prior,history,plan,r?{...r.request,hit:r.hit}:null):
        closeTiming(prior,history,waiting,rotation);
      if(plan)history=settled.streams;
      assert.deepEqual(admission.laws,settled.laws);
      assert.deepEqual(admission.actions,settled.actions);
      waiting=plan?.choice==='wait';
      const samples=row.windows.map((w,j)=>{
        const r=w.saved.records[0],a=settled.actions[j];
        const sample=inspectionSample({draw:r.decision.context.actionRandomization.numerator,
          inspected:r.information.observation?.qualifies??null,chosen:roles.indexOf(r.decision.chosenModel),
          hit:r.verdict.goalAchieved},a%2,a>=2);
        assert.deepEqual(sample,w.sample);
        return sample;
      });
      if(!['wait-static','wait-reset','wait-frozen'].includes(mode)){
        history=history.map((h,j)=>{
          const x=samples[mode==='wait-shuffle'?(j+n-1)%n:j];
          return h.concat(mode==='wait-masked'?{...x,disclosed:null}:x);
        });
      }
      decisions++;
    }
  }
}
assert.equal(decisions,4*32*cfg.modes.length);
console.log('Reconstructed timing decisions from observed facts',decisions);
