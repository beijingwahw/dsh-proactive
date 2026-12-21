// Post-hoc splice. Baseline and proposal were separately executed, with
// identical exogenous files and draws. No claim of fresh execution.
import { InspectionExposure } from '../../../../src/runtime/file-inspection-exposure.ts';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
const trace=(k,m)=>JSON.parse(gunzipSync(readFileSync(new URL('traces/'+k+'-'+m+'.json.gz',import.meta.url))));
const baseline={first:[0,0],choice:0},proposal={first:[1,1],choice:0};
assert.throws(()=>new InspectionExposure(baseline,proposal,2,7));
const test=new InspectionExposure(baseline,proposal,0,105);
assert.throws(()=>test.plan(65));
const first=test.plan(64);
assert.equal(first.reserve,210);
assert.equal(first.allowed,false);
first.selected.first[0]=1;
assert.throws(()=>test.settle(first,[]));
assert.deepEqual(test.plan(64).selected,baseline);
assert.throws(()=>test.settle(test.plan(64),new Array(2)));
const checks=[];
const grid=2**48,lo=Math.floor(grid/20),hi=Math.floor(19*grid/20);
const allocations=Array.from({length:8},(_,i)=>({first:[i%2,(i>>1)%2],choice:i>>2}));
for(const a of allocations)for(const b of allocations){
  const g=new InspectionExposure(b,a,0,210);
  const d=g.plan(64);
  const deltas=[];
  for(let z=0;z<16;z++)for(const draw of [0,lo-1,lo,hi-1,hi,grid-1]){
    const facts=a.first.map((f,j)=>{
      const v=[!!(z&(1<<(2*j))),!!(z&(2<<(2*j)))];
      const inspected=j===a.choice?v[f]:null;
      const chosen=f^Number(draw>=(inspected===false?lo:hi));
      return {draw,inspected,chosen,hit:v[chosen]};
    });
    const one=new InspectionExposure(b,a,0,210);
    deltas.push(one.settle(one.plan(64),facts).delta);
  }
  checks.push({reserve:d.reserve,deltas});
}
const panels=[];
for(let k=0;k<4;k++){
  const ref=trace(k,'none'),alt=trace(k,'lookahead');
  const reads=alt.audit.proof.steps.length;
  const select=t=>({choice:t.audit.proof.decision.choice,first:t.audit.proof.decision.first});
  const init=()=>new InspectionExposure(select(ref),select(alt),reads,113);
  let guard=init();
  const path=[];
  for(let i=64;i<96;i++){
    const decision=guard.plan(i);
    const t=decision.allowed?alt:ref;
    const plan=JSON.parse(t.days[i].admission).plan;
    assert.deepEqual(decision.selected,{first:plan.quotes.map(q=>q.first),choice:plan.selected});
    const facts=t.days[i].windows.map(x=>x.fact);
    const wrong=structuredClone(facts);
    wrong[0].draw=-1;
    assert.throws(()=>guard.settle(decision,wrong));
    const state=guard.settle(decision,facts);
    assert.throws(()=>guard.settle(decision,facts));
    path.push({decision,state});
    if(i===79){
      guard=init();
      for(const {decision:d,state:s} of path){
        assert.deepEqual(guard.plan(d.index),d);
        const w=(d.allowed?alt:ref).days[d.index].windows;
        assert.deepEqual(guard.settle(d,w.map(x=>x.fact)),s);
      }
    }
  }
  assert.throws(()=>guard.plan(96));
  panels.push(path);
}
console.log(JSON.stringify({panels,checks}));
