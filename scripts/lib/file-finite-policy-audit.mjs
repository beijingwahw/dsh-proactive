// Independent bounded fixture scorer. Imports no production policy, model,
// learning, verifier or checkpoint implementation.
import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {auditFileActionReceipt} from './file-action-audit.mjs';
import {referenceFinitePlan} from './file-finite-reference.mjs';
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-10,`${a} != ${b}`);
const digest=x=>crypto.createHash('sha256').update(Buffer.from(x,'base64')).digest('hex');
const valid=x=>{try{const v=JSON.parse(Buffer.from(x,'base64'));return Object.keys(v).sort().join(',')==='revision,schema,unit,value'&&v.schema==='config.v1'&&v.unit==='ms'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&typeof v.value==='number'&&Number.isFinite(v.value)&&v.value>=0&&v.value<=1000;}catch{return false;}};
export function auditFileFinitePolicyFixture(state){
 const c=state.config,f=c.finiteEvidence,scopes=c.scopes,models=f.world.models,initial=models.map(m=>m.prior),ops=new Map(state.operations.records.map(o=>[o.id,o]));
 const definitionHash=crypto.createHash('sha256').update(JSON.stringify(f)).digest('hex');
 assert.equal(state.finiteEvidence.definitionHash,definitionHash);assert.deepEqual(state.finiteEvidence.model.world,f.world);
 assert.equal(f.version,'file-finite-policy.v1');assert.equal(state.records.length%2,0);assert.ok(['full','frozen','reset','static'].includes(c.mode));
 let weights=[...initial],spent=0,queries=0,goals=0,brier=0,queryBrier=0,logScore=0;const events=[],completed=[];
 const forecast=(context,base,queryScope=null,label=null)=>{
  const rows=models.flatMap((m,i)=>m.contexts[context].filter(r=>queryScope===null||r.query[scopes.indexOf(queryScope)]===label).map(r=>({r,i,p:base[i]*r.probability}))),mass=rows.reduce((n,x)=>n+x.p,0);
  assert.ok(mass>0);return {weights:models.map((_,i)=>rows.filter(x=>x.i===i).reduce((n,x)=>n+x.p,0)/mass),
   query:Object.fromEntries(scopes.map((s,i)=>[s,rows.reduce((n,x)=>n+x.p*Number(x.r.query[i]),0)/mass])),
   goal:Object.fromEntries(scopes.map((s,i)=>[s,rows.reduce((n,x)=>n+x.p*Number(x.r.goal[i]),0)/mass]))};
 };
 const compare=(a,b)=>{for(const field of ['query','goal'])for(const scope of scopes)near(a[field][scope],b[field][scope]);a.weights.forEach((x,i)=>near(x,b.weights[i]));};
 const operation=(r,information=false)=>{const id=information?r.information.operationId:r.operationId,op=ops.get(id);if(op){assert.deepEqual(op.identity,{tenantId:c.tenantId,instanceId:r.task.id,occurrence:information?'inspect-config-v1':'verify-valid-config-v1'});assert.equal(op.attempts.length,1);assert.ok(['tool-completed','effect-confirmed','goal-verified'].includes(op.state));}return op;};
 for(let i=0;i<state.records.length;i+=2){
  const q=state.records[i],g=state.records[i+1],receipt=q.decision.context.finiteEvidence,context=q.task.evidencePlan.context,base=c.mode==='reset'?initial:weights;
  assert.deepEqual({query:q.task,goal:g.task},f.pairs[i/2]);assert.deepEqual(g.task.evidenceFrom,{context,taskId:q.task.id});assert.ok(q.closure&&q.observationApplied&&!q.applied&&g.applied);
  assert.equal(receipt.modelCursor.events,events.length);weights.forEach((x,j)=>near(x,receipt.modelCursor.weights[j]));near(receipt.tariff.spent,spent);near(receipt.tariff.remaining,f.tariffBudget-spent);
  const input={contexts:f.pairs.slice(i/2,i/2+f.horizon).map(p=>p.query.evidencePlan.context),queryBudget:Math.min(c.informationBudget-queries,f.pairs.length-i/2,f.horizon),creditBudget:f.tariffBudget-spent,additionalCostPerPair:0,maxNodes:f.maxNodes};
  near(receipt.planInput.creditBudget,input.creditBudget);assert.deepEqual({...receipt.planInput,creditBudget:input.creditBudget},input);const original=forecast(context,base);compare(receipt.goalUnconditional,original);
  assert.equal(receipt.definitionHash,definitionHash);assert.ok(q.decision.policyVersion.includes('/file-finite-policy.v1/'+definitionHash));assert.equal(g.decision.policyVersion,q.decision.policyVersion);
  assert.deepEqual(q.decision.predictions,original.query);
  for(const s of scopes)for(const label of [false,true])compare(receipt.conditionals[s][String(label)],forecast(context,base,s,label));
  const world={...f.world,models:models.map((m,j)=>({...m,prior:base[j]}))},plan=referenceFinitePlan(world,input,c.mode);assert.equal(receipt.selected,plan.selected);assert.equal(q.information.decision.chosenModel,plan.selected);
  for(const [key,value]of Object.entries(plan.choices)){near(receipt.plan.choices[key].value,value.value);near(receipt.plan.choices[key].increment,value.value-plan.choices.none.value);}
  const queryKeys=['none',...scopes.map(s=>'inspect:'+s)];assert.deepEqual(q.information.decision.candidates,queryKeys);
  assert.deepEqual(q.information.decision.predictions,Object.fromEntries(queryKeys.map(k=>[k,k==='none'?0:original.query[k.slice(8)]])));
  assert.deepEqual(q.information.decision.behaviorProbabilities,Object.fromEntries(queryKeys.map(k=>[k,Number(k===plan.selected)])));
  const observation=q.information.observation;let queryScope=null,label=null;
  assert.equal(operation(q),undefined);assert.equal(q.verdict.goalAchieved,null);assert.equal(q.observation.artifact,null);
  if(plan.selected==='none'){assert.equal(operation(q,true),undefined);assert.equal(observation,undefined);assert.equal(q.information.attempts,0);}
  else{assert.ok(operation(q,true));assert.equal(q.information.attempts,1);assert.equal(observation.decisionId,q.information.decision.id);assert.equal(observation.operationId,q.information.operationId);
   queryScope=plan.selected.slice(8);assert.equal(observation.scope,queryScope);assert.equal(observation.bytes,q.observation.files[queryScope]);assert.equal(observation.digest,digest(observation.bytes));
   label=valid(observation.bytes);assert.equal(observation.qualifies,label);queries++;queryBrier+=(q.information.decision.predictions[plan.selected]-Number(label))**2;
  }
  const goal=forecast(context,base,queryScope,label),best=c.mode==='static'?scopes[0]:scopes.reduce((a,b)=>goal.goal[b]>goal.goal[a]?b:a);
  for(const d of [g.priorDecision,g.decision]){
   assert.deepEqual(d.predictions,goal.goal);auditFileActionReceipt(d,{stage:d===g.priorDecision?'prior':'action',best,entropy:c.actionEntropy});
   assert.equal(d.context.finiteSource.sourceDecisionId,q.information.decision.id);assert.deepEqual(d.context.finiteEvidence,receipt);
  }
  assert.deepEqual(q.information.decision.context.finiteEvidence,receipt);assert.ok(operation(g));assert.equal(operation(g,true),undefined);
  for(const r of [q,g]){assert.ok(r.observation.at>=r.task.windowEnd&&r.observation.at<=r.task.deadlineAt);for(const s of scopes)assert.notEqual(digest(r.baseline[s]),digest(r.observation.files[s]));}
  const a=JSON.parse(g.observation.artifact),selected=g.decision.chosenModel;
  assert.deepEqual(a,{version:'valid-config-change.v1',taskId:g.task.id,decisionId:g.decision.id,operationId:g.operationId,scope:selected,digest:digest(g.observation.files[selected])});
  const achieved=valid(g.observation.files[selected]);assert.equal(g.verdict.goalAchieved,achieved);assert.equal(g.verdict.conditionalEligible,true);goals+=Number(achieved);brier+=(g.decision.predictions[selected]-Number(achieved))**2;
  const qcost=.7+(queryScope===null?0:.4),gcost=1.7+(achieved?0:.5);near(q.verdict.costs.total,qcost);near(g.verdict.costs.total,gcost);near(q.verdict.netValue,-qcost);near(g.verdict.netValue,10*Number(achieved)-gcost);spent+=qcost+gcost;
  const event={id:g.decision.id+'/finite-pair',context,phase:g.task.phase,at:g.observation.at,sourceDecisionId:q.information.decision.id,targetDecisionId:g.decision.id,
   query:{scope:queryScope,label,behaviorProbability:1},goal:{scope:selected,outcome:achieved,behaviorProbability:g.decision.behaviorProbabilities[selected]}};events.push(event);
  completed.push({sourceDecisionId:event.sourceDecisionId,targetDecisionId:event.targetDecisionId,tariff:q.verdict.costs.total+g.verdict.costs.total,modelEventId:event.id,exclusion:null});
  const likelihood=models.map(m=>m.contexts[context].filter(r=>(queryScope===null||r.query[scopes.indexOf(queryScope)]===label)&&r.goal[scopes.indexOf(selected)]===achieved).reduce((n,r)=>n+r.probability,0)),unnormalized=base.map((w,j)=>w*likelihood[j]),mass=unnormalized.reduce((a,b)=>a+b,0);
  assert.ok(mass>0);logScore+=Math.log(mass);if(!['frozen','static'].includes(c.mode))weights=unnormalized.map(w=>w/mass);
 }
 const model=state.finiteEvidence.model;assert.deepEqual(model.events,events);assert.deepEqual(state.finiteEvidence.completed,completed);weights.forEach((w,i)=>near(w,model.weights[i]));near(model.logPredictiveProbability,logScore);near(state.finiteEvidence.tariffSpent,spent);assert.equal(state.finiteEvidence.unavailable,null);
 return {pairs:events.length,goals,queries,tariffCost:spent,tariffNet:10*goals-spent,originalGoalBrier:brier/events.length,originalQueryBrier:queries?queryBrier/queries:null,
  independentlyScoredOriginalForecasts:true,independentPlanningAndModelReplay:true,actualProcessCostsIncluded:false,randomizedPerformanceEvidence:false,policyValueIdentifiable:false,confidenceInterval:null};
}
