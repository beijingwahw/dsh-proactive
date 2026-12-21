// Host-side independent results and cost scorer. No production domain/model imports.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';
import {auditFileFiniteControlState} from './file-finite-control-audit.mjs';import {scoreProcessTree} from './process-tree-cost.mjs';
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-8,`${a} != ${b}`),read=f=>JSON.parse(fs.readFileSync(f)),hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const lines=f=>fs.readFileSync(f,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse),grid=2**48;
export function auditFileFiniteNativePlan(plan){
 const p=plan.protocol;assert.equal(p.id,'file-finite-native-v1');assert.equal(p.trainingPairs,4);assert.equal(p.evaluationPairs,16);assert.equal(plan.tasks.length,20);assert.equal(plan.contexts.length,2);assert.notEqual(...plan.contexts);
 assert.ok(plan.contexts.every(x=>/^c[0-9a-f]{24}$/.test(x)));assert.deepEqual(p.cases.map(c=>[c.id,c.mode,c.queryControl]),[['full','full','value'],['frozen','frozen','value'],['reset','reset','value'],['shuffled','shuffled','value'],['static','static','value'],['no-query','full','none']]);
 assert.deepEqual([...plan.caseOrder].sort(),p.cases.map(c=>c.id).sort());assert.equal(p.queryBudget,20);assert.equal(p.tariffBudget,66);assert.equal(p.maxPlanningNodes,40000);
 assert.deepEqual(p.processBudget,{cpuMs:45000,wallMs:128000});assert.deepEqual(p.taskBudget,{cpuMs:2000,wallMs:4000});assert.equal(p.totalCreditCap,111.8);
 assert.deepEqual(Object.keys(plan.world).sort(),['assumptions','models','scopes','version']);assert.deepEqual(plan.world.scopes,['s0','s1']);assert.equal(plan.world.models.length,4);const noise=plan.hidden.noiseCells/grid;assert.equal(plan.hidden.noiseCells,Math.floor(grid/10));assert.match(plan.hidden.modelId,/^m[0-3]$/);
 for(let m=0;m<4;m++){const model=plan.world.models[m];assert.equal(model.id,'m'+m);assert.equal(model.prior,.25);assert.deepEqual(Object.keys(model.contexts),plan.contexts);
  assert.deepEqual(Object.keys(model).sort(),['contexts','id','prior']);for(let c=0;c<2;c++){const rows=model.contexts[plan.contexts[c]];assert.equal(rows.length,4);assert.equal(new Set(rows.map(r=>JSON.stringify([r.query,r.goal]))).size,4);for(const r of rows){assert.deepEqual(r.query,[r.query[0],!r.query[0]]);assert.deepEqual(r.goal,[r.goal[0],!r.goal[0]]);const same=r.query[0]===r.goal[0],expected=(m>>c)&1?!same:same;near(r.probability,.5*(expected?1-noise:noise));}near(rows.reduce((n,r)=>n+r.probability,0),1);}
 }
 const ids=new Set(),actual=Number(plan.hidden.modelId.slice(1));for(const [i,t]of plan.tasks.entries()){
  assert.deepEqual(Object.keys(t).sort(),['actionDraws','context','environmentDraws','feedbackDraw','id','phase','q','y']);assert.match(t.id,/^t[0-9a-f]{24}$/);assert.ok(!ids.has(t.id));ids.add(t.id);
  const phase=i<4?'train':'eval',contextIndex=i<4?0:1;assert.equal(t.phase,phase);assert.equal(t.context,plan.contexts[contextIndex]);
  for(const v of [...Object.values(t.environmentDraws),t.feedbackDraw,...t.actionDraws.flatMap(d=>Object.values(d))])assert.ok(Number.isSafeInteger(v)&&v>=0&&v<grid);
  assert.equal(t.q,t.environmentDraws.query<grid/2);const same=t.q!==!!((actual>>contextIndex)&1);assert.equal(t.y,same!==(t.environmentDraws.noise<plan.hidden.noiseCells));
 }
 return {taskLawVerified:true,classification:'explicit finite synthetic mechanism with real file execution; not natural-project generalization',trainingContext:plan.contexts[0],evaluationContext:plan.contexts[1],targetMechanismInitiallyUnresolved:true};
}
export function finiteNativeNet({goals,pairs,tariffCost,cpuMs,wallMs}){
 for(const x of [goals,pairs,tariffCost,cpuMs,wallMs])assert.ok(Number.isFinite(x)&&x>=0);
 // Replace the fixed reasoning/wait proxies with measured full-process charges;
 // action, query, verification and verified-failure fees remain in the tariff.
 const executionCost=tariffCost-.6*pairs;assert.ok(executionCost>=-1e-8);const processCost=.001*cpuMs+.0001*wallMs;
 return {executionCost,processCost,totalCost:executionCost+processCost,net:10*goals-executionCost-processCost};
}
export function finiteQuerySupport(records){
 let gaps=0,sum=0,squares=0;const rows=[];
 for(const r of records.filter(r=>r.task.phase==='eval'&&r.task.evidencePlan)){const d=r.information.decision,mu=d.behaviorProbabilities;assert.ok(mu&&typeof mu['inspect:s0']==='number'&&mu[d.chosenModel]>0);const weight=d.chosenModel==='inspect:s0'?1/mu[d.chosenModel]:0;
  if(mu['inspect:s0']===0)gaps++;sum+=weight;squares+=weight**2;rows.push({decisionId:d.id,context:r.task.evidencePlan.context,behaviorProbabilities:mu,targetPolicy:'always-inspect-s0',weight,support:mu['inspect:s0']>0});
 }
 return {rows,supportGaps:gaps,effectiveSampleSize:squares?sum**2/squares:0,maxWeight:Math.max(0,...rows.map(r=>r.weight)),trajectoryValueIdentifiable:false,estimate:null,confidenceInterval:null,returnBound:null,
  reason:gaps?'target query has positive probability outside behavior support':'query overlap alone does not identify adaptively learned trajectory returns'};
}
export function scoreFileFiniteNativeRuns(root){
 const plan=read(path.join(root,'registered-plan.json')),p=plan.protocol,taskLaw=auditFileFiniteNativePlan(plan),runs=[],missing=[];
 for(const [file,h]of Object.entries(plan.sources))assert.equal(hash(fs.readFileSync(path.join(root,'source-snapshot',file))),h);
 const bytes=(revision,good)=>Object.fromEntries(['s0','s1'].map((s,i)=>[s,Buffer.from(JSON.stringify({schema:'config.v1',revision,value:(i===0)===good?42:-1,unit:'ms'})).toString('base64')]));
 for(const c of p.cases){const dir=path.join(root,c.id),stem=path.join(root,'process-lifetimes',c.id);if(!fs.existsSync(stem+'.report.json')){missing.push({caseId:c.id,reason:'missing process report',knownCost:null});continue;}
  const raw=fs.readFileSync(stem+'.request.json','utf8'),request=JSON.parse(raw),process=scoreProcessTree(read(stem+'.report.json'),raw);assert.deepEqual(request.budget,p.processBudget);assert.deepEqual(request.args,['--import','tsx','scripts/run-file-finite-native-worker.mjs',path.resolve(root),c.id]);
  if(!process.success||!fs.existsSync(path.join(dir,'completion.json'))||read(path.join(dir,'completion.json')).completed!==40){missing.push({caseId:c.id,reason:'incomplete or failed worker',knownCost:process});continue;}
  const s=read(path.join(dir,'state.json')),before=lines(path.join(dir,'before.jsonl')),actions=lines(path.join(dir,'actions.jsonl')),results=lines(path.join(dir,'results.jsonl')),binding=read(path.join(dir,'run-binding.json'));
  assert.equal(binding.planHash,hash(fs.readFileSync(path.join(root,'registered-plan.json'))));assert.equal(s.config.mode,c.mode);assert.equal(s.config.finiteEvidence.queryControl,c.queryControl);assert.deepEqual(s.config.finiteEvidence.world,plan.world);assert.equal(s.records.length,40);assert.equal(before.length,40);assert.equal(actions.length,20);assert.equal(results.length,40);
  assert.deepEqual(Object.keys(s.config).sort(),['finiteEvidence','tenantId','scopes','seed','mode','information','trainingInformation','objective','forecast','informationBudget','observationLearning','evidencePersistence','actionSampling','actionEntropy',...(c.mode==='shuffled'?['feedbackAblation','finiteFeedbackEntropy']:[])].sort());
  assert.deepEqual(Object.keys(s.config.finiteEvidence).sort(),['version','world','pairs','horizon','tariffBudget','maxNodes','queryControl'].sort());
  assert.equal(s.config.informationBudget,p.queryBudget);assert.equal(s.config.finiteEvidence.tariffBudget,p.tariffBudget);assert.equal(s.config.finiteEvidence.maxNodes,p.maxPlanningNodes);assert.equal(s.config.finiteEvidence.horizon,2);
  assert.equal(s.config.actionEntropy.sourceId,p.actionEntropySource);if(c.mode==='shuffled')assert.equal(s.config.finiteFeedbackEntropy.sourceId,p.feedbackEntropySource);else assert.equal(s.config.finiteFeedbackEntropy,undefined);
  assert.equal(s.config.hidden,undefined);assert.equal(s.config.finiteEvidence.hidden,undefined);assert.equal(s.config.finiteEvidence.world.actualModel,undefined);
  let baseline=bytes(0,false),taskBudget=true;const phases={};
  for(let i=0;i<20;i++)for(let stage=0;stage<2;stage++){const r=s.records[i*2+stage],pre=before[i*2+stage],row=results[i*2+stage],t=plan.tasks[i],d=r.priorDecision??r.decision;
   assert.deepEqual(row.record,r);assert.equal(row.error,undefined);assert.equal(pre.index,i);assert.equal(pre.stage,stage);assert.ok(pre.loggedAt<=r.task.windowStart);assert.deepEqual(pre.record.decision,d);assert.deepEqual(pre.record.information.decision,r.information.decision);
   assert.equal(r.task.id,t.id+'-'+c.id+(stage?'-g':'-q'));assert.equal(r.task.phase,t.phase);assert.equal(r.task.windowStart,binding.base+i*6000+stage*3000);assert.equal(r.task.windowEnd,r.task.windowStart+1000);assert.equal(r.task.deadlineAt,r.task.windowStart+2000);
   assert.deepEqual(r.baseline,baseline);baseline=bytes(i*2+stage+1,stage?t.y:t.q);assert.deepEqual(r.observation.files,baseline);assert.equal(d.context.actionRandomization.numerator,t.actionDraws[stage].prior);
   if(stage){assert.equal(r.decision.context.actionRandomization.numerator,t.actionDraws[stage].action);assert.deepEqual(actions[i].record.decision,r.decision);const op=s.operations.records.find(o=>o.id===r.operationId);assert.ok(actions[i].loggedAt<=op.attempts[0].startedAt);
    assert.equal(fs.readFileSync(path.join(dir,'artifacts',r.operationId+'.json'),'utf8'),r.observation.artifact);assert.equal(r.verdict.goalAchieved,r.decision.chosenModel===(t.y?'s0':'s1'));
    if(c.mode==='shuffled'&&t.phase==='eval')assert.equal(r.decision.context.finiteFeedback.numerator,t.feedbackDraw);else assert.equal(r.decision.context.finiteFeedback,undefined);
   }else{assert.equal(r.task.evidencePlan.context,t.context);if(r.information.observation)assert.deepEqual(read(path.join(dir,'artifacts',r.information.operationId+'.json')),r.information.observation);}
   const m=row.resources;assert.deepEqual(m.budget,p.taskBudget);const cpu=(m.end.cpu.user+m.end.cpu.system-m.start.cpu.user-m.start.cpu.system)/1000,wall=m.end.wall-m.start.wall;near(m.cpuMs,cpu);near(m.elapsedMs,wall);taskBudget&&=cpu<=p.taskBudget.cpuMs&&wall<=p.taskBudget.wallMs;
   for(const ph of m.phases){near(ph.cpuMs,(ph.end.cpu.user+ph.end.cpu.system-ph.start.cpu.user-ph.start.cpu.system)/1000);near(ph.elapsedMs,ph.end.wall-ph.start.wall);phases[ph.name]??={cpuMs:0,wallMs:0};phases[ph.name].cpuMs+=ph.cpuMs;phases[ph.name].wallMs+=ph.elapsedMs;}
  }
  const audit=auditFileFiniteControlState(s),cost=finiteNativeNet({...audit,cpuMs:process.cpuMs,wallMs:process.wallMs}),evaluation=audit.evaluation;
  runs.push({caseId:c.id,mode:c.mode,queryControl:c.queryControl,goals:audit.goals,evaluationGoals:evaluation.filter(x=>x.goal).length,queries:audit.queries,evaluationQueries:evaluation.filter(x=>x.query!=='none').length,
   originalGoalBrier:audit.originalGoalBrier,evaluationOriginalBrier:evaluation.reduce((n,x)=>n+x.brier,0)/16,trainingParameterWeights:audit.training.at(-1).afterWeights,
   tariffCost:audit.tariffCost,...cost,process,phases,taskBudgetsMet:taskBudget,totalBudgetMet:taskBudget&&process.withinBudget&&cost.totalCost<=p.totalCreditCap+1e-8,
   support:finiteQuerySupport(s.records),details:audit.details,trainingForecasts:s.records.slice(0,8).map(r=>({query:r.information.decision.chosenModel,predictions:r.decision.predictions,action:r.decision.chosenModel}))});
 }
 const complete=missing.length===0&&runs.length===6,matched=complete&&runs.every(r=>r.totalBudgetMet),full=runs.find(r=>r.caseId==='full');
 if(complete){for(const r of runs){r.trainingParameterWeights.forEach((w,i)=>near(w,full.trainingParameterWeights[i]));assert.deepEqual(r.trainingForecasts,full.trainingForecasts);}const w=full.trainingParameterWeights;near(w[0]+w[1],.5);near(w[2]+w[3],.5);}
 return {version:'file-finite-native-score.v1',classification:p.classification,taskLaw,complete,budgetMatched:matched,comparisonBlocked:!complete?'incomplete-evidence':!matched?'resource-budget-violation':null,runs,missing,
  observedPairedContrasts:matched?runs.filter(r=>r!==full).map(r=>({comparison:'full minus '+r.caseId,evaluationGoals:full.evaluationGoals-r.evaluationGoals,net:full.net-r.net,queries:full.evaluationQueries-r.evaluationQueries})):null,
  costContract:'Fixed reasoning/wait proxies are replaced by complete OS process-tree CPU and wall-clock charges. Action/query/verification/failure fees remain. Each condition pays its own identical training segment.',
  populationPolicyAdvantageIdentifiable:false,confidenceInterval:null,automaticPromotion:false,limitations:['One fresh paired synthetic tape and one hidden mechanism; finite empirical results are not population or natural-project generalization.','Full-process costs include import, waiting, planning, journaling and failures; supervisor/scorer processes are excluded equally.','Deterministic query policies lack support for general trajectory OPE.','Candidate model membership and stability are declared assumptions, not learned guarantees.']};
}
