// Independent scorer: imports NO policy, verifier, learning, ledger or reward code.
// Recreates fixed tasks/world bytes and recomputes metrics; ignores agent verdicts.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const rows=file=>fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
export function scoreFileExperiment(dir){
  const root=path.resolve(dir),manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'))),p=manifest.protocol;
  assert.equal(manifest.completed,true);assert.equal(p.id,'verified-file-learning.v1');
  // Fixed score contract, independently stated. A run cannot buy a better result
  // by editing its output's tariff or reported reward.
  assert.deepEqual(p.tariff,{benefit:10,reasoning:0.2,waitPerMs:0.0001,action:1,verification:0.4,failedGoal:0.5});
  assert.equal(p.windowMs,1000);assert.equal(p.budget.perTask,2.2);
  assert.deepEqual(p.worldSeeds,[41,73,107,151]);assert.equal(p.trainTasks,16);assert.equal(p.evalTasks,48);
  assert.deepEqual(p.scopes,['s0','s1','s2','s3']);assert.deepEqual(p.modes,['full','frozen','reset','shuffled','static']);
  const seen=new Set(),runs=[];
  for(const run of manifest.runs){
    assert.ok(!seen.has(run.runId));seen.add(run.runId);
    const base=path.join(root,run.runId),decisions=rows(path.join(base,'before-action.jsonl')),outcomes=rows(path.join(base,'results.jsonl'));
    assert.equal(hash(fs.readFileSync(path.join(base,'before-action.jsonl'))),run.decisionSha256);assert.equal(hash(fs.readFileSync(path.join(base,'results.jsonl'))),run.resultsSha256);
    assert.equal(decisions.length,64);assert.equal(outcomes.length,64);
    const state=JSON.parse(fs.readFileSync(path.join(base,'state.json'))),expectedFiles=Object.fromEntries(p.scopes.map(s=>[s,Buffer.from(`initial:${s}`)]));
    let rng=p.worldSeeds[run.world]>>>0,policyRng=4103;const rand=()=>{rng=(Math.imul(1664525,rng)+1013904223)>>>0;return rng/4294967296;};
    const metrics={world:run.world,mode:run.mode,tasks:0,goals:0,unknown:0,benefit:0,cost:0,netValue:0,goalBrier:0,worldBrier:0,actionMs:0,failures:[]};
    for(let step=0;step<64;step++){
      const d=decisions[step],r=outcomes[step].record,before=Object.fromEntries(p.scopes.map(s=>[s,hash(expectedFiles[s])]));
      assert.equal(d.step,step);assert.equal(outcomes[step].step,step);assert.deepEqual(d.decision,r.decision);assert.deepEqual(d.task,r.task);
      const expectedPhase=step<16?'train':'eval',start=100000+1000*step;
      assert.deepEqual(r.task,{id:`${expectedPhase}-${String(step).padStart(3,'0')}`,phase:expectedPhase,windowStart:start,windowEnd:start+1000,deadlineAt:start+1100});
      assert.equal(r.decision.at,start);assert.deepEqual(r.decision.candidates,p.scopes);assert.equal(r.decision.policyVersion,`file-change.v1/${run.mode}`);
      const context=r.decision.context;
      assert.deepEqual(Object.keys(context).sort(),['metric','predictionTarget','phase','mode','windowStart','windowEnd','deadlineAt','baselineDigests','rawPredictions','resourceBudget'].sort());
      assert.equal(context.metric,'file-change.v1');assert.equal(context.predictionTarget,'changed-file-with-valid-manifest-by-deadline');
      assert.equal(context.phase,expectedPhase);assert.equal(context.mode,run.mode);assert.equal(context.windowStart,start);assert.equal(context.windowEnd,start+1000);assert.equal(context.deadlineAt,start+1100);
      assert.deepEqual(context.resourceBudget,{unit:'work-credit',total:2.2,modelTokens:0,actionAttempts:1});
      assert.deepEqual(r.decision.budget,{tokens:0,cost:null,wallClockMs:1100});
      assert.deepEqual(Object.keys(context.rawPredictions).sort(),p.scopes);assert.deepEqual(Object.keys(r.decision.predictions).sort(),p.scopes);
      assert.deepEqual(r.decision.context.baselineDigests,before);
      const hot=(p.worldSeeds[run.world]%4+(step>=16?1:0))%4,changed={};
      for(let s=0;s<4;s++){
        const change=rand()<(s===hot?0.88:0.08);if(change)expectedFiles[p.scopes[s]]=Buffer.from(`revision:${step}:${s}`);
        changed[p.scopes[s]]=change;
        assert.deepEqual(Buffer.from(r.observation.files[p.scopes[s]],'base64'),expectedFiles[p.scopes[s]]);
        assert.equal(hash(Buffer.from(r.baseline[p.scopes[s]],'base64')),before[p.scopes[s]]);
      }
      const expectedOp='op1.'+hash(JSON.stringify([`world-${run.world}`,r.task.id,'verify-window-v1']));
      assert.equal(r.operationId,expectedOp);assert.equal(d.operationId,expectedOp);
      const op=state.operations.records.find(o=>o.id===expectedOp);assert.ok(op);assert.equal(op.attempts.length,1);
      let a;try{a=JSON.parse(r.observation.artifact);}catch{}
      const selected=r.decision.chosenModel;
      assert.ok(p.scopes.includes(selected));const ps=r.decision.behaviorProbabilities;assert.ok(ps);
      assert.deepEqual(Object.keys(ps).sort(),p.scopes);
      assert.ok(Object.values(ps).every(x=>Number.isFinite(x)&&x>=0&&x<=1));
      assert.equal(Object.values(ps).filter(x=>x===0.925).length,1);assert.equal(Object.values(ps).filter(x=>x===0.025).length,3);
      assert.ok(Math.abs(Object.values(ps).reduce((s,x)=>s+x,0)-1)<1e-12);assert.ok(ps[selected]>0);
      policyRng=(Math.imul(1664525,policyRng)+1013904223)>>>0;const draw=policyRng/4294967296;let cumulative=0,sampled=p.scopes.at(-1);
      for(const scope of p.scopes){cumulative+=ps[scope];if(draw<cumulative){sampled=scope;break;}}assert.equal(sampled,selected);
      let verified=null;
      if(a)verified=a.version==='file-change.v1'&&a.taskId===r.task.id&&a.decisionId===r.decision.id&&a.operationId===expectedOp&&a.scope===selected
        &&a.digest===hash(expectedFiles[selected])&&r.observation.at>=start+1000&&r.observation.at<=start+1100&&changed[selected];
      // Also read the actual artifact retained on disk, not just a claimed result.
      assert.equal(fs.readFileSync(path.join(base,'artifacts',`${expectedOp}.json`),'utf8'),r.observation.artifact);
      const cost=0.2+0.0001*1000+1+0.4+(verified===false?0.5:0);assert.ok(cost<=2.2+1e-12);
      if(step>=16){metrics.tasks++;metrics.cost+=cost;metrics.actionMs+=r.execution.elapsedMs;
        if(verified===null)metrics.unknown++;
        else{
          const y=verified?1:0;metrics.goals+=y;metrics.benefit+=10*y;metrics.netValue+=10*y-cost;
          const forecast=r.decision.predictions[selected];assert.ok(Number.isFinite(forecast)&&forecast>=0&&forecast<=1);metrics.goalBrier+=(forecast-y)**2;
          if(!verified)metrics.failures.push({taskId:r.task.id,chosen:selected,changedScopes:p.scopes.filter(s=>changed[s])});
        }
        for(const scope of p.scopes){const q=r.decision.context.rawPredictions[scope];assert.ok(Number.isFinite(q)&&q>=0&&q<=1);metrics.worldBrier+=(q-Number(changed[scope]))**2/4;}
      }
    }
    metrics.goalBrier/=metrics.tasks-metrics.unknown;metrics.worldBrier/=metrics.tasks;runs.push(metrics);
  }
  assert.equal(runs.length,20);
  for(let w=0;w<4;w++)for(const mode of p.modes)assert.equal(runs.filter(r=>r.world===w&&r.mode===mode).length,1);
  const totals=p.modes.map(mode=>{
    const selected=runs.filter(r=>r.mode===mode),sum=k=>selected.reduce((s,r)=>s+r[k],0);
    return {mode,tasks:sum('tasks'),goals:sum('goals'),unknown:sum('unknown'),benefit:sum('benefit'),cost:sum('cost'),netValue:sum('netValue'),goalBrier:sum('goalBrier')/4,worldBrier:sum('worldBrier')/4,actionMs:sum('actionMs')};
  });
  const paired=p.modes.filter(m=>m!=='full').map(mode=>({against:mode,differences:runs.filter(r=>r.mode==='full').map(r=>({world:r.world,netValue:r.netValue-runs.find(b=>b.world===r.world&&b.mode===mode).netValue}))}));
  return {protocol:p.id,classification:p.classification,claimBoundary:p.claimBoundary,independentScorer:true,
    scorerSha256:hash(fs.readFileSync(fileURLToPath(import.meta.url))),unit:'work-credit',inference:p.inference,totals,paired,runs};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const dir=process.argv[2]??'benchmarks/proactive/evidence-upgrade/phase2-batch6/experiment',report=scoreFileExperiment(dir);
  // Keep the initial scoring artifact when adding stricter input validation.
  const output=path.join(dir,'independent-score.json');
  fs.writeFileSync(fs.existsSync(output)?path.join(dir,'independent-score-rechecked.json'):output,JSON.stringify(report,null,2));console.log(JSON.stringify({totals:report.totals,paired:report.paired},null,2));
}
