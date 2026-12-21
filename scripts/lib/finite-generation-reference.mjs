// Independent Bayes arithmetic from selected raw evidence. No production model,
// event builder, verdict, stored model weights, or hidden unselected labels.
import assert from 'node:assert/strict';
export function relativeClose(actual,expected){
  assert.ok(Number.isFinite(actual)&&Number.isFinite(expected));
  assert.ok(Math.abs(actual-expected)<=Math.max(Math.abs(actual),Math.abs(expected))*1e-11+Number.MIN_VALUE,`${actual} != ${expected}`);
}
function valid(bytes){
  const data=Buffer.from(bytes,'base64');assert.equal(data.toString('base64'),bytes);
  let v;try{v=JSON.parse(data.toString());}catch{return false;}
  return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')==='revision,schema,unit,value'
    &&v.schema==='config.v1'&&v.unit==='ms'&&Number.isSafeInteger(v.revision)&&v.revision>=0
    &&typeof v.value==='number'&&Number.isFinite(v.value)&&v.value>=0&&v.value<=1000;
}
function probability(d){const p=d.behaviorProbabilities;
  assert.ok(p&&Object.keys(p).length===d.candidates.length&&d.candidates.every(k=>typeof p[k]==='number'&&p[k]>=0&&p[k]<=1&&Number.isSafeInteger(p[k]*2**48)),'original probability required');
  assert.ok(Math.abs(Object.values(p).reduce((a,b)=>a+b,0)-1)<1e-12&&p[d.chosenModel]>0);return p[d.chosenModel];
}
export function referenceGeneration(state,priors=state.config.finiteEvidence.world.models.map(m=>m.prior)){
  const world=state.config.finiteEvidence.world,scopes=world.scopes;
  assert.ok(state.records.length>0&&state.records.length%2===0);
  assert.equal(priors.length,world.models.length);let weights=[...priors],logLikelihood=0;const events=[],forecasts=[];
  for(let i=0;i<state.records.length;i+=2){
    const q=state.records[i],g=state.records[i+1],info=q.information;
    assert.equal(q.task.evidencePlan.target.id,g.task.id);assert.equal(g.task.evidenceFrom.taskId,q.task.id);
    const context=q.task.evidencePlan.context,qi=info.decision.chosenModel==='none'?-1:scopes.indexOf(info.observation.scope),gi=scopes.indexOf(g.decision.chosenModel);
    assert.ok(gi>=0);const label=qi<0?null:valid(info.observation.bytes);
    if(qi>=0){assert.equal(info.decision.chosenModel,'inspect:'+scopes[qi]);assert.equal(info.observation.bytes,q.observation.files[scopes[qi]]);}
    const bytes=g.observation.files[scopes[gi]];assert.notEqual(bytes,g.baseline[scopes[gi]]);
    const outcome=valid(bytes),selectedRows=world.models.map(m=>m.contexts[context].filter(r=>qi<0||r.query[qi]===label));
    const queryMass=selectedRows.reduce((n,rows,j)=>n+weights[j]*rows.reduce((s,r)=>s+r.probability,0),0);assert.ok(queryMass>0);
    const predictions=Object.fromEntries(scopes.map((s,k)=>[s,selectedRows.reduce((n,rows,j)=>n+weights[j]*rows.reduce((v,r)=>v+r.probability*Number(r.goal[k]),0),0)/queryMass]));
    forecasts.push({taskId:g.task.id,weights:[...weights],predictions});
    const numerators=selectedRows.map((rows,j)=>weights[j]*rows.filter(r=>r.goal[gi]===outcome).reduce((n,r)=>n+r.probability,0));
    const normalizer=numerators.reduce((a,b)=>a+b,0);assert.ok(normalizer>0);logLikelihood+=Math.log(normalizer);weights=numerators.map(n=>n/normalizer);
    events.push({id:g.decision.id+'/finite-pair',context,phase:g.task.phase,at:g.observation.at,
      sourceDecisionId:info.decision.id,targetDecisionId:g.decision.id,
      query:{scope:qi<0?null:scopes[qi],label,behaviorProbability:probability(info.decision)},
      goal:{scope:scopes[gi],outcome,behaviorProbability:probability(g.decision)}});
  }
  return {weights,logLikelihood,events,forecasts};
}
