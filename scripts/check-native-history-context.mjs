import assert from 'node:assert/strict';
import {ScopeWindowModel} from '../src/scope-window.ts';
import {chooseFileInformation,conditionFileInspection} from '../src/runtime/file-information-policy.ts';

const world=new ScopeWindowModel(),scopes=['root','secondary'],cells=[0,0,0,2,1,2,1,0];
const context='file-task/1000', group=x=>x===null?'unavailable':x?'active':'quiet';
const signal=active=>({taskId:'previous',decisionId:'previous-action',observedAt:32000,active});
for(let i=0;i<33;i++){
  const c=cells[i%8],old=i===0?null:cells[(i-1)%8];
  world.observe({id:'w'+i,context:context+'/'+group(old),windowStart:1000*i,windowEnd:1000*(i+1),
    observedAt:1000*(i+1),changes:{root:!!(c&2),secondary:!!(c&1)}});
}
const scores=[];
for(const active of [false,true]){
  const f=world.forecast(context,scopes,1000,32000,'lagged-pair.v1',signal(active));
  const j=f.joint;
  assert.deepEqual(j.counts,[16,8,8,0]);
  assert.deepEqual(j.contextCounts,active?[4,8,4,0]:[11,0,4,0]);
  // Four-outcome Dirichlet-half likelihoods, computed separately by factorial products.
  const mass=counts=>counts.reduce((a,n)=>a*Array.from({length:n},(_,k)=>k+.5).reduce((x,y)=>x*y,1),1)/
    Array.from({length:counts.reduce((a,b)=>a+b)},(_,i)=>2+i).reduce((x,y)=>x*y,1);
  const split=mass([11,0,4,0])*mass([4,8,4,0])*mass([1,0,0,0]);
  const w=split/(split+mass(j.counts));
  assert.ok(Math.abs(w-j.contextWeight)<1e-12);
  const info=chooseFileInformation(f.predictions,'value',.4,undefined,'epsilon-uniform-48.v1',undefined,j);
  assert.equal(info.selected==='none',!active);
  const p=conditionFileInspection(f.predictions,'root',false,j);
  assert.ok(Math.abs(p.secondary-j.probabilities[1]/(j.probabilities[1]+j.probabilities[0]))<1e-12);
  assert.equal(j.windowIds.at(-1),'w31');
  const restored=new ScopeWindowModel();
  restored.deserialize(world.serialize());
  assert.deepEqual(restored.forecast(context,scopes,1000,32000,'lagged-pair.v1',signal(active)),f);
  scores.push({active,contextWeight:w,selected:info.selected,predictions:f.predictions});
}
assert.throws(()=>world.forecast(context,scopes,1000,31999,'lagged-pair.v1',signal(true)));
assert.throws(()=>world.forecast(context,scopes,1000,32000,'lagged-pair.v1',{...signal(true),currentGoal:true}));
const noHistory=world.forecast(context,scopes,1000,0,'lagged-pair.v1',null);
assert.deepEqual(noHistory.joint.probabilities,[.25,.25,.25,.25]);
assert.equal(noHistory.joint.source,null);
console.log(JSON.stringify({kind:'synthetic-mechanism',scores}));
