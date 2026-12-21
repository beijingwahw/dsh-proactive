import assert from 'node:assert/strict';
import {ScopeWindowModel} from '../src/scope-window.ts';
import {chooseFileInformation,conditionFileInspection} from '../src/runtime/file-information-policy.ts';
const results=[];
for(const opposite of [false,true]){
  const model=new ScopeWindowModel(),scopes=['a','b'];
  for(let i=0;i<27;i++){
    const a=i%2===0;
    const changes=i===24?{a:true}:i===25?{b:false}:{a,b:opposite?!a:a};
    model.observe({id:'w'+i,context:'c',windowStart:i*1000,windowEnd:(i+1)*1000,observedAt:(i+1)*1000,changes});
  }
  const w=model.forecast('c',scopes,1000,26000,'joint-pair.v1');
  assert.deepEqual(w.joint.counts,opposite?[0,12,12,0]:[12,0,0,12]);
  assert.deepEqual(w.predictions,{a:.5,b:.5});assert.equal(w.joint.windowIds.length,24);
  const no=chooseFileInformation(w.predictions,'value',.4,undefined,'epsilon-uniform-48.v1',undefined,w.joint);
  const posterior=conditionFileInspection(w.predictions,'a',true,w.joint);
  const expected=opposite?.5/13:12.5/13;
  assert.ok(Math.abs(posterior.b-expected)<1e-12);
  assert.equal(no.selected==='none', !opposite);
  const analytic=10.5*(.5*.9*(opposite?12.5/13:.5/13))-.4;
  assert.ok(Math.abs(no.predictedGain['inspect:a']-analytic)<1e-12);
  const restored=new ScopeWindowModel();restored.deserialize(model.serialize());
  assert.deepEqual(restored.forecast('c',scopes,1000,26000,'joint-pair.v1'),w);
  results.push({opposite,expected,analytic,selected:no.selected});
}
console.log(JSON.stringify(results));
