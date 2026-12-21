// Independent semantic audit of the fixed file-domain ablation. No model imports.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
const close=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-9,`${a} != ${b}`);
export function auditFileFeedback(state){
 const c=state.config;if(c.mode!=='shuffled')return {applicable:false};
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
  const offset=1+(Math.floor(r.task.windowStart/1000)%(c.scopes.length-1));
  for(const [scope,value]of labels){const other=c.scopes[(c.scopes.indexOf(scope)+offset)%c.scopes.length],source=training||observed?scope:other,target=training?scope:observed?other:scope,success=training||observed?value:acceptance(source),at=r.observation.at;
   if(training)sourceLabels++;else exposures.push({index,source,target,success,sourceAcquired:labels.has(source)});
   const decisionId=prior.id+'/conditional-goal/'+target;expected.push({taskId:'decision:'+decisionId,decisionId,forecastP:prior.context.conditionalPredictions[target],success,at,taskContext:'file-goal-given-change',source:'direct',evidenceKind:training?(scope===r.decision.chosenModel?'verified-goal':'verified-observation'):'synthetic-feedback',contributors:[{agentId:'model:'+target,success,tokens:0}]});
   const a=arms.get(target)??{weightedSuccesses:.5,weightedFailures:.5,lastDecayedAt:at,count:0},decay=2**(-(at-a.lastDecayedAt)/(30*86400000));a.weightedSuccesses=a.weightedSuccesses*decay+Number(success);a.weightedFailures=a.weightedFailures*decay+Number(!success);a.lastDecayedAt=at;a.count++;arms.set(target,a);
  }
 }
 const events=state.learner.plasticity.events.map(({hash,...event})=>event);assert.deepEqual(events,expected.slice(-10));
 assert.equal(state.learner.plasticity.received.length,expected.length);
 const actual=new Map(state.learner.plasticity.learner.arms);assert.equal(actual.size,arms.size);
 for(const [scope,a]of arms){const x=actual.get('model:'+scope);close(x.evidence.weightedSuccesses,a.weightedSuccesses);close(x.evidence.weightedFailures,a.weightedFailures);assert.equal(x.evidence.lastDecayedAt,a.lastDecayedAt);assert.equal(x.tokensN,a.count);assert.equal(x.tokensMean,0);assert.equal(x.costN,0);assert.equal(x.availabilityIncidents,0);}
 return {applicable:true,version:c.feedbackAblation??'legacy-oracle-scope-rotation',matchedInformationControl:observed,syntheticLabels:expected.length-sourceLabels,...(state.skill?{sourceLabels}:{}),unacquiredLabelReads:exposures.filter(x=>!x.sourceAcquired).length,exposures,policyBenefitClaimed:false};
}
