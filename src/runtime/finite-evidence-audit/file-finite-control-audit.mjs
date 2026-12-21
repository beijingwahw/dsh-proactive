// Independent bounded fixture scorer. Imports no production policy, model,
// learning, verifier or checkpoint implementation.
import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {auditFileActionReceipt} from './file-action-audit.mjs';
import {referenceFinitePlan,referenceMarginals,referenceRetrieved} from './file-finite-reference.mjs';
import {auditFileProcessCostProfile} from './file-process-cost-audit.mjs';
import {auditFileInspectionCache} from './file-inspection-cache-audit.mjs';
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-10,`${a} != ${b}`);
const digest=x=>crypto.createHash('sha256').update(Buffer.from(x,'base64')).digest('hex');
const valid=x=>{try{const v=JSON.parse(Buffer.from(x,'base64'));return Object.keys(v).sort().join(',')==='revision,schema,unit,value'&&v.schema==='config.v1'&&v.unit==='ms'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&typeof v.value==='number'&&Number.isFinite(v.value)&&v.value>=0&&v.value<=1000;}catch{return false;}};
export function auditFileFiniteControlState(state){
 const inspectionCache=auditFileInspectionCache(state);
 const c=state.config,f=c.finiteEvidence,scopes=c.scopes,models=f.world.models,initial=models.map(m=>m.prior),ops=new Map(state.operations.records.map(o=>[o.id,o]));
 const definitionHash=crypto.createHash('sha256').update(JSON.stringify(f)).digest('hex');
 assert.equal(state.finiteEvidence.definitionHash,definitionHash);assert.deepEqual(state.finiteEvidence.model.world,f.world);
 assert.ok(['file-finite-policy.v2','file-finite-policy.v3','file-finite-policy.v4','file-finite-policy.v5','file-finite-policy.v6'].includes(f.version));assert.equal(state.records.length%2,0);assert.ok(['full','frozen','reset','static','shuffled'].includes(c.mode));
 const v6=f.version==='file-finite-policy.v6',v5=v6||f.version==='file-finite-policy.v5',v4=v5||f.version==='file-finite-policy.v4',guarded=v4||f.version==='file-finite-policy.v3',claims=[],diagnosticOps=[];
 if(v4){assert.deepEqual(Object.keys(f.diagnostic).sort(),['maxCost','maxQueries','version']);assert.equal(f.diagnostic.version,'bounded-value-probe.v1');assert.ok(Number.isSafeInteger(f.diagnostic.maxQueries)&&f.diagnostic.maxQueries>=0&&f.diagnostic.maxQueries<=64&&Number.isFinite(f.diagnostic.maxCost)&&f.diagnostic.maxCost>=0&&f.diagnostic.maxCost<=25.6);}
 if(guarded){assert.deepEqual(Object.keys(f.forecastGuard).sort(),['alpha','bet','version']);assert.equal(f.forecastGuard.version,'conditional-goal-claim.v1');assert.ok(f.forecastGuard.alpha>0&&f.forecastGuard.alpha<1&&f.forecastGuard.bet>0&&f.forecastGuard.bet<1);}
 const guardConfig=guarded?{familyId:crypto.createHash('sha256').update(JSON.stringify(['file-finite-forecast-guard.v1',c.tenantId,definitionHash,c.mode])).digest('hex'),alpha:f.forecastGuard.alpha,bet:f.forecastGuard.bet,maxEvents:64}:null;
 // Independent numerical reconstruction. No production monitor import and no
 // use of the agent's reported rejection or derived goal label.
 const guardSummary=()=>{let log=0,max=0,rejectedAt=null;for(const [i,e]of claims.entries()){log+=Math.log(1+guardConfig.bet*(e.receipt.forecast-Number(e.result.outcome)));max=Math.max(max,log);if(rejectedAt===null&&log>=-Math.log(guardConfig.alpha))rejectedAt=i+1;}
  const value=Math.exp(log),representation=value===0?'underflow':Number.isFinite(value)?'finite':'overflow';
  return {familyId:guardConfig.familyId,alpha:guardConfig.alpha,bet:guardConfig.bet,scope:'conditional-source-forecast-claim',status:rejectedAt===null?'not-rejected':'rejected',logEValue:log,eValue:representation==='finite'?value:null,eValueRepresentation:representation,maxLogEValue:max,resolved:claims.length,excluded:0,pending:0,missing:0,rejectedAt,sourceClaimSupported:rejectedAt===null?null:false,policyAdvantageIdentifiable:false,lifetimeScope:'one-persisted-family'};};
 const compareGuard=(actual,expected)=>{const x={...actual},y={...expected};for(const k of ['logEValue','eValue','maxLogEValue']){if(y[k]===null)assert.equal(x[k],null);else assert.ok(Number.isFinite(x[k])&&Math.abs(x[k]-y[k])<=1e-10*Math.max(1,Math.abs(y[k])));delete x[k];delete y[k];}assert.deepEqual(x,y);};
 let weights=[...initial],spent=0,queries=0,goals=0,brier=0,queryBrier=0,logScore=0;const events=[],completed=[],feedback=[],details=[];
 const forecast=(context,base,queryScope=null,label=null)=>{
  const rows=models.flatMap((m,i)=>m.contexts[context].filter(r=>queryScope===null||r.query[scopes.indexOf(queryScope)]===label).map(r=>({r,i,p:base[i]*r.probability}))),mass=rows.reduce((n,x)=>n+x.p,0);
  assert.ok(mass>0);return {weights:models.map((_,i)=>rows.filter(x=>x.i===i).reduce((n,x)=>n+x.p,0)/mass),
   query:Object.fromEntries(scopes.map((s,i)=>[s,rows.reduce((n,x)=>n+x.p*Number(x.r.query[i]),0)/mass])),
   goal:Object.fromEntries(scopes.map((s,i)=>[s,rows.reduce((n,x)=>n+x.p*Number(x.r.goal[i]),0)/mass]))};
 };
 const compare=(a,b)=>{for(const field of ['query','goal'])for(const scope of scopes)near(a[field][scope],b[field][scope]);a.weights.forEach((x,i)=>near(x,b.weights[i]));};
 const operation=(r,information=false)=>{const id=information?r.information.operationId:r.operationId,op=ops.get(id);if(op){assert.deepEqual(op.identity,{tenantId:c.tenantId,instanceId:r.task.id,occurrence:information?'inspect-config-v1':'verify-valid-config-v1'});assert.equal(op.attempts.length,1);assert.ok(['tool-completed','effect-confirmed','goal-verified'].includes(op.state));}return op;};
 for(let i=0;i<state.records.length;i+=2){
  const q=state.records[i],g=state.records[i+1],receipt=q.decision.context.finiteEvidence,context=q.task.evidencePlan.context,phase=q.task.phase,mode=phase==='train'?'full':c.mode;
  const temporal=f.world.temporal,transitionModel=f.world.transition;
  const retrieved=(transitionModel??temporal)?.estimator==='last-pair'?referenceRetrieved(f.world,context,mode,events,feedback):null;
  const base=retrieved?.weights??(mode==='reset'?initial:weights);
  if(temporal)assert.deepEqual(receipt.plan.temporal,temporal);
  if(retrieved)assert.equal(receipt.plan.retrievedEventId,retrieved.id);
  if(transitionModel){
   const switching=f.world.version==='file-finite-evidence-world.v5';
   const groups={regimeBelief:switching?transitionModel.families:undefined,
    familyBelief:switching?transitionModel.persistentFamilies:transitionModel.families};
   for(const [key,labels] of Object.entries(groups)){
    assert.equal(Object.hasOwn(receipt.plan,key),labels!==undefined);
    if(!labels)continue;
    const belief=receipt.plan[key];
    assert.deepEqual(Object.keys(belief).sort(),[...new Set(labels)].sort());
    for(const label of new Set(labels)){
     const indices=Array.from(labels.keys()).filter(i=>labels[i]===label);
     near(belief[label],indices.reduce((n,i)=>n+base[i],0));
     assert.equal(belief[label],indices.reduce((n,i)=>n+receipt.plan.weights[i],0));
    }
   }
  }
  const priorGuard=guarded?guardSummary():null,rejected=priorGuard?.status==='rejected';let blocked=rejected;
  if(guarded){assert.equal(receipt.version,v6?'file-finite-policy-receipt.v6':v5?'file-finite-policy-receipt.v5':v4?'file-finite-policy-receipt.v4':'file-finite-policy-receipt.v3');compareGuard(receipt.forecastGuard,priorGuard);}
  else assert.equal(receipt.forecastGuard,undefined);
  assert.deepEqual({query:q.task,goal:g.task},f.pairs[i/2]);assert.deepEqual(g.task.evidenceFrom,{context,taskId:q.task.id});assert.ok(q.closure&&q.observationApplied&&!q.applied&&g.applied);
  assert.equal(receipt.modelCursor.events,events.length);weights.forEach((x,j)=>near(x,receipt.modelCursor.weights[j]));near(receipt.tariff.spent,spent);near(receipt.tariff.remaining,f.tariffBudget-spent);
  const future=f.pairs.slice(i/2,i/2+f.horizon).filter(p=>p.query.phase===phase),control=phase==='train'?'value':f.queryControl;
  assert.equal(receipt.queryControl,control);assert.equal(receipt.phase,phase);
  const allowance=v4?{version:'finite-diagnostic-allowance.v1',maxQueries:f.diagnostic.maxQueries,maxCost:f.diagnostic.maxCost,
   spentQueries:diagnosticOps.length,spentCost:.4*diagnosticOps.length,remainingQueries:f.diagnostic.maxQueries-diagnosticOps.length,remainingCost:Math.max(0,f.diagnostic.maxCost-.4*diagnosticOps.length),operationIds:[...diagnosticOps]}:null;
  if(v4){assert.ok(allowance.remainingQueries>=0&&allowance.spentCost<=allowance.maxCost+1e-12);}
  const diagnosticCapacity=v4&&rejected?Math.min(allowance.remainingQueries,Math.floor((allowance.remainingCost+1e-12)/.4)):Infinity;
  const input={contexts:future.map(p=>p.query.evidencePlan.context),queryBudget:control==='none'?0:Math.min(c.informationBudget-queries,future.length,diagnosticCapacity),creditBudget:f.tariffBudget-spent,additionalCostPerPair:0,maxNodes:f.maxNodes};
  if(v6){input.processCosts=auditFileProcessCostProfile(f.processCostProfile,c)(input.contexts);assert.deepEqual(receipt.processCostProfile,f.processCostProfile);assert.ok(q.decision.at>=f.processCostProfile.fittedAt&&q.decision.at<=f.processCostProfile.validUntil);assert.equal(receipt.actualProcessCostsIncluded,false);}
  else assert.equal(receipt.processCostProfile,undefined);
  near(receipt.planInput.creditBudget,input.creditBudget);assert.deepEqual({...receipt.planInput,creditBudget:input.creditBudget},input);const original=forecast(context,base);compare(receipt.goalUnconditional,original);
  assert.equal(receipt.definitionHash,definitionHash);
  if(c.finiteBinding){const b=c.finiteBinding,{finiteBinding:ignored,finiteEvidence:fc,...rest}=c,{pairs:unused,...program}=fc;
   const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[z])=>a<z?-1:a>z?1:0).map(([k,x])=>[k,canonical(x)])):v;
   assert.equal(b.version,'file-finite-run-binding.v1');assert.equal(b.templateDigest,crypto.createHash('sha256').update(JSON.stringify(canonical({...rest,finiteEvidence:program}))).digest('hex'));
   assert.equal(q.decision.policyVersion,b.policyId);assert.deepEqual(q.decision.context.finiteBinding,b);assert.deepEqual(g.decision.context.finiteBinding,b);assert.equal(q.decision.context.policyDefinitionHash,b.programDigest);assert.equal(g.decision.context.policyDefinitionHash,b.programDigest);assert.ok(q.task.windowStart>b.sourceCutoff&&q.task.windowStart>=b.createdAt&&g.task.deadlineAt<=b.validUntil);
  }else assert.ok(q.decision.policyVersion.includes('/'+f.version+'/'+definitionHash));assert.equal(g.decision.policyVersion,q.decision.policyVersion);
  for(const s of scopes)for(const label of [false,true])compare(receipt.conditionals[s][String(label)],forecast(context,base,s,label));
  if(f.world.version!=='file-finite-evidence-world.v1'){
   const originalWeights=receipt.plan.weights;
   originalWeights.forEach((weight,i)=>near(weight,base[i]));
   for(const field of ['query','goal']){
    assert.deepEqual(receipt.goalUnconditional[field],referenceMarginals(f.world,originalWeights,context,field));
    for(const [i,s] of scopes.entries())for(const label of [false,true])
     assert.deepEqual(receipt.conditionals[s][String(label)][field],referenceMarginals(f.world,originalWeights,context,field,i,label));
   }
  }
  const plan=referenceFinitePlan(f.world,input,c.mode,{phase,weights:base,history:events,feedback}),diagnostic=!!(v4&&rejected&&plan.selected!=='none'&&plan.choices[plan.selected].value>plan.choices.none.value);
  blocked=rejected&&!diagnostic;const selectedQuery=blocked?'none':plan.selected;assert.equal(receipt.selected,selectedQuery);assert.equal(q.information.decision.chosenModel,selectedQuery);
  assert.equal(receipt.status,diagnostic?'diagnostic-model-conditional':blocked?'forecast-claim-rejected':'model-conditional');
  if(v4){const expected={version:v5?'finite-diagnostic-receipt.v2':'finite-diagnostic-receipt.v1',allowance,mode:diagnostic?'diagnostic':rejected?'blocked':'inactive',
   reason:diagnostic?'positive-conditional-value-with-bounded-exposure':!rejected?'original-family-not-rejected':control==='none'?'query-control-none':diagnosticCapacity===0?'diagnostic-budget-exhausted':'no-admissible-positive-model-plan',
   authorization:'predeclared-low-risk-inspection-sub-budget',forecastClaimRestored:false,policyPromoted:false,conditionalValue:diagnostic?plan.choices[selectedQuery].value-plan.choices.none.value:null,policyValueIdentifiable:false,
   ...(v5?{valuation:{role:'unactivated-model-continuation',costScope:'declared-inspection-tariff-only',conditionalOn:'same-on-time-target-and-baseline-action-law',immediateBaselineNetIncrement:diagnostic?-.4:null,futureLearningBenefit:null,executedPolicyNetAdvantage:null}}:{})};
   if(diagnostic)near(receipt.diagnostic.conditionalValue,expected.conditionalValue);assert.deepEqual({...receipt.diagnostic,conditionalValue:expected.conditionalValue},expected);
  }else assert.equal(receipt.diagnostic,undefined);
  if(v5)assert.deepEqual(receipt.businessAuthorization,{version:'finite-business-authorization.v1',scope:'downstream-business-action',
   rule:!rejected&&mode!=='static'?'model-epsilon.v1':'fixed-first-scope-epsilon.v1',reason:diagnostic?'diagnostic-observation-only':rejected?'model-not-authorized':mode==='static'?'static-control':'unrejected-model-conditional',
   predictionBasis:rejected?'unvalidated-half-placeholder':'original-frozen-model',candidateActivated:false});
  else assert.equal(receipt.businessAuthorization,undefined);
  for(const scope of scopes)near(q.decision.predictions[scope],blocked?.5:original.query[scope]);
  for(const [key,value]of Object.entries(plan.choices)){near(receipt.plan.choices[key].value,value.value);near(receipt.plan.choices[key].increment,value.value-plan.choices.none.value);
   if(v6){const processCost=value.processCosts.reduce((n,x,j)=>n+x*base[j],0),tariff=value.costs.reduce((n,x,j)=>n+x*base[j],0);near(receipt.plan.choices[key].expectedCost,tariff);near(receipt.plan.choices[key].expectedProcessCost,processCost);near(receipt.plan.choices[key].expectedCostWithProcessForecast,tariff+processCost);}}
  const queryKeys=['none',...scopes.map(s=>'inspect:'+s)];assert.deepEqual(q.information.decision.candidates,queryKeys);
  for(const key of queryKeys)near(q.information.decision.predictions[key],key==='none'?0:blocked?.5:original.query[key.slice(8)]);
  if(f.world.version!=='file-finite-evidence-world.v1'){
   const source=blocked?Object.fromEntries(scopes.map(s=>[s,.5])):receipt.goalUnconditional.query;
   assert.deepEqual(q.decision.predictions,source);
   assert.deepEqual(q.information.decision.predictions,Object.fromEntries(queryKeys.map(k=>[k,k==='none'?0:source[k.slice(8)]])));
  }
  assert.deepEqual(q.information.decision.behaviorProbabilities,Object.fromEntries(queryKeys.map(k=>[k,Number(k===selectedQuery)])));
  const observation=q.information.observation;let queryScope=null,label=null;
  assert.equal(operation(q),undefined);assert.equal(q.verdict.goalAchieved,null);assert.equal(q.observation.artifact,null);
  if(selectedQuery==='none'){assert.equal(operation(q,true),undefined);assert.equal(observation,undefined);assert.equal(q.information.attempts,0);}
  else{assert.ok(operation(q,true));assert.equal(q.information.attempts,1);assert.equal(observation.decisionId,q.information.decision.id);assert.equal(observation.operationId,q.information.operationId);
   queryScope=selectedQuery.slice(8);assert.equal(observation.scope,queryScope);assert.equal(observation.bytes,q.observation.files[queryScope]);assert.equal(observation.digest,digest(observation.bytes));
   label=valid(observation.bytes);assert.equal(observation.qualifies,label);queries++;queryBrier+=(q.information.decision.predictions[selectedQuery]-Number(label))**2;
   if(diagnostic)diagnosticOps.push(q.information.operationId);
  }
  const businessBlocked=v5?rejected:blocked,goal=forecast(context,base,queryScope,label);
  const exact=f.world.version!=='file-finite-evidence-world.v1';
  const originalGoal=businessBlocked?Object.fromEntries(scopes.map(s=>[s,.5])):
    (queryScope===null?receipt.goalUnconditional:receipt.conditionals[queryScope][String(label)]).goal;
  const ranking=exact?originalGoal:g.priorDecision.predictions;
  const best=mode==='static'||businessBlocked?scopes[0]:scopes.reduce((a,b)=>ranking[b]>ranking[a]?b:a);
  for(const d of [g.priorDecision,g.decision]){
   if(exact)assert.deepEqual(d.predictions,originalGoal);
   for(const scope of scopes)near(d.predictions[scope],businessBlocked?.5:goal.goal[scope]);auditFileActionReceipt(d,{stage:d===g.priorDecision?'prior':'action',best,entropy:c.actionEntropy});
   if(v5&&businessBlocked)assert.equal(d.context.finiteSource.forecastStatus,'not-authorized-for-business');
   assert.equal(d.context.finiteSource.sourceDecisionId,q.information.decision.id);assert.deepEqual(d.context.finiteEvidence,receipt);
  }
  assert.deepEqual(q.information.decision.context.finiteEvidence,receipt);assert.ok(operation(g));assert.equal(operation(g,true),undefined);
  for(const r of [q,g]){assert.ok(r.observation.at>=r.task.windowEnd&&r.observation.at<=r.task.deadlineAt);for(const s of scopes)assert.notEqual(digest(r.baseline[s]),digest(r.observation.files[s]));}
  const a=JSON.parse(g.observation.artifact),selected=g.decision.chosenModel;
  assert.deepEqual(a,{version:'valid-config-change.v1',taskId:g.task.id,decisionId:g.decision.id,operationId:g.operationId,scope:selected,digest:digest(g.observation.files[selected])});
  const achieved=valid(g.observation.files[selected]);assert.equal(g.verdict.goalAchieved,achieved);assert.equal(g.verdict.conditionalEligible,true);goals+=Number(achieved);brier+=(g.decision.predictions[selected]-Number(achieved))**2;
  if(guarded)claims.push({receipt:{decisionId:g.decision.id,operationId:g.operationId,policyVersion:g.decision.policyVersion,forecast:g.decision.predictions[selected],at:g.decision.at,deadlineAt:g.task.deadlineAt},result:{decisionId:g.decision.id,outcome:achieved,at:g.observation.at,evidenceId:`${g.decision.id}/goal-observation/${g.observation.at}`}});
  const qcost=.7+(queryScope===null?0:.4),gcost=1.7+(achieved?0:.5);near(q.verdict.costs.total,qcost);near(g.verdict.costs.total,gcost);near(q.verdict.netValue,-qcost);near(g.verdict.netValue,10*Number(achieved)-gcost);spent+=qcost+gcost;
  const event={id:g.decision.id+'/finite-pair',context,phase:g.task.phase,at:g.observation.at,sourceDecisionId:q.information.decision.id,targetDecisionId:g.decision.id,
   query:{scope:queryScope,label,behaviorProbability:1},goal:{scope:selected,outcome:achieved,behaviorProbability:g.decision.behaviorProbabilities[selected]}};events.push(event);
  completed.push({sourceDecisionId:event.sourceDecisionId,targetDecisionId:event.targetDecisionId,tariff:q.verdict.costs.total+g.verdict.costs.total,modelEventId:event.id,exclusion:null});
  const likelihood=models.map(m=>m.contexts[context].filter(r=>(queryScope===null||r.query[scopes.indexOf(queryScope)]===label)&&r.goal[scopes.indexOf(selected)]===achieved).reduce((n,r)=>n+r.probability,0)),unnormalized=base.map((w,j)=>w*likelihood[j]),mass=unnormalized.reduce((a,b)=>a+b,0);
  assert.ok(mass>0);logScore+=Math.log(mass);
  let update=unnormalized,denominator=mass;
  if(mode==='shuffled'){
   const draw=g.decision.context.finiteFeedback;assert.equal(draw.version,'file-finite-feedback-draw.v1');assert.equal(draw.method,c.finiteFeedbackEntropy?.method??'crypto-uniform-48');assert.equal(draw.sourceId,c.finiteFeedbackEntropy?.sourceId);assert.ok(Number.isSafeInteger(draw.numerator)&&draw.numerator>=0&&draw.numerator<2**48);
   const bank=events.slice(0,-1).filter(e=>e.context===context&&typeof e.goal.outcome==='boolean'),index=bank.length?Number(BigInt(draw.numerator)*BigInt(bank.length)/281474976710656n):-1,borrowed=bank[index],synthetic=borrowed?.goal.outcome??null;
   const n=BigInt(bank.length||1),ceil=x=>(x+n-1n)/n,selectionProbability=borrowed?Number(ceil(BigInt(index+1)*281474976710656n)-ceil(BigInt(index)*281474976710656n))/2**48:null;
   feedback.push({targetDecisionId:g.decision.id,draw,borrowedTargetDecisionId:borrowed?.targetDecisionId??null,selectionProbability,label:synthetic,kind:borrowed?'synthetic-resampled-goal':'no-prior-goal'});
   update=models.map((m,j)=>base[j]*m.contexts[context].filter(r=>(queryScope===null||r.query[scopes.indexOf(queryScope)]===label)&&(synthetic===null||r.goal[scopes.indexOf(selected)]===synthetic)).reduce((n,r)=>n+r.probability,0));denominator=update.reduce((a,b)=>a+b,0);assert.ok(denominator>0);
  }
  if(retrieved)weights=referenceRetrieved(f.world,context,mode,events,feedback).weights;
  else if(!['frozen','static'].includes(mode)){
   weights=update.map(w=>w/denominator);
   if(temporal?.estimator==='filtered')weights=weights.map((w,j)=>(1-temporal.redrawProbability)*w+temporal.redrawProbability*(temporal.redrawWeights?.[j]??initial[j]));
   if(transitionModel){
    const matrix=transitionModel.estimator==='reference'?transitionModel.referenceMatrix:transitionModel.matrix;
    const propagated=initial.map(()=>0);
    matrix.forEach((row,i)=>row.forEach((v,j)=>{propagated[j]+=weights[i]*v;}));
    weights=propagated;
   }
  }
  details.push({...(v4?{diagnostic}:{}),phase,context,taskId:g.task.id,goal:achieved,query:q.information.decision.chosenModel,action:selected,prediction:g.decision.predictions[selected],brier:(g.decision.predictions[selected]-Number(achieved))**2,
    tariffCost:qcost+gcost,tariffNet:10*Number(achieved)-qcost-gcost,afterWeights:[...weights],queryIncrement:receipt.plan.choices[receipt.selected].increment});
 }
 assert.deepEqual(state.finiteEvidence.model.feedback,c.mode==='shuffled'?feedback:undefined);
 const model=state.finiteEvidence.model;assert.deepEqual(model.events,events);assert.deepEqual(state.finiteEvidence.completed,completed);weights.forEach((w,i)=>near(w,model.weights[i]));near(model.logPredictiveProbability,logScore);near(state.finiteEvidence.tariffSpent,spent);assert.equal(state.finiteEvidence.unavailable,null);
 if(guarded){assert.equal(state.finiteClaims.version,'forecast-claim-monitor.v1');assert.deepEqual(state.finiteClaims.config,guardConfig);assert.deepEqual(state.finiteClaims.entries,claims);compareGuard(state.finiteClaims.summary,guardSummary());}else assert.equal(state.finiteClaims,undefined);
 return {...(inspectionCache?{inspectionCache}:{}),...(v4?{diagnosticQueries:diagnosticOps.length,diagnosticCost:diagnosticOps.length*.4}:{}),...(guarded?{forecastGuard:guardSummary()}:{}),details,training:details.filter(x=>x.phase==='train'),evaluation:details.filter(x=>x.phase==='eval'),pairs:events.length,goals,queries,tariffCost:spent,tariffNet:10*goals-spent,originalGoalBrier:brier/events.length,originalQueryBrier:queries?queryBrier/queries:null,
  independentlyScoredOriginalForecasts:true,independentPlanningAndModelReplay:true,actualProcessCostsIncluded:false,randomizedPerformanceEvidence:false,policyValueIdentifiable:false,confidenceInterval:null};
}
