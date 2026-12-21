import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TransitionMemory,planTransition } from '../../../../src/runtime/file-inspection-transition.ts';
const examples=JSON.parse(execFileSync('python',['-B',fileURLToPath(new URL('example.py',import.meta.url))]));
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,a+' vs '+b);
for (const [i,{table,payoff}] of examples.entries()) {
  const m=planTransition([table],2,true);
  assert.equal(m.candidates[m.chosen].selected,i===1?null:0);
  assert.equal(m.candidates[m.greedy].selected,0);
  for(const c of m.candidates) {
    const [now,next]=payoff[c.actions[0]];
    near(now,c.now);
    near(next,c.next);
  }
  assert.throws(()=>planTransition([table],2,false));
  assert.equal(planTransition([table],1,false).candidates.length,1);
}
const rows=[[.25,.25,.25,.25]];
const chain=examples[2].table.map(row=>row.map(x=>4*x));
const filter=new TransitionMemory(rows,[chain]);
const initial=filter.snapshot();
filter.advance({role:0,hit:true,disclosed:null});
const q=filter.project().map(row=>row.reduce((a,b)=>a+b));
[.13,.13,.37,.37].forEach((x,i)=>near(x,q[i]));
filter.reset();
assert.deepEqual(filter.snapshot(),initial);
filter.advance({role:0,hit:true,disclosed:false});
const pair=filter.project().map(row=>row.reduce((a,b)=>a+b));
[.13,.13,.61,.13].forEach((x,i)=>near(x,pair[i]));
assert.throws(()=>filter.advance({role:0,hit:null,disclosed:true}));
assert.throws(()=>planTransition([[]],1,true));
assert.throws(()=>planTransition([[[1,0,0,0],...[1,2,3].map(()=>[0,0,0,NaN])]],2,true));
console.log('Verified rational timing reversals, marginal and joint conditioning.');
