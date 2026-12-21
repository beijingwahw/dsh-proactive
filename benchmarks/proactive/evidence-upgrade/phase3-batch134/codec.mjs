// Keep decoder inputs disjoint from evaluation-time inspection artifacts.
// Only original trusted action views and the compact payload enter replay.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {packMemoryBits,replayMemoryBits} from '../../../../src/runtime/file-paired-memory-codec.ts';
const read=p=>readFileSync(new URL(p,import.meta.url));
const data=JSON.parse(read('./inputs.json'));
const cases=[];
for(const c of data.cases){
  const trace=JSON.parse(gunzipSync(read('./traces/'+c.key+'-compact.json.gz')));
  const weeks=trace.windows.slice(32);
  const views=weeks.map(w=>{
    const r=w.saved.records[0];
    assert.ok(r.applied&&r.verdict.conditionalEligible);
    assert.equal(typeof r.verdict.goalAchieved,'boolean');
    return {first:trace.cfg.scopes.indexOf(w.saved.config.scopes[0]),picked:trace.cfg.scopes.indexOf(r.decision.chosenModel),
      hit:r.verdict.goalAchieved,paid:r.information.attempts===1,numerator:r.decision.context.actionRandomization.numerator};
  });
  const days=[];
  const bits=packMemoryBits(views,day=>{
    days.push(day);
    return weeks[day].saved.records[0].information.observation.qualifies;
  });
  assert.equal(days.length,trace.checkpoints.at(-1).writes);
  const seed=trace.checkpoints[0].weights;
  const replay=replayMemoryBits(seed,structuredClone(views),bits);
  assert.deepEqual(replay.model,trace.checkpoints[2].retention);
  assert.equal(replay.used,days.length);
  for(const [d,step] of replay.steps.entries()){
    const w=weeks[d];
    assert.deepEqual(step.labels,w.result.labels);
    assert.deepEqual(step.retained,w.result.retained);
    const expected=JSON.parse(w.receipt).retention;
    assert.deepEqual(step.joint,expected.joint);
    assert.deepEqual(step.probabilities,expected.probabilities);
    assert.deepEqual(step.forecasts,expected.forecasts);
    if(d%32===0)assert.deepEqual(step.before,trace.checkpoints[d/32].weights);
  }
  if(days.length<4)assert.throws(()=>replayMemoryBits(seed,views,bits|(1<<days.length)));
  if(days.length){
    let different;
    try{different=replayMemoryBits(seed,views,bits^1).model}
    catch(e){assert.match(e.message,/order disagrees/)}
    assert.notDeepEqual(different,replay.model);
  }
  const bad=structuredClone(views);
  bad[1].picked=1-bad[1].picked;
  assert.throws(()=>replayMemoryBits(seed,bad,bits));
  assert.throws(()=>replayMemoryBits(seed,views.slice(1),bits));
  cases.push({key:c.key,days,bits,omitted:replay.omitted});
}
const over=Array.from({length:64},(_,i)=>({first:0,picked:1,paid:i%4===0,hit:true,numerator:2**48-1}));
// A left-heavy prior and a failing right make the left the preferred order.
const seed=Array(75).fill(0);
seed[61]=1;
for(const a of over)a.hit=false;
let calls=0;
const payload=packMemoryBits(over,()=>{calls++;return true});
assert.equal(payload,15);
assert.equal(calls,4);
// Keep unpaid order consistent with the evolving replay.
const stressed=replayMemoryBits(seed,over,payload);
assert.deepEqual(stressed.omitted,Array.from({length:12},(_,i)=>16+i*4));
assert.deepEqual(stressed.steps[16].labels,[null,false]);
assert.throws(()=>packMemoryBits(over,()=>null));
const result={postHoc:true,cases};
if(process.argv[2]==='--record')writeFileSync(new URL('./codec.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./codec.json')));
console.log(cases.length,'series, supplementary labels',cases.reduce((a,x)=>a+x.days.length,0));
