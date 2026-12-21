// Independent semantic audit of the fixed file-domain ablation. No model imports.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
const close=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-9,`${a} != ${b}`);
export function auditFileFeedback(state){
 const c=state.config,actionOnly=c.informationLearning==='action-only-feedback.v1';if(c.mode!=='shuffled'&&!actionOnly)return {applicable:false};if(actionOnly)assert.equal(c.mode,'full');
 const observed=c.feedbackAblation==='observed-scope-permutation.v1';assert.ok(c.feedbackAblation===undefined||observed);
 const expected=[],exposures=[],arms=new Map();let sourceLabels=0;
 for(const [index,r] of [...(state.skill?.source.records??[]),...state.records].entries()){
  const training=r.task.phase==='train';assert.ok(training||r.task.phase==='eval');assert.ok(r.applied);const prior=r.priorDecision??r.decision,labels=new Map(),q=r.information?.observation;
  const changed=s=>r.observation.files[s]!==r.baseline[s];
  const acceptance=s=>{const x=JSON.parse(Buffer.from(r.observation.files[s],'base64'));assert.equal(x.schema,'config.v1');return x.value>=0&&x.value<=1000;};
  if(q&&q.at<=r.task.deadlineAt&&r.observation.at<=r.task.deadlineAt&&q.bytes===r.observation.files[q.scope]&&changed(q.scope))labels.set(q.scope,acceptance(q.scope));
  const artifact=JSON.parse(r.observation.artifact),selected=r.decision.chosenModel;
  assert.deepEqual(artifact,{version:'valid-config-change.v1',taskId:r.task.id,decisionId:r.decision.id,operationId:r.operationId,scope:selected,digest:crypto.createHash('sha256').update(Buffer.from(r.observation.files[selected],'base64')).digest('hex')});
  const eligible=changed(selected)&&r.observation.at<=r.task.deadlineAt;
  assert.equal(r.verdict.conditionalEligible,eligible,'conditional eligibility must follow actual bound artifact and revision');
  assert.equal(r.verdict.goalAchieved,eligible&&acceptance(selected));
  if(eligible)labels.set(selected,acceptance(selected));
  if(actionOnly&&!training)for(const scope of labels.keys())if(scope!==selected||!eligible)labels.delete(scope);
  const offset=1+(Math.floor(r.task.windowStart/1000)%(c.scopes.length-1));
  for(const [scope,value]of labels){const other=c.scopes[(c.scopes.indexOf(scope)+offset)%c.scopes.length],source=training||observed||actionOnly?scope:other,target=training||actionOnly?scope:observed?other:scope,success=training||observed||actionOnly?value:acceptance(source),at=r.observation.at;
   if(training)sourceLabels++;else exposures.push({index,source,target,success,sourceAcquired:labels.has(source)});
   const decisionId=prior.id+'/conditional-goal/'+target;expected.push({taskId:'decision:'+decisionId,decisionId,forecastP:prior.context.conditionalPredictions[target],success,at,taskContext:'file-goal-given-change',source:'direct',evidenceKind:training||actionOnly?(scope===r.decision.chosenModel?'verified-goal':'verified-observation'):'synthetic-feedback',contributors:[{agentId:'model:'+target,success,tokens:0}]});
   const a=arms.get(target)??{weightedSuccesses:.5,weightedFailures:.5,lastDecayedAt:at,count:0},decay=2**(-(at-a.lastDecayedAt)/(30*86400000));a.weightedSuccesses=a.weightedSuccesses*decay+Number(success);a.weightedFailures=a.weightedFailures*decay+Number(!success);a.lastDecayedAt=at;a.count++;arms.set(target,a);
  }
 }
 const events=state.learner.plasticity.events.map(({hash,...event})=>event);assert.deepEqual(events,expected.slice(-10));
 assert.equal(state.learner.plasticity.received.length,expected.length);
 const actual=new Map(state.learner.plasticity.learner.arms);assert.equal(actual.size,arms.size);
 for(const [scope,a]of arms){const x=actual.get('model:'+scope);close(x.evidence.weightedSuccesses,a.weightedSuccesses);close(x.evidence.weightedFailures,a.weightedFailures);assert.equal(x.evidence.lastDecayedAt,a.lastDecayedAt);assert.equal(x.tokensN,a.count);assert.equal(x.tokensMean,0);assert.equal(x.costN,0);assert.equal(x.availabilityIncidents,0);}
 if(actionOnly){
  const cal=state.learner.plasticity.learner.calibrator,pairs=expected.map(e=>({p:e.forecastP,y:Number(e.success)}));assert.equal(cal.version,1);assert.equal(cal.strategy,'platt');assert.equal(cal.platt.lr,.05);assert.equal(cal.platt.steps,pairs.length);assert.deepEqual(cal.iso.history,pairs.slice(-300));assert.equal(cal.iso.window,300);assert.equal(cal.iso.minPoints,30);assert.equal(cal.detector.total,pairs.length);assert.equal(cal.detector.bins,10);
  let a=1,b=0;const counts=Array(10).fill(0),sumP=Array(10).fill(0),sumY=Array(10).fill(0);
  for(const {p,y}of pairs){const clipped=Math.max(1e-6,Math.min(1-1e-6,p)),z=Math.log(clipped/(1-clipped)),err=1/(1+Math.exp(-(a*z+b)))-y;a-=.05*err*z;b-=.05*err;const k=Math.min(9,Math.floor(p*10));counts[k]++;sumP[k]+=p;sumY[k]+=y;}
  close(cal.platt.a,a);close(cal.platt.b,b);assert.deepEqual(cal.detector.counts,counts);assert.deepEqual(cal.detector.sumP,sumP);assert.deepEqual(cal.detector.sumY,sumY);assert.deepEqual(state.learner.plasticity.received.map(x=>x[0]),expected.map(x=>x.taskId));
  return {applicable:true,version:c.informationLearning,learnedLabels:expected.length,evaluationLabels:expected.length-sourceLabels,sourceLabels,calibrationInputsVerified:true,costProfilesVerified:true,policyBenefitClaimed:false};
 }
 return {applicable:true,version:c.feedbackAblation??'legacy-oracle-scope-rotation',matchedInformationControl:observed,syntheticLabels:expected.length-sourceLabels,...(state.skill?{sourceLabels}:{}),unacquiredLabelReads:exposures.filter(x=>!x.sourceAcquired).length,exposures,policyBenefitClaimed:false};
}
