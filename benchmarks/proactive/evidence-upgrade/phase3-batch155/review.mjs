import {InspectionReview} from '../../../../src/runtime/file-inspection-review.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=k=>JSON.parse(readFileSync(new URL(k+'.json',import.meta.url)));
const spec=read('request');
const result={};
for(const method of ['width','arrival']){
  const engine=new InspectionReview(spec,192,method);
  const path=[engine.status()];
  // The analyzer sees the detached result only for the requested operation.
  const lookup=read('receipts');
  while(engine.status().next){
    const status=engine.status();
    const w=lookup[status.next.operation];
    assert.throws(()=>engine.accept({...w,qualifies:null}));
    assert.throws(()=>engine.accept({...w,revision:'f'.repeat(64)}));
    assert.throws(()=>engine.accept({...w,operation:'op1.'+'f'.repeat(64)}));
    assert.deepEqual(engine.status(),status);
    const after=engine.accept(w);
    assert.deepEqual(engine.accept(w),after);
    assert.throws(()=>engine.accept({...w,qualifies:!w.qualifies}));
    path.push(after);
  }
  const limit=new InspectionReview(spec,0,method);
  assert.equal(limit.status().reason,'budget');
  assert.throws(()=>limit.accept(lookup[path[0].next.operation]));
  console.log(method,path.map(x=>[x.lower,x.upper]));
  result[method]=path;
}
const d=spec.direct[0];
assert.throws(()=>new InspectionReview({...spec,direct:[...spec.direct,d]},2));
assert.throws(()=>new InspectionReview({...spec,terms:[...spec.terms,spec.terms[0]]},2));
assert.throws(()=>new InspectionReview({...spec,direct:[...spec.direct,
  {...d,operation:'op1.'+'e'.repeat(64),qualifies:!d.qualifies}]},2));
assert.equal(new InspectionReview({...spec,available:[]},192).status().reason,'missing');
// Shared unknowns with opposite signs must cancel, even without a witness.
const t=spec.terms[0];
const tiny={...spec,terms:[t,{...t,event:'f'.repeat(64),sign:-t.sign}],direct:[],available:[]};
assert.equal(new InspectionReview(tiny,0).status().reason,'equal');
assert.equal(new InspectionReview({...tiny,maskReads:191},0).status().reason,'negative');
if(process.argv[2]==='--record')writeFileSync(new URL('certificate.json',import.meta.url),JSON.stringify(result),{flag:'wx'});
else assert.deepEqual(read('certificate'),result);
