import {strict as assert} from 'node:assert';
import {BoundedTiming} from '../../../../src/runtime/file-inspection-bounded-timing.ts';
import {planTiming} from '../../../../src/runtime/file-inspection-timing.ts';
let seed=7149;
function random(){
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  return seed/2**32;
}
const times=(n,f)=>Array.from({length:n},(_,i)=>f(i));
const row=()=>{
  const v=times(4,()=>.001+random()**4);
  const z=v.reduce((s,x)=>s+x);
  return v.map(x=>x/z);
};
const fresh=()=>({cells:times(3,row),chains:times(3,()=>times(4,row)),hazard:0,corpus:'f'.repeat(64)});
let skipped=0,fallback=0,checked=0;
for(let i=0;i<240;i++){
  const p=fresh(),n=1+i%4,t=1+i%11;
  const histories=times(n,()=>times(t,()=>({role:Number(random()<.5),hit:random()<.5,disclosed:random()<.3?random()<.5:null})));
  const source=structuredClone(p);
  const strategy=new BoundedTiming(p);
  p.cells[0][0]=NaN;
  for(const mode of ['opening','flex']){
    const exact=planTiming(source,histories,mode);
    const {certificate:c,plan}=strategy.plan(histories,mode);
    assert.ok(Math.abs(c.bound-exact.alternatives.ideal)<1e-9);
    if(exact.alternatives.archive!==null)assert.ok(exact.alternatives.archive<c.bound+1e-9);
    if(c.skipped){
      skipped++;
      assert.equal(plan.alternatives.archive,null);
      assert.ok(c.margin>1e-8);
      assert.notEqual(plan.choice,'archive');
    }else{
      fallback++;
      assert.deepEqual(plan,exact);
    }
    assert.deepEqual(plan.actions,exact.actions);
    assert.deepEqual(plan.laws,exact.laws);
    assert.equal(plan.choice,exact.choice);
    assert.deepEqual(plan.request,exact.request);
    checked++;
  }
}
assert.ok(skipped>0&&fallback>0);
assert.throws(()=>new BoundedTiming({cells:[],chains:[]}));
console.log('Synthetic comparisons', {checked,skipped,fallback});
