import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planInspectionWindow as plan } from '../../../../src/runtime/file-inspection-window.ts';
const cases=JSON.parse(execFileSync('python',['-B',fileURLToPath(new URL('exact.py',import.meta.url))]));
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-10, x+' vs '+y);
for(const {rows,values,advantage} of cases) {
  const states=rows.map(cells=>({cells,weights:[.5,.5]}));
  const pair=plan(states,2,true);
  assert.equal(pair.candidates.length,Object.keys(values).length);
  for(const {actions,now,next,value} of pair.candidates) {
    const [u,v]=values[actions.join('')];
    near(now,u);near(next,v);near(value,u+v);
  }
  near(pair.advantage,advantage);
  assert.equal(pair.candidates[pair.chosen].selected!==null,advantage>1e-10);
  assert.equal(pair.probabilities[pair.chosen],1);
  const closed=plan(states,1,false);
  assert.equal(closed.candidates.length,2**states.length);
  assert.ok(closed.candidates.every(c=>c.next===0 && c.selected===null));
  assert.equal(closed.query,null);
  assert.equal(closed.advantage,null);
  assert.throws(()=>plan(states,2,false));
  assert.throws(()=>plan(states,3,true));
  if (advantage<-.11) {
    const greedy=plan(states,1,true);
    assert.ok(greedy.advantage>0 && greedy.candidates[greedy.chosen].selected===0);
  }
}
console.log('Rational full-tree controls verified',cases.map(c=>c.advantage));
