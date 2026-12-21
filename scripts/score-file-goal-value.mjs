// Independent score: no production verifier, learner, policy or reward imports.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {fileURLToPath} from 'node:url';
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const lines=file=>fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const scopes=['s0','s1','s2','s3'],modes=['full','frozen','reset','shuffled','static','value-frozen','world-frozen'],seeds=[501,602,703,804];
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-12,`numeric mismatch: ${a} versus ${b}`);
const keys=(value,expected)=>assert.deepEqual(Object.keys(value).sort(),[...expected].sort());
function validConfiguration(bytes){
  try{
    const x=JSON.parse(bytes.toString('utf8'));
    return x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')==='revision,schema,unit,value'
      &&x.schema==='config.v1'&&x.unit==='ms'&&Number.isSafeInteger(x.revision)&&x.revision>=0&&typeof x.value==='number'&&Number.isFinite(x.value)&&x.value>=0&&x.value<=1000;
  }catch{return false;}
}
export function scoreFileGoalValue(directory){
  const root=path.resolve(directory),manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'))),p=manifest.protocol;
  assert.equal(manifest.completed,true);assert.equal(p.id,'file-goal-value.v1');assert.equal(p.objective,'valid-config');
  assert.deepEqual(p.worldSeeds,seeds);assert.deepEqual(p.scopes,scopes);assert.deepEqual(p.modes,modes);assert.equal(p.policySeed,4103);
  assert.equal(p.trainTasks,16);assert.equal(p.evalTasks,64);assert.equal(p.windowMs,1000);assert.equal(p.deadlineSlackMs,100);
  assert.deepEqual(p.validProbability,{preferred:.9,other:.1});
  assert.deepEqual(p.tariff,{benefit:10,reasoning:.2,waitPerMs:.0001,action:1,verification:.4,failedGoal:.5});
  assert.deepEqual(p.budget,{unit:'work-credit',perTask:2.2,modelTokens:0,actionAttempts:1,verifications:1});
  const runs=[],choiceTraces=new Map(),seen=new Set();
  for(const run of manifest.runs){
    assert.ok(Number.isInteger(run.world)&&run.world>=0&&run.world<4&&modes.includes(run.mode));
    assert.equal(run.runId,`world-${run.world}-${run.mode}`);assert.ok(!seen.has(run.runId));seen.add(run.runId);
    const base=path.join(root,run.runId),preFile=path.join(base,'before-action.jsonl'),postFile=path.join(base,'results.jsonl');
    assert.equal(sha(fs.readFileSync(preFile)),run.beforeSha256);assert.equal(sha(fs.readFileSync(postFile)),run.resultsSha256);
    const pre=lines(preFile),post=lines(postFile),state=JSON.parse(fs.readFileSync(path.join(base,'state.json')));
    assert.equal(pre.length,80);assert.equal(post.length,80);assert.equal(state.operations.records.length,80);
    let random=seeds[run.world]>>>0,policyRandom=4103,staticChoice;
    const draw=()=>{random=(Math.imul(1664525,random)+1013904223)>>>0;return random/4294967296;};
    const expected=Object.fromEntries(scopes.map(s=>[s,Buffer.from(JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}))]));
    const m={world:run.world,mode:run.mode,tasks:0,goals:0,unknown:0,benefit:0,cost:0,netValue:0,jointGoalBrier:0,conditionalGoalBrier:0,worldBrier:0,actionMs:0,actionsOverLogicalSlack:0,failures:[]};
    const decisions=[];
    for(let step=0;step<80;step++){
      const r=post[step].record,d=pre[step].decision,start=200000+step*1000,phase=step<16?'train':'eval';
      assert.equal(pre[step].step,step);assert.equal(post[step].step,step);assert.deepEqual(d,r.decision);assert.deepEqual(pre[step].task,r.task);
      assert.deepEqual(r.task,{id:`${phase}-${String(step).padStart(3,'0')}`,phase,windowStart:start,windowEnd:start+1000,deadlineAt:start+1100});
      assert.equal(d.at,start);assert.equal(d.nodeId,r.task.id);assert.equal(d.taskType,'verified-file-change');assert.equal(d.policyVersion,`valid-config-change.v1/${run.mode}`);
      assert.deepEqual(d.candidates,scopes);assert.deepEqual(d.budget,{tokens:0,cost:null,wallClockMs:1100});
      const c=d.context;
      keys(c,['metric','predictionTarget','phase','mode','windowStart','windowEnd','deadlineAt','baselineDigests','rawPredictions','conditionalPredictions','expectedNetValue','resourceBudget']);
      assert.equal(c.metric,'valid-config-change.v1');assert.equal(c.predictionTarget,'changed-schema-valid-file-with-bound-manifest-by-deadline');
      assert.equal(c.phase,phase);assert.equal(c.mode,run.mode);assert.equal(c.windowStart,start);assert.equal(c.windowEnd,start+1000);assert.equal(c.deadlineAt,start+1100);
      assert.deepEqual(c.resourceBudget,{unit:'work-credit',total:2.2,modelTokens:0,actionAttempts:1});
      for(const object of [c.rawPredictions,c.conditionalPredictions,c.expectedNetValue,c.baselineDigests,d.predictions,d.behaviorProbabilities]){assert.ok(object);keys(object,scopes);}
      const accepted={};const preferred=(seeds[run.world]%4+(step>=16?1:0))%4;
      for(let s=0;s<4;s++){
        const name=scopes[s];assert.equal(c.baselineDigests[name],sha(expected[name]));assert.deepEqual(Buffer.from(r.baseline[name],'base64'),expected[name]);
        const valid=draw()<(s===preferred?.9:.1);
        expected[name]=Buffer.from(JSON.stringify({schema:'config.v1',revision:step+1,value:valid?42+s:-1,unit:'ms'}));
        assert.deepEqual(Buffer.from(r.observation.files[name],'base64'),expected[name]);accepted[name]=validConfiguration(expected[name]);assert.equal(accepted[name],valid);
        for(const q of [c.rawPredictions[name],c.conditionalPredictions[name],d.predictions[name]])assert.ok(Number.isFinite(q)&&q>=0&&q<=1);
        near(d.predictions[name],c.rawPredictions[name]*c.conditionalPredictions[name]);
        const q=d.predictions[name];near(c.expectedNetValue[name],10*q-.2-.1-1-.4-.5*(1-q));
      }
      let best=scopes.reduce((a,b)=>c.expectedNetValue[b]>c.expectedNetValue[a]?b:a);
      if(run.mode==='static'&&phase==='eval'){staticChoice??=best;best=staticChoice;}
      for(const scope of scopes)near(d.behaviorProbabilities[scope],.025+(scope===best?.9:0));
      policyRandom=(Math.imul(1664525,policyRandom)+1013904223)>>>0;const randomChoice=policyRandom/4294967296;let sum=0,chosen=scopes.at(-1);
      for(const scope of scopes){sum+=d.behaviorProbabilities[scope];if(randomChoice<sum){chosen=scope;break;}}assert.equal(chosen,d.chosenModel);
      const opId='op1.'+sha(JSON.stringify([`goal-world-${run.world}`,r.task.id,'verify-valid-config-v1']));assert.equal(r.operationId,opId);assert.equal(pre[step].operationId,opId);
      const op=state.operations.records.find(o=>o.id===opId);assert.ok(op);assert.equal(op.attempts.length,1);
      assert.equal(r.observation.at,start+1000);assert.ok(Number.isFinite(r.execution.elapsedMs)&&r.execution.elapsedMs>=0);
      const rawArtifact=fs.readFileSync(path.join(base,'artifacts',opId+'.json'),'utf8');assert.equal(rawArtifact,r.observation.artifact);
      const artifact=JSON.parse(rawArtifact);
      const bound=artifact.version==='valid-config-change.v1'&&artifact.taskId===r.task.id&&artifact.decisionId===d.id&&artifact.operationId===opId&&artifact.scope===chosen&&artifact.digest===sha(expected[chosen]);
      const changed=c.baselineDigests[chosen]!==sha(expected[chosen]);assert.equal(changed,true);
      const goal=bound&&accepted[chosen]&&r.observation.at<=r.task.deadlineAt;
      const cost=.2+.1+1+.4+(goal?0:.5);assert.ok(cost<=2.2+1e-12);
      if(step>=16){
        m.tasks++;m.goals+=Number(goal);m.benefit+=goal?10:0;m.cost+=cost;m.netValue+=(goal?10:0)-cost;m.actionMs+=r.execution.elapsedMs;m.actionsOverLogicalSlack+=Number(r.execution.elapsedMs>100);
        m.jointGoalBrier+=(d.predictions[chosen]-Number(goal))**2;m.conditionalGoalBrier+=(c.conditionalPredictions[chosen]-Number(accepted[chosen]))**2;
        m.worldBrier+=scopes.reduce((s,k)=>s+(1-c.rawPredictions[k])**2,0)/4;
        if(!goal)m.failures.push({taskId:r.task.id,chosen,validScopes:scopes.filter(k=>accepted[k]),conditionalForecast:c.conditionalPredictions[chosen]});
        decisions.push({chosen,probabilities:d.behaviorProbabilities,conditionalPredictions:c.conditionalPredictions});
      }
    }
    for(const key of ['jointGoalBrier','conditionalGoalBrier','worldBrier'])m[key]/=m.tasks;
    choiceTraces.set(run.runId,decisions);runs.push(m);
  }
  assert.equal(runs.length,28);for(let w=0;w<4;w++)for(const mode of modes)assert.ok(seen.has(`world-${w}-${mode}`));
  const totals=modes.map(mode=>{const subset=runs.filter(r=>r.mode===mode),sum=k=>subset.reduce((s,r)=>s+r[k],0);return {mode,tasks:sum('tasks'),goals:sum('goals'),unknown:sum('unknown'),benefit:sum('benefit'),cost:sum('cost'),netValue:sum('netValue'),jointGoalBrier:sum('jointGoalBrier')/4,conditionalGoalBrier:sum('conditionalGoalBrier')/4,worldBrier:sum('worldBrier')/4,actionMs:sum('actionMs'),actionsOverLogicalSlack:sum('actionsOverLogicalSlack')};});
  const comparisons=modes.filter(m=>m!=='full').map(mode=>({against:mode,worlds:[0,1,2,3].map(world=>{
    const full=runs.find(r=>r.world===world&&r.mode==='full'),other=runs.find(r=>r.world===world&&r.mode===mode),a=choiceTraces.get(`world-${world}-full`),b=choiceTraces.get(`world-${world}-${mode}`);
    return {world,netValueDifference:full.netValue-other.netValue,goalDifference:full.goals-other.goals,changedChoices:a.filter((x,i)=>x.chosen!==b[i].chosen).length,changedDistributions:a.filter((x,i)=>JSON.stringify(x.probabilities)!==JSON.stringify(b[i].probabilities)).length};
  })}));
  return {protocol:p.id,classification:p.classification,claimBoundary:p.claimBoundary,timeBase:p.timeBase,unit:'work-credit',independentScorerSha256:sha(fs.readFileSync(fileURLToPath(import.meta.url))),inference:p.inference,totals,comparisons,runs};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=process.argv[2]??'benchmarks/proactive/evidence-upgrade/phase2-batch7/experiment',report=scoreFileGoalValue(root);
  const file=path.join(root,'independent-score.json');if(fs.existsSync(file))throw new Error('score already exists; do not overwrite initial evidence');
  fs.writeFileSync(file,JSON.stringify(report,null,2));console.log(JSON.stringify({totals:report.totals,comparisons:report.comparisons},null,2));
}
