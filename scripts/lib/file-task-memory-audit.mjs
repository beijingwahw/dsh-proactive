// Independent reconstruction from acquired raw bytes, without learner imports.
import assert from 'node:assert/strict';import crypto from 'node:crypto';
const close=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-9,`${a} != ${b}`);
const hash=x=>crypto.createHash('sha256').update(Buffer.from(x,'base64')).digest('hex');
const accepts=x=>{try{const v=JSON.parse(Buffer.from(x,'base64'));return v&&Object.keys(v).sort().join(',')==='revision,schema,unit,value'&&v.schema==='config.v1'&&v.unit==='ms'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&typeof v.value==='number'&&Number.isFinite(v.value)&&v.value>=0&&v.value<=1000;}catch{return false;}};
export function auditFileTaskMemory(state){
 const c=state.config,contract=c.conditionalMemory;if(!contract)return {applicable:false};
 assert.deepEqual(Object.keys(contract).sort(),['halfLifeTasks','version']);assert.equal(contract.version,'discounted-task-evidence.v1');assert.ok(Number.isSafeInteger(contract.halfLifeTasks)&&contract.halfLifeTasks>=1&&contract.halfLifeTasks<=128);
 const empty=()=>({...contract,tick:0,taskAt:null,arms:Object.fromEntries(c.scopes.map(s=>[s,{successes:0,failures:0}])),observed:{}});let memory=empty(),acquired=0,updates=0,decisions=0,omittedQueryLabels=0;
 const compare=actual=>{assert.deepEqual(Object.keys(actual).sort(),Object.keys(memory).sort());assert.deepEqual({...actual,arms:null},{...memory,arms:null});assert.deepEqual(Object.keys(actual.arms),c.scopes);for(const s of c.scopes){assert.deepEqual(Object.keys(actual.arms[s]).sort(),['failures','successes']);for(const k of ['successes','failures'])close(actual.arms[s][k],memory.arms[s][k]);}};
 if(state.skill)assert.deepEqual(state.skill.source.config.conditionalMemory,contract);
 for(const r of [...(state.skill?.source.records??[]),...state.records]){
  const training=r.task.phase==='train',mode=training?'full':c.mode,prior=r.priorDecision??r.decision;assert.ok(r.applied);assert.deepEqual(prior.context.conditionalMemory,contract);assert.ok(prior.policyVersion.includes(`${contract.version}/half-life.${contract.halfLifeTasks}`));
  if(mode==='reset')memory=empty();
  if(!['frozen','static'].includes(mode)){memory.tick++;memory.taskAt=r.task.windowStart;memory.observed={};const factor=2**(-1/contract.halfLifeTasks);for(const a of Object.values(memory.arms)){a.successes*=factor;a.failures*=factor;}}
  compare(prior.context.conditionalEvidence);decisions++;
  const labels=new Map(),q=r.information?.observation,selected=r.decision.chosenModel,changed=s=>r.baseline[s]!==r.observation.files[s];
  assert.deepEqual(JSON.parse(r.observation.artifact),{version:'valid-config-change.v1',taskId:r.task.id,decisionId:r.decision.id,operationId:r.operationId,scope:selected,digest:hash(r.observation.files[selected])});
  const eligible=changed(selected)&&r.observation.at<=r.task.deadlineAt;assert.equal(r.verdict.conditionalEligible,eligible);assert.equal(r.verdict.goalAchieved,eligible&&accepts(r.observation.files[selected]));
  if(q&&q.at<=r.task.deadlineAt&&r.observation.at<=r.task.deadlineAt&&q.bytes===r.observation.files[q.scope]&&changed(q.scope))labels.set(q.scope,accepts(q.bytes));
  if(eligible)labels.set(selected,accepts(r.observation.files[selected]));acquired+=labels.size;
  if(!training&&c.informationLearning!==undefined){assert.equal(c.informationLearning,'action-only-feedback.v1');assert.equal(c.mode,'full');assert.equal(prior.context.informationLearning,c.informationLearning);for(const scope of labels.keys())if(scope!==selected){labels.delete(scope);omittedQueryLabels++;}}
  if(['frozen','static'].includes(mode))continue;
  const offset=1+(Math.floor(r.task.windowStart/1000)%(c.scopes.length-1));
  for(const [scope,success]of labels){if(mode==='shuffled')assert.equal(c.feedbackAblation,'observed-scope-permutation.v1');const target=mode==='shuffled'?c.scopes[(c.scopes.indexOf(scope)+offset)%c.scopes.length]:scope;memory.arms[target][success?'successes':'failures']++;memory.observed[target]=success;updates++;}
 }
 compare(state.learner.conditionalMemory);
 return {applicable:true,contract,decisions,acquiredLabels:acquired,updates,...(c.informationLearning?{omittedQueryLabels}:{}),finalTick:memory.tick,weightsVerified:true,posteriorBeforeCalibration:Object.fromEntries(c.scopes.map(s=>[s,(1+memory.arms[s].successes)/(2+memory.arms[s].successes+memory.arms[s].failures)])),policyBenefitClaimed:false};
}
