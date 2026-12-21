// The two forecasts cross only on the last day. Comparing both branches
// once at day 65 and dropping the question forever would miss the switch.
import assert from 'node:assert/strict';
import { DeferredInspection } from '../../../../src/runtime/file-inspection-deferred.ts';
import { MatchedInspection } from '../../../../src/runtime/file-inspection-factorial.ts';
import { FILE_ACTION_GRID as grid } from '../../../../src/runtime/file-action-sampling.ts';

const cells=[[.25,.30,.30,.15],[.25,.10,.30,.35],[.25,.20,.30,.25]];
const odds=(.65/.45)**29.5*.35/.55;
const tiny=1e-10;
const weights=[[(1-tiny)*odds/(1+odds),(1-tiny)/(1+odds),tiny],[tiny,tiny,1-2*tiny]];
const streams=['a'.repeat(16),'b'.repeat(16)];
const params=['reconcile','f'.repeat(64),streams,cells,weights];
for(const qualifies of [true,false]){
  const late=new DeferredInspection(...params),early=new MatchedInspection(...params);
  let w=null;
  for(let i=64;i<96;i++){
    const e=early.offer();
    if(e.next){
      assert.equal(i,65);
      w={operation:e.next.operation,revision:e.next.revision,qualifies};
      early.accept(w);
    }
    const offer=late.offer();
    assert.equal(!!offer.next,i===95);
    assert.deepEqual(offer.probabilities,i===64?[1]:i===95?[0,1]:[1,0]);
    if(i===95){
      assert.equal(offer.next.index,64);
      assert.equal(offer.alternatives.pass.choice,0);
      assert.equal(offer.alternatives.fail.choice,1);
      assert.throws(()=>late.admit(0));
      assert.throws(()=>late.accept({...w,revision:'bad'}));
      late.accept(w);
      late.accept({...w});
      assert.throws(()=>late.accept({...w,qualifies:!qualifies}));
    }else if(w)assert.throws(()=>late.accept(w));
    offer.first[0]=1;
    assert.equal(late.offer().first[0],0);
    const plan=late.admit(0),choice=plan.decision.choice;
    assert.equal(choice,early.admit(0).decision.choice);
    assert.equal(choice,Number(i===64||i===95&&!qualifies));
    assert.throws(()=>late.admit(0));
    const facts=[0,1].map(j=>({draw:grid/2,chosen:0,hit:i!==64||j!==0,
      inspected:j===choice?true:null}));
    const actual=late.settle(facts),target=early.settle(facts);
    if(i===95)assert.deepEqual(actual,target);
    facts[0].chosen=1;
    assert.throws(()=>late.settle(facts));
  }
  assert.throws(()=>late.offer());
}
console.log('Both answers preserved the early allocation through the last-day crossing.');
