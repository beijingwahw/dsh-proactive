// Independent recomputation; no production policy, learner, verifier or meter imports.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {fileURLToPath} from 'node:url';
import {estimateInformationEffect} from './lib/file-information-statistics.mjs';
const read=f=>JSON.parse(fs.readFileSync(f,'utf8')),rows=f=>fs.readFileSync(f,'utf8').trim().split('\n').map(JSON.parse),sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7,`${a} != ${b}`),keys=(x,k)=>assert.deepEqual(Object.keys(x).sort(),[...k].sort());
const scopes=['s0','s1','s2','s3'],seeds=[20431,20432],ids=['full-randomized'];
const contextKeys=['metric','predictionTarget','phase','mode','windowStart','windowEnd','deadlineAt','baselineDigests','rawPredictions','conditionalPredictions','expectedNetValue','informationPolicy','resourceBudget','worldForecastTarget','windowForecast','parameterAt'];
const valid=bytes=>{try{const x=JSON.parse(bytes.toString('utf8'));return x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')==='revision,schema,unit,value'&&x.schema==='config.v1'&&x.unit==='ms'&&Number.isSafeInteger(x.revision)&&x.revision>=0&&typeof x.value==='number'&&Number.isFinite(x.value)&&x.value>=0&&x.value<=1000;}catch{return false;}};
const greedy=ps=>scopes.reduce((a,b)=>ps[b]>ps[a]?b:a),distribution=best=>Object.fromEntries(scopes.map(s=>[s,.025+(s===best?.9:0)]));
function voi(ps){const utility=p=>.9*Math.max(...Object.values(p))+.025*Object.values(p).reduce((a,b)=>a+b,0),predictions={none:utility(ps)},gains={none:0};for(const s of scopes){const action='inspect:'+s;predictions[action]=ps[s]*utility({...ps,[s]:1})+(1-ps[s])*utility({...ps,[s]:0});gains[action]=10.5*(predictions[action]-predictions.none)-.4;}return {predictions,gains};}
function resources(z,budget){
  assert.deepEqual(z.budget,budget);const diff=(a,b)=>({cpuMs:(b.cpu.user+b.cpu.system-a.cpu.user-a.cpu.system)/1000,elapsedMs:b.wall-a.wall});
  const full=diff(z.start,z.end);near(full.cpuMs,z.cpuMs);near(full.elapsedMs,z.elapsedMs);assert.ok(full.cpuMs>=0&&full.elapsedMs>=1000);
  let cpu=0,wall=0,previous=z.start;assert.deepEqual(z.phases.map(p=>p.name),['plan','information','action','verify']);
  for(const phase of z.phases){assert.equal(phase.error,undefined);assert.ok(phase.start.wall>=previous.wall&&phase.end.wall>=phase.start.wall&&phase.end.wall<=z.end.wall);
    for(const k of ['user','system'])assert.ok(phase.start.cpu[k]>=previous.cpu[k]&&phase.end.cpu[k]>=phase.start.cpu[k]&&phase.end.cpu[k]<=z.end.cpu[k]);
    const d=diff(phase.start,phase.end);near(d.cpuMs,phase.cpuMs);near(d.elapsedMs,phase.elapsedMs);cpu+=d.cpuMs;wall+=d.elapsedMs;previous=phase.end;}
  near(cpu,z.phaseCpuMs);near(wall,z.phaseWallMs);near(full.cpuMs-cpu,z.outsidePhaseCpuMs);near(full.elapsedMs-wall,z.outsidePhaseWallMs);
  assert.ok(z.outsidePhaseCpuMs>=0&&z.outsidePhaseWallMs>=0);assert.equal(z.withinBudget,full.cpuMs<=budget.cpuMs&&full.elapsedMs<=budget.wallMs);return full;
}
export function scoreFileRandomizedInformation(directory){
  const root=path.resolve(directory),m=read(path.join(root,'manifest.json')),p=m.protocol;assert.equal(m.completed,true);assert.equal(p.id,'file-randomized-information.v1');
  assert.deepEqual(p.worldSeeds,seeds);assert.deepEqual(p.scopes,scopes);assert.equal(p.policySeed,5931);assert.equal(p.trainTasks,12);assert.equal(p.evalTasks,48);assert.equal(p.windowMs,1000);assert.equal(p.planningLeadMs,400);assert.equal(p.deadlineSlackMs,1000);
  assert.equal(p.changeProbability,.8);assert.deepEqual(p.validProbability,{preferred:.7,other:.3});assert.deepEqual(p.cases.map(c=>c.id),ids);
  assert.deepEqual(p.budget,{cpuMs:500,wallMs:3000,credits:3.3,queryAttempts:1,actionAttempts:1,modelTokens:0});assert.deepEqual(p.tariff,{benefit:10,reasoning:.2,query:.4,action:1,verification:.4,failedGoal:.5,wallPerMs:.0001,cpuPerMs:.001});
  const runs=[],training=[],informationRows=[];let measuredCpu=0,measuredWall=0;
  for(let world=0;world<2;world++){
    let rng=seeds[world]>>>0;const draw=()=>{rng=(Math.imul(1664525,rng)+1013904223)>>>0;return rng/4294967296;};
    const schedule=Array.from({length:60},()=>scopes.map((_,i)=>({changed:draw()<.8,valid:draw()<(i===seeds[world]%4?.7:.3)})));
    const initial=Object.fromEntries(scopes.map(s=>[s,Buffer.from(JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}))]));
    const parentRoot=path.join(root,`world-${world}-training`),parent=read(path.join(parentRoot,'training-state.json'));
    const specifications=[{id:'training',mode:'full',information:'always'},...p.cases];let trainingEnd,trainingRandom,trainingHistory;
    for(const spec of specifications){
      const isTrain=spec.id==='training',base=isTrain?parentRoot:path.join(root,`world-${world}-${spec.id}`),pre=rows(path.join(base,'before-information.jsonl')),act=rows(path.join(base,'before-action.jsonl')),post=rows(path.join(base,'results.jsonl')),state=read(path.join(base,'state.json'));
      assert.equal(pre.length,isTrain?12:48);assert.equal(act.length,pre.length);assert.equal(post.length,pre.length);
      let expected=isTrain?{...initial}:{...trainingEnd},history=isTrain?[]:structuredClone(trainingHistory),policyRng=isTrain?5931:trainingRandom,staticBest;
      const sample=ps=>{policyRng=(Math.imul(1664525,policyRng)+1013904223)>>>0;let sum=0;for(const s of scopes){sum+=ps[s];if(policyRng/4294967296<sum)return s;}return scopes.at(-1);};
      if(!isTrain){
        const start=read(path.join(base,'training-start.json'));assert.deepEqual(start.records,parent.records);assert.deepEqual(start.learner,parent.learner);assert.deepEqual(start.operations,parent.operations);assert.deepEqual(start.goals,parent.goals);assert.deepEqual(start.decisions,parent.decisions);assert.deepEqual(start.initial,parent.initial);
        assert.deepEqual(start.config,{...parent.config,mode:spec.mode,information:spec.information});assert.deepEqual(state.records.slice(0,12),parent.records);
        const record=m.runs.find(r=>r.world===world&&r.caseId===spec.id);assert.ok(record);for(const [f,h] of Object.entries(record.files)){assert.ok(['before-information.jsonl','before-action.jsonl','results.jsonl','state.json','training-start.json'].includes(f));assert.equal(sha(fs.readFileSync(path.join(base,f))),h);}
      }
      const stat={world,caseId:spec.id,tasks:pre.length,goals:0,queries:0,cost:0,netValue:0,cpuMs:0,wallMs:0,outsidePhaseCpuMs:0,worldBrier:0,actionBrier:0,informationBrier:0,budgetViolations:0,deadlineFailures:0,failures:[]},trace=[];
      for(let step=0;step<pre.length;step++){
        const row=post[step],r=row.record,d=pre[step].decision,a=act[step].decision,q=pre[step].information.decision,t=r.task,index=isTrain?step:step+12;
        for(const line of [pre[step],act[step],row])assert.equal(line.step,step);assert.equal(row.error,undefined);assert.deepEqual(r.priorDecision,d);assert.deepEqual(r.decision,a);assert.deepEqual(r.information.decision,q);assert.deepEqual(r.information,act[step].information);assert.deepEqual(r,state.records[index]);
        assert.deepEqual(pre[step].task,t);assert.deepEqual(act[step].task,t);assert.equal(t.id,isTrain?`train-${step}`:`${spec.id}-eval-${step}`);assert.equal(t.phase,isTrain?'train':'eval');assert.equal(t.windowEnd-t.windowStart,1000);assert.equal(t.deadlineAt-t.windowEnd,1000);assert.deepEqual(pre[step].budget,p.budget);
        const z=resources(row.resources,p.budget);measuredCpu+=z.cpuMs;measuredWall+=z.elapsedMs;
        const phases=row.resources.phases;assert.ok(d.at>=phases[0].start.calendarAt&&q.at>=d.at&&q.at<=phases[0].end.calendarAt&&q.at<=t.windowStart);
        assert.ok(a.at>=t.windowEnd&&a.at>=phases[1].start.calendarAt&&a.at<=phases[1].end.calendarAt);assert.ok(r.observation.at>=phases[3].start.calendarAt&&r.observation.at<=phases[3].end.calendarAt);
        keys(d.context,contextKeys);keys(a.context,[...contextKeys,'priorDecisionId','informationDecisionId','observedRevision']);keys(q.context,['parentDecisionId','priorPredictions','predictedGain','quotedCost','unit','assumption','resourceBudget',...(spec.information==='randomized'?['randomization']:[])]);
        assert.equal(d.context.worldForecastTarget,'baseline-change-given-file-task');assert.equal(d.policyVersion,`valid-config-change.v1/${spec.mode}/task-window.v1`);assert.equal(a.policyVersion,d.policyVersion);
        for(const receipt of [d,a]){assert.equal(receipt.nodeId,t.id);assert.equal(receipt.taskType,'verified-file-change');assert.deepEqual(receipt.candidates,scopes);for(const s of scopes)assert.ok(Number.isFinite(receipt.predictions[s])&&receipt.predictions[s]>=0&&receipt.predictions[s]<=1);}
        assert.equal(d.context.mode,spec.mode);assert.equal(d.context.informationPolicy,spec.information);assert.equal(d.context.metric,'valid-config-change.v1');assert.equal(d.context.predictionTarget,'changed-schema-valid-file-with-bound-manifest-by-deadline');
        if(!isTrain&&spec.mode==='reset')history=[];
        const recent=history.slice(-32),forecast=d.context.windowForecast;assert.equal(forecast.context,'file-task/1000');assert.equal(forecast.horizonMs,1000);assert.equal(forecast.at,t.windowStart);assert.equal(forecast.priorAlpha,1);assert.equal(forecast.priorBeta,1);assert.equal(forecast.maxRecent,32);
        for(const s of scopes){
          assert.equal(d.context.baselineDigests[s],sha(expected[s]));assert.deepEqual(Buffer.from(r.baseline[s],'base64'),expected[s]);
          const probability=(1+recent.filter(h=>h[s]).length)/(2+recent.length);near(d.context.rawPredictions[s],probability);near(forecast.predictions[s],probability);assert.equal(forecast.samples[s],recent.length);
          const conditional=d.context.conditionalPredictions[s];assert.ok(Number.isFinite(conditional)&&conditional>=0&&conditional<=1);near(d.predictions[s],conditional*probability);near(d.context.expectedNetValue[s],10.5*d.predictions[s]-2.2);
        }
        if(!isTrain&&['frozen','static'].includes(spec.mode))assert.equal(d.context.parameterAt,parent.learner.lastEvidenceAt);else assert.equal(d.context.parameterAt,t.windowStart);
        let best=greedy(d.predictions);if(!isTrain&&spec.mode==='static'){staticBest??=best;best=staticBest;}const priorPolicy=distribution(best);assert.deepEqual(d.behaviorProbabilities,priorPolicy);assert.equal(d.chosenModel,sample(priorPolicy));
        const prediction=voi(d.predictions),chosen=q.chosenModel;assert.equal(q.context.parentDecisionId,d.id);assert.equal(q.context.quotedCost,.4);assert.deepEqual(q.context.priorPredictions,d.predictions);assert.equal(q.policyVersion,`file-information.v1/${spec.information}`);
        const queryAction=scopes.map(s=>'inspect:'+s).reduce((a,b)=>prediction.gains[b]>prediction.gains[a]?b:a);
        if(spec.information==='randomized'){
          const random=q.context.randomization;keys(random,['method','numerator']);assert.equal(random.method,'crypto-uniform-48');assert.ok(Number.isSafeInteger(random.numerator)&&random.numerator>=0&&random.numerator<2**48);
          assert.equal(chosen,random.numerator<2**47?'none':queryAction);
        }else {assert.equal(spec.information,'always');assert.equal(chosen,queryAction);}
        for(const key of Object.keys(prediction.gains)){near(q.predictions[key],prediction.predictions[key]);near(q.context.predictedGain[key],prediction.gains[key]);assert.equal(q.behaviorProbabilities[key],spec.information==='randomized'?(key==='none'||key===queryAction?.5:0):key===chosen?1:0);}
        const changed={};for(let i=0;i<4;i++){const s=scopes[i],old=expected[s];if(schedule[index][i].changed)expected[s]=Buffer.from(JSON.stringify({schema:'config.v1',revision:index+1,value:schedule[index][i].valid?42+i:-1,unit:'ms'}));changed[s]=!old.equals(expected[s]);assert.deepEqual(Buffer.from(r.observation.files[s],'base64'),expected[s]);}
        const identity=occ=>'op1.'+sha(JSON.stringify([`${p.id}/world-${world}`,t.id,occ]));assert.equal(r.operationId,identity('verify-valid-config-v1'));assert.equal(r.information.operationId,identity('inspect-config-v1'));
        const op=state.operations.records.find(x=>x.id===r.operationId),query=state.operations.records.find(x=>x.id===r.information.operationId);assert.ok(op);assert.equal(op.attempts.length,1);
        const queryCount=chosen==='none'?0:1,postPred={...d.predictions};assert.equal(r.information.attempts,queryCount);
        if(queryCount){const o=r.information.observation;assert.ok(query);assert.equal(query.attempts.length,1);assert.deepEqual(read(path.join(base,'artifacts',r.information.operationId+'.json')),o);assert.equal(o.scope,chosen.slice(8));assert.equal(o.decisionId,q.id);assert.equal(o.operationId,r.information.operationId);assert.equal(o.taskId,t.id);assert.ok(o.at>=t.windowEnd&&o.at<=a.at);assert.deepEqual(Buffer.from(o.bytes,'base64'),expected[o.scope]);assert.equal(o.digest,sha(expected[o.scope]));assert.equal(o.qualifies,changed[o.scope]&&!!valid(expected[o.scope]));postPred[o.scope]=o.qualifies?1:0;}else assert.equal(query,undefined);
        assert.deepEqual(a.predictions,postPred);const policy=queryCount?distribution(greedy(postPred)):priorPolicy;assert.deepEqual(a.behaviorProbabilities,policy);assert.equal(a.chosenModel,sample(policy));assert.equal(a.context.priorDecisionId,d.id);assert.equal(a.context.informationDecisionId,q.id);for(const s of scopes)near(a.context.expectedNetValue[s],10.5*a.predictions[s]-2.2-.4*queryCount);
        const raw=fs.readFileSync(path.join(base,'artifacts',r.operationId+'.json'),'utf8');assert.equal(raw,r.observation.artifact);const artifact=JSON.parse(raw);assert.deepEqual(artifact,{version:'valid-config-change.v1',taskId:t.id,decisionId:a.id,operationId:r.operationId,scope:a.chosenModel,digest:sha(expected[a.chosenModel])});
        const goal=changed[a.chosenModel]&&!!valid(expected[a.chosenModel])&&r.observation.at<=t.deadlineAt;assert.equal(op.state,goal?'goal-verified':'tool-completed');
        const cost=.2+.4*queryCount+1+.4+(goal?0:.5)+z.cpuMs*.001+z.elapsedMs*.0001,net=(goal?10:0)-cost;
        stat.goals+=Number(goal);stat.queries+=queryCount;stat.cost+=cost;stat.netValue+=net;stat.cpuMs+=z.cpuMs;stat.wallMs+=z.elapsedMs;stat.outsidePhaseCpuMs+=row.resources.outsidePhaseCpuMs;
        stat.budgetViolations+=Number(!row.resources.withinBudget||cost>3.3+1e-10);stat.deadlineFailures+=Number(r.observation.at>t.deadlineAt);stat.worldBrier+=scopes.reduce((sum,s)=>sum+(d.context.rawPredictions[s]-Number(changed[s]))**2,0)/4;stat.actionBrier+=(a.predictions[a.chosenModel]-Number(goal))**2;stat.informationBrier+=(q.predictions[chosen]-Number(goal))**2;
        if(!goal)stat.failures.push({taskId:t.id,selected:a.chosenModel,query:chosen,eligibleScopes:scopes.filter(s=>changed[s]&&valid(expected[s])),netValue:net});
        if(!isTrain)informationRows.push({world,step,id:q.id,context:structuredClone(q.context),behavior:structuredClone(q.behaviorProbabilities),queryAction,chosen,goal,queryCost:q.context.quotedCost,resourceCost:z.cpuMs*.001+z.elapsedMs*.0001,predictedGain:q.context.predictedGain[queryAction],prediction:q.predictions[chosen]});
        trace.push({priors:d.predictions,conditional:d.context.conditionalPredictions,chosen:a.chosenModel,query:chosen,netValue:net});
        if(isTrain||!['frozen','static'].includes(spec.mode))history.push(changed);
      }
      stat.worldBrier/=pre.length;stat.actionBrier/=pre.length;stat.informationBrier/=pre.length;
      if(isTrain){trainingEnd={...expected};trainingHistory=structuredClone(history);trainingRandom=policyRng;assert.equal(parent.learner.randomState,trainingRandom);training.push(stat);}else{stat.trainingAndEvaluationNetValue=stat.netValue+training[world].netValue;runs.push(stat);}
    }
  }
  assert.equal(m.runs.length,2);near(measuredCpu,m.measurement.taskCpuMs);near(measuredWall,m.measurement.taskWallMs);near(m.measurement.totalCpuMs,m.measurement.taskCpuMs+m.measurement.outsideTasksCpuMs);
  const totals=ids.map(caseId=>{const r=runs.filter(x=>x.caseId===caseId),sum=k=>r.reduce((n,x)=>n+x[k],0);return {caseId,...Object.fromEntries(['tasks','goals','queries','cost','netValue','cpuMs','wallMs','outsidePhaseCpuMs','budgetViolations','deadlineFailures','trainingAndEvaluationNetValue'].map(k=>[k,sum(k)])),worldBrier:sum('worldBrier')/2,actionBrier:sum('actionBrier')/2,informationBrier:sum('informationBrier')/2};});
  const settings={minESS:16,maxNormalizedWeight:.2,delta:.05};
  assert.deepEqual(p.randomization,{method:'crypto-uniform-48',queryProbability:.5,queryTarget:'max original predicted gain; candidate order breaks ties'});
  assert.deepEqual({minESS:p.analysis.minESS,maxNormalizedWeight:p.analysis.maxNormalizedWeight,delta:p.analysis.delta},settings);
  const informationEffect={pooled:estimateInformationEffect(informationRows,settings),worlds:[0,1].map(world=>({world,...estimateInformationEffect(informationRows.filter(r=>r.world===world),settings)}))};
  return {protocol:p.id,classification:p.classification,inference:p.inference,unit:'work-credit',independentScorerSha256:sha(fs.readFileSync(fileURLToPath(import.meta.url))),preRegisteredScorerSha256:m.sources['scripts/score-file-randomized-information.mjs'],withinTaskBudget:[...runs,...training].every(r=>r.budgetViolations===0),measurement:m.measurement,
    costScope:'whole task including unnamed CPU charged; final result serialization and orchestration after task boundary separately reported, not free or included in per-task budget',totals,informationEffect,training,runs,informationRows};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=process.argv[2]??'benchmarks/proactive/evidence-upgrade/phase3-batch4/experiment',report=scoreFileRandomizedInformation(root),file=path.join(root,'independent-score.json');if(fs.existsSync(file))throw new Error('preserve original score');fs.writeFileSync(file,JSON.stringify(report,null,2));console.log(JSON.stringify({withinTaskBudget:report.withinTaskBudget,totals:report.totals,informationEffect:report.informationEffect},null,2));
}
