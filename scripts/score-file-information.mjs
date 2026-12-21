// Independent scorer: imports no production learner, policy, verifier, or reward code.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {fileURLToPath} from 'node:url';
const sha=x=>crypto.createHash('sha256').update(x).digest('hex'),read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const lines=f=>fs.readFileSync(f,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-8,`numeric mismatch ${a} versus ${b}`);
const keys=(x,expected)=>assert.deepEqual(Object.keys(x).sort(),[...expected].sort());
const contextKeys=['metric','predictionTarget','phase','mode','windowStart','windowEnd','deadlineAt','baselineDigests','rawPredictions','conditionalPredictions','expectedNetValue','informationPolicy','resourceBudget'];
const scopes=['s0','s1'],seeds=[9121,9278],caseIds=['full-value','full-none','frozen-value','frozen-none','reset-value','shuffled-value','static-none'];
function valid(b){try{const x=JSON.parse(b.toString('utf8'));return x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')==='revision,schema,unit,value'&&x.schema==='config.v1'&&x.unit==='ms'&&Number.isSafeInteger(x.revision)&&x.revision>=0&&typeof x.value==='number'&&Number.isFinite(x.value)&&x.value>=0&&x.value<=1000;}catch{return false;}}
function probabilities(ps){const best=scopes.reduce((a,b)=>ps[b]>ps[a]?b:a);return Object.fromEntries(scopes.map(s=>[s,.05+(s===best?.9:0)]));}
function information(prior,mode){
  const utility=ps=>scopes.reduce((sum,s)=>sum+ps[s]*probabilities(ps)[s],0),after={none:utility(prior)},gain={none:0};
  for(const s of scopes){after['inspect:'+s]=prior[s]*utility({...prior,[s]:1})+(1-prior[s])*utility({...prior,[s]:0});gain['inspect:'+s]=10.5*(after['inspect:'+s]-after.none)-.4;}
  const selected=mode==='none'?'none':Object.keys(gain).reduce((a,b)=>gain[b]>gain[a]?b:a);
  return {after,gain,selected};
}
export function scoreFileInformation(directory){
  const root=path.resolve(directory),m=read(path.join(root,'manifest.json')),p=m.protocol;
  assert.equal(m.completed,true);assert.equal(p.id,'file-information-real-clock.v2');assert.deepEqual(p.worldSeeds,seeds);assert.deepEqual(p.scopes,scopes);
  assert.equal(p.policySeed,5931);assert.equal(p.trainTasks,8);assert.equal(p.evalTasks,24);assert.equal(p.windowMs,1000);assert.equal(p.deadlineSlackMs,1000);assert.equal(p.planningLeadMs,400);
  assert.deepEqual(p.cases.map(c=>c.id),caseIds);assert.deepEqual(p.hostBudget,{cpuMs:500,wallMs:3000,credits:3.3,modelTokens:0,queryAttempts:1,actionAttempts:1});
  assert.deepEqual(p.tariff,{benefit:10,reasoning:.2,query:.4,action:1,verification:.4,failedGoal:.5,wallPerMs:.0001,cpuPerMs:.001});
  const seen=new Set(),runs=[],traces=new Map();let measuredCPU=0,measuredPhaseWall=0,maxClockDisagreementMs=0;
  for(const run of m.runs){
    assert.ok([0,1].includes(run.world)&&caseIds.includes(run.caseId));assert.equal(run.runId,`world-${run.world}-${run.caseId}`);assert.ok(!seen.has(run.runId));seen.add(run.runId);
    const base=path.join(root,run.runId),policy=p.cases.find(c=>c.id===run.caseId);
    assert.equal(policy.id,`${policy.mode}-${policy.information}`);assert.ok(['value','none'].includes(policy.information));
    for(const [name,hash] of Object.entries(run.files)){assert.ok(['before-information.jsonl','before-action.jsonl','results.jsonl','state.json'].includes(name));assert.equal(sha(fs.readFileSync(path.join(base,name))),hash);}
    const pre=lines(path.join(base,'before-information.jsonl')),action=lines(path.join(base,'before-action.jsonl')),post=lines(path.join(base,'results.jsonl')),state=read(path.join(base,'state.json'));
    assert.equal(pre.length,32);assert.equal(action.length,32);assert.equal(post.length,32);assert.equal(state.records.length,32);
    const stat={world:run.world,caseId:run.caseId,tasks:0,goals:0,queries:0,benefit:0,cost:0,netValue:0,priorBrier:0,actionBrier:0,worldBrier:0,cpuMs:0,wallMs:0,waitingAndSchedulingMs:0,budgetViolations:0,deadlineFailures:0,failures:[],allTaskBudgetViolations:0,allTaskCost:0,allTaskNetValue:0,allTaskGoals:0,allTaskQueries:0};
    let rng=seeds[run.world]>>>0,policyRng=5931,staticBest;
    const draw=()=>{rng=(Math.imul(1664525,rng)+1013904223)>>>0;return rng/4294967296;};
    const sample=ps=>{policyRng=(Math.imul(1664525,policyRng)+1013904223)>>>0;const u=policyRng/4294967296;return u<ps.s0?'s0':'s1';};
    let expected=Object.fromEntries(scopes.map(s=>[s,Buffer.from(JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}))]));const trace=[];
    for(let step=0;step<32;step++){
      const r=post[step].record,d=pre[step].decision,q=pre[step].information.decision,a=action[step].decision,t=r.task,z=post[step].resources;
      for(const line of [pre[step],action[step],post[step]])assert.equal(line.step,step);
      assert.equal(post[step].error,undefined);assert.deepEqual(r.priorDecision,d);assert.deepEqual(r.decision,a);assert.deepEqual(pre[step].task,t);assert.deepEqual(action[step].task,t);assert.deepEqual(pre[step].hostBudget,p.hostBudget);
      assert.deepEqual(r.information.decision,q);assert.deepEqual(action[step].information,r.information);assert.deepEqual(state.records[step],r);
      assert.equal(t.id,`${step<8?'train':'eval'}-${String(step).padStart(3,'0')}`);assert.equal(t.phase,step<8?'train':'eval');assert.equal(t.windowEnd-t.windowStart,1000);assert.equal(t.deadlineAt-t.windowEnd,1000);
      assert.ok(d.at>=z.phases.plan.startedAt&&d.at<=t.windowStart&&q.at>=d.at&&q.at<=t.windowStart);assert.ok(a.at>=t.windowEnd&&a.at<=z.phases.query.endedAt&&a.at<=t.deadlineAt);
      assert.equal(d.policyVersion,`valid-config-change.v1/${policy.mode}`);assert.equal(a.policyVersion,d.policyVersion);assert.equal(d.context.informationPolicy,policy.information);assert.equal(q.policyVersion,`file-information.v1/${policy.information}`);
      keys(d.context,contextKeys);keys(a.context,[...contextKeys,'priorDecisionId','informationDecisionId','observedRevision']);
      keys(q.context,['parentDecisionId','priorPredictions','predictedGain','quotedCost','unit','assumption','resourceBudget']);
      for(const receipt of [d,a]){
        assert.equal(receipt.nodeId,t.id);assert.equal(receipt.taskType,'verified-file-change');assert.deepEqual(receipt.candidates,scopes);
        const c=receipt.context;assert.equal(c.metric,'valid-config-change.v1');assert.equal(c.predictionTarget,'changed-schema-valid-file-with-bound-manifest-by-deadline');assert.equal(c.phase,t.phase);assert.equal(c.mode,policy.mode);
        assert.equal(c.windowStart,t.windowStart);assert.equal(c.windowEnd,t.windowEnd);assert.equal(c.deadlineAt,t.deadlineAt);
        for(const ps of [receipt.predictions,receipt.behaviorProbabilities,c.rawPredictions,c.conditionalPredictions,c.expectedNetValue,c.baselineDigests])keys(ps,scopes);
      }
      for(const field of ['baselineDigests','rawPredictions','conditionalPredictions','resourceBudget','informationPolicy'])assert.deepEqual(a.context[field],d.context[field]);
      assert.equal(q.context.quotedCost,.4);assert.equal(q.context.unit,'work-credit');assert.deepEqual(q.context.resourceBudget,d.context.resourceBudget);
      assert.deepEqual(d.context.resourceBudget,{unit:'work-credit',total:2.6,modelTokens:0,actionAttempts:1,informationAttempts:1});
      assert.equal(q.context.parentDecisionId,d.id);assert.deepEqual(q.context.priorPredictions,d.predictions);assert.equal(a.context.priorDecisionId,d.id);assert.equal(a.context.informationDecisionId,q.id);
      for(const s of scopes){
        assert.equal(d.context.baselineDigests[s],sha(expected[s]));assert.deepEqual(Buffer.from(r.baseline[s],'base64'),expected[s]);
        for(const value of [d.predictions[s],d.context.rawPredictions[s],d.context.conditionalPredictions[s]])assert.ok(Number.isFinite(value)&&value>=0&&value<=1);
        near(d.predictions[s],d.context.rawPredictions[s]*d.context.conditionalPredictions[s]);
        near(d.context.expectedNetValue[s],10.5*d.predictions[s]-2.2);
      }
      let best=scopes.reduce((a,b)=>d.predictions[b]>d.predictions[a]?b:a);
      if(policy.mode==='static'&&step>=8){staticBest??=best;best=staticBest;}
      const priorPolicy=Object.fromEntries(scopes.map(s=>[s,.05+(s===best?.9:0)]));assert.deepEqual(d.behaviorProbabilities,priorPolicy);assert.equal(d.chosenModel,sample(priorPolicy));
      const info=information(d.predictions,policy.information);
      // Equivalent independent summation can differ by a few ulps on tied VOI.
      // Validate optimal value and the real chosen propensity, not a fabricated
      // preferred tie. No substantive suboptimal query passes this tolerance.
      if(policy.information==='none')assert.equal(q.chosenModel,'none');
      else{assert.ok(Object.hasOwn(info.gain,q.chosenModel));near(info.gain[q.chosenModel],Math.max(...Object.values(info.gain)));}
      info.selected=q.chosenModel;
      for(const key of Object.keys(info.after)){near(q.predictions[key],info.after[key]);near(q.context.predictedGain[key],info.gain[key]);assert.equal(q.behaviorProbabilities[key],key===info.selected?1:0);}
      const preferred=(seeds[run.world]%2+(step>=8?1:0))%2;
      expected=Object.fromEntries(scopes.map((s,i)=>[s,Buffer.from(JSON.stringify({schema:'config.v1',revision:step+1,value:draw()<(i===preferred?.8:.2)?42+i:-1,unit:'ms'}))]));
      for(const s of scopes)assert.deepEqual(Buffer.from(r.observation.files[s],'base64'),expected[s]);
      const identity=occurrence=>'op1.'+sha(JSON.stringify([`${p.id}/${run.runId}`,t.id,occurrence]));
      assert.equal(r.operationId,identity('verify-valid-config-v1'));assert.equal(r.information.operationId,identity('inspect-config-v1'));
      const queryOp=state.operations.records.find(o=>o.id===r.information.operationId),actionOp=state.operations.records.find(o=>o.id===r.operationId);
      assert.ok(actionOp);assert.equal(actionOp.attempts.length,1);const queries=info.selected==='none'?0:1;assert.equal(r.information.attempts,queries);
      const postPredictions={...d.predictions};
      if(queries){
        assert.ok(queryOp);assert.equal(queryOp.attempts.length,1);assert.equal(queryOp.state,'effect-confirmed');const o=r.information.observation;
        assert.deepEqual(read(path.join(base,'artifacts',r.information.operationId+'.json')),o);assert.equal(o.decisionId,q.id);assert.equal(o.taskId,t.id);assert.equal(o.operationId,r.information.operationId);assert.equal(o.scope,info.selected.slice(8));assert.ok(o.at>=t.windowEnd&&o.at<=a.at);
        assert.deepEqual(Buffer.from(o.bytes,'base64'),expected[o.scope]);assert.equal(o.digest,sha(expected[o.scope]));assert.equal(o.qualifies,!!valid(expected[o.scope]));postPredictions[o.scope]=o.qualifies?1:0;
      }else{assert.equal(queryOp,undefined);assert.equal(r.information.observation,undefined);}
      assert.deepEqual(a.predictions,postPredictions);const actionPolicy=queries?probabilities(postPredictions):priorPolicy;assert.deepEqual(a.behaviorProbabilities,actionPolicy);assert.equal(a.chosenModel,sample(actionPolicy));
      for(const s of scopes)near(a.context.expectedNetValue[s],10.5*a.predictions[s]-2.2-.4*queries);
      const raw=fs.readFileSync(path.join(base,'artifacts',r.operationId+'.json'),'utf8');assert.equal(raw,r.observation.artifact);const artifact=JSON.parse(raw);
      const bound=artifact.version==='valid-config-change.v1'&&artifact.taskId===t.id&&artifact.decisionId===a.id&&artifact.operationId===r.operationId&&artifact.scope===a.chosenModel&&artifact.digest===sha(expected[a.chosenModel]);
      assert.ok(bound);assert.ok(r.observation.at>=z.phases.verify.startedAt&&r.observation.at<=z.phases.verify.endedAt);assert.ok(r.observation.at>=a.at);
      const goal=bound&&!!valid(expected[a.chosenModel])&&r.observation.at<=t.deadlineAt;
      assert.equal(actionOp.state,goal?'goal-verified':'tool-completed');
      let cpu=0,phaseWall=0;for(const phase of ['plan','query','action','verify']){
        const x=z.phases[phase];assert.ok(x&&x.error===undefined);assert.ok(x.endedAt>=x.startedAt&&x.elapsedMs>=0&&x.cpuUserUs>=0&&x.cpuSystemUs>=0);
        near(x.cpuMs,(x.cpuUserUs+x.cpuSystemUs)/1000);cpu+=x.cpuMs;phaseWall+=x.elapsedMs;
        // The readings are not simultaneous: CPU sampling and scheduler pauses
        // occur between monotonic duration and the second calendar timestamp.
        maxClockDisagreementMs=Math.max(maxClockDisagreementMs,Math.abs(x.elapsedMs-(x.endedAt-x.startedAt)));
      }
      near(cpu,z.cpuMs);near(phaseWall,z.phaseWallMs);near(z.waitingAndSchedulingMs,z.elapsedMs-phaseWall);assert.ok(z.waitingAndSchedulingMs>=0);
      measuredCPU+=cpu;measuredPhaseWall+=phaseWall;
      assert.ok(z.elapsedMs>=1000);assert.ok(z.phases.query.startedAt>=z.phases.plan.endedAt&&z.phases.action.startedAt>=z.phases.query.endedAt&&z.phases.verify.startedAt>=z.phases.action.endedAt);
      // Recompute from raw task result and measured resources. Ignore r.verdict,
      // all agent quality fields, and runtime fixed-tariff netValue.
      const cost=.2+.4*queries+1+.4+(goal?0:.5)+z.elapsedMs*.0001+cpu*.001,net=(goal?10:0)-cost;
      const violation=cpu>500||z.elapsedMs>3000||cost>3.3+1e-12;stat.allTaskBudgetViolations+=Number(violation);
      stat.allTaskCost+=cost;stat.allTaskNetValue+=net;stat.allTaskGoals+=Number(goal);stat.allTaskQueries+=queries;
      if(step>=8){
        stat.tasks++;stat.goals+=Number(goal);stat.queries+=queries;stat.benefit+=goal?10:0;stat.cost+=cost;stat.netValue+=net;stat.cpuMs+=cpu;stat.wallMs+=z.elapsedMs;stat.waitingAndSchedulingMs+=z.waitingAndSchedulingMs;
        stat.budgetViolations+=Number(violation);stat.deadlineFailures+=Number(r.observation.at>t.deadlineAt);stat.priorBrier+=scopes.reduce((sum,s)=>sum+(d.predictions[s]-Number(!!valid(expected[s])))**2,0)/2;stat.actionBrier+=(a.predictions[a.chosenModel]-Number(goal))**2;
        stat.worldBrier+=scopes.reduce((sum,s)=>sum+(d.context.rawPredictions[s]-1)**2,0)/2;
        if(!goal)stat.failures.push({taskId:t.id,chosen:a.chosenModel,queried:info.selected,validScopes:scopes.filter(s=>valid(expected[s])),deadline:r.observation.at>t.deadlineAt,cost});
        trace.push({taskId:t.id,chosen:a.chosenModel,query:info.selected,predictedGain:info.gain[info.selected],netValue:net});
      }
    }
    for(const key of ['priorBrier','actionBrier','worldBrier'])stat[key]/=24;runs.push(stat);traces.set(run.runId,trace);
  }
  assert.equal(runs.length,14);for(let world=0;world<2;world++)for(const id of caseIds)assert.ok(seen.has(`world-${world}-${id}`));
  near(measuredCPU,m.measurement.policyOwnedCpuMs);near(measuredPhaseWall,m.measurement.policyOwnedPhaseWallMs);
  assert.ok(m.measurement.excludedCpuMs>=0);near(m.measurement.totalCpuMs,m.measurement.policyOwnedCpuMs+m.measurement.excludedCpuMs);
  const totals=caseIds.map(caseId=>{const items=runs.filter(r=>r.caseId===caseId),sum=k=>items.reduce((s,r)=>s+r[k],0);return {caseId,...Object.fromEntries(['tasks','goals','queries','cost','netValue','cpuMs','wallMs','waitingAndSchedulingMs','budgetViolations','deadlineFailures','allTaskBudgetViolations','allTaskCost','allTaskNetValue','allTaskGoals','allTaskQueries'].map(k=>[k,sum(k)])),...Object.fromEntries(['priorBrier','actionBrier','worldBrier'].map(k=>[k,sum(k)/2]))};});
  const pairs=[['full-value','full-none'],['frozen-value','frozen-none'],['full-value','frozen-value'],['full-value','reset-value'],['full-value','shuffled-value'],['full-value','static-none']];
  const comparisons=pairs.map(([a,b])=>({a,b,worlds:[0,1].map(world=>{
    const left=runs.find(r=>r.world===world&&r.caseId===a),right=runs.find(r=>r.world===world&&r.caseId===b),x=traces.get(`world-${world}-${a}`),y=traces.get(`world-${world}-${b}`);
    return {world,netValueDifference:left.netValue-right.netValue,goalDifference:left.goals-right.goals,changedActions:x.filter((v,i)=>v.chosen!==y[i].chosen).length,perTask:x.map((v,i)=>({taskId:v.taskId,predictedInformationGain:v.predictedGain,netDifference:v.netValue-y[i].netValue}))};
  })}));
  return {protocol:p.id,classification:p.classification,claimBoundary:p.claimBoundary,unit:'work-credit',inference:p.inference,
    independentScorerSha256:sha(fs.readFileSync(fileURLToPath(import.meta.url))),preRegisteredScorerSha256:m.sources['scripts/score-file-information.mjs'],
    scorerAmendment:'post-run fixes: independent clocks need no artificial 4ms equality; reject extra context fields; recompute all-resource aggregates; original data and tariff unchanged; initial rejection retained',
    withinBudget:runs.every(r=>r.allTaskBudgetViolations===0),budgetScope:'measured policy phases and total wall only; complete per-task CPU attribution is not established',
    costScope:{outsidePhaseCpuMs:m.measurement.excludedCpuMs,outsidePhaseCpuCostUpperBound:m.measurement.excludedCpuMs*.001,
      explanation:'outside-phase CPU includes controller, journals, final recovery and potentially background work during waiting; not attributable per task; displayed net returns exclude it, not proof that it was free'},
    maxClockDisagreementMs,measurement:m.measurement,totals,comparisons,runs};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=process.argv[2]??'benchmarks/proactive/evidence-upgrade/phase3-batch1/experiment-v2',report=scoreFileInformation(root),file=path.join(root,'independent-score.json');
  if(fs.existsSync(file))throw new Error('score already exists; preserve original evidence');fs.writeFileSync(file,JSON.stringify(report,null,2));console.log(JSON.stringify({withinBudget:report.withinBudget,totals:report.totals,comparisons:report.comparisons.map(c=>({...c,worlds:c.worlds.map(({perTask,...w})=>w)}))},null,2));
}
