// Independent fixed-task scorer. No production domain, learner or verifier imports.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';
const sha=x=>crypto.createHash('sha256').update(x).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p)),lines=p=>fs.readFileSync(p,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
const bytes=(revision,valid,i)=>Buffer.from(JSON.stringify({schema:'config.v1',revision,value:revision===0?1:valid?42+i:-1,unit:'ms'})).toString('base64');
const digest=b=>{const v=Buffer.from(b,'base64');assert.equal(v.toString('base64'),b);assert.ok(v.length<=65536);return sha(v);};
function probability(d,scopes){assert.deepEqual(d.candidates,scopes);assert.ok(d.behaviorProbabilities&&typeof d.behaviorProbabilities==='object');let sum=0;for(const s of scopes){const p=d.predictions[s],q=d.behaviorProbabilities[s];assert.ok(Number.isFinite(p)&&p>=0&&p<=1&&Number.isFinite(q)&&q>=0&&q<=1);sum+=q;}assert.ok(Math.abs(sum-1)<1e-12);assert.ok(d.behaviorProbabilities[d.chosenModel]>0);}
function numericMap(value,keys,min,max){assert.deepEqual(Object.keys(value).sort(),[...keys].sort());for(const v of Object.values(value))assert.ok(typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max);}
function resources(r,budget){
  assert.deepEqual(r.budget,budget);const cpuMs=(r.end.cpu.user+r.end.cpu.system-r.start.cpu.user-r.start.cpu.system)/1000,wallMs=r.end.wall-r.start.wall;
  assert.ok(cpuMs>=0&&wallMs>=0&&Number.isFinite(cpuMs)&&Number.isFinite(wallMs));assert.ok(Math.abs(cpuMs-r.cpuMs)<1e-7&&Math.abs(wallMs-r.elapsedMs)<1e-7);
  let cpu=0,wall=0,last=r.start.wall;for(const p of r.phases){assert.ok(p.start.wall>=last&&p.end.wall>=p.start.wall&&p.end.wall<=r.end.wall);last=p.end.wall;cpu+=(p.end.cpu.user+p.end.cpu.system-p.start.cpu.user-p.start.cpu.system)/1000;wall+=p.end.wall-p.start.wall;}
  assert.ok(cpu<=cpuMs+1e-6&&wall<=wallMs+1e-6);return {cpuMs,wallMs,withinBudget:cpuMs<=budget.cpuMs&&wallMs<=budget.wallMs,cost:.001*cpuMs+.0001*wallMs};
}
export function scoreFileSkillTransfer(root){
  const m=read(path.join(root,'manifest.json')),plan=read(path.join(root,'registered-plan.json')),p=plan.protocol;
  assert.equal(sha(fs.readFileSync(path.join(root,'registered-plan.json'))),m.planHash);assert.deepEqual(m.protocol,p);assert.equal(m.registeredAt,plan.registeredAt);
  for(const [file,hash]of Object.entries(plan.sources))assert.equal(sha(fs.readFileSync(path.join(root,'source-snapshot',file))),hash);
  assert.equal(p.classification,'synthetic-mechanism-with-real-file-execution');assert.equal(p.information,'none');assert.equal(m.completed,true,'incomplete fixed experiment is not identifiable');
  let rng=p.controllerSeed>>>0;const draw=()=>{rng=(Math.imul(1664525,rng)+1013904223)>>>0;return rng/2**32;};
  const schedule=Array.from({length:p.sourceTasks+p.targetTasks},(_,i)=>p.scopes.map((_,j)=>({changed:true,valid:draw()<(i<p.sourceTasks+p.targetSwitchAt?p.sourceValidProbability:p.targetLateValidProbability)[j]})));
  assert.deepEqual(plan.schedule,schedule);const ids=new Set(),decisions=new Set();
  const contextKeys=['metric','predictionTarget','phase','mode','windowStart','windowEnd','deadlineAt','baselineDigests','rawPredictions','conditionalPredictions','expectedNetValue','worldForecastTarget','windowForecast','parameterAt','informationPolicy','resourceBudget'];
  function run(id,count,phase,offset){
    const dir=path.join(root,id),before=lines(path.join(dir,'before-information.jsonl')),actions=lines(path.join(dir,'before-action.jsonl')),rows=lines(path.join(dir,'results.jsonl')),state=read(path.join(dir,'state.json'));
    assert.equal(rows.length,count);assert.equal(before.length,count);assert.equal(actions.length,count);assert.equal(state.records.length,count);assert.equal(state.config.tenantId,`${p.id}/${id}`);
    let total={id,tasks:count,goals:0,queries:0,attempts:0,cpuMs:0,wallMs:0,net:0,jointBrier:0,worldBrier:0,actionBrier:0,withinBudget:true},previousAt=plan.registeredAt;
    for(let i=0;i<count;i++){
      const row=rows[i],r=row.record,d=r.priorDecision,actual=r.decision,info=r.information,t=r.task;assert.equal(row.i,i);assert.equal(before[i].i,i);assert.equal(actions[i].i,i);assert.equal(row.error,undefined);
      assert.equal(t.id,`${id}-${phase}-${i}`);assert.equal(t.phase,phase);assert.ok(!ids.has(t.id));ids.add(t.id);
      for(const receipt of [d,actual,info.decision]){assert.ok(!decisions.has(receipt.id));decisions.add(receipt.id);assert.ok(receipt.at>=previousAt);}
      assert.ok(d.at<=t.windowStart&&t.windowEnd-t.windowStart===1000&&t.deadlineAt===t.windowStart+2000&&actual.at>=t.windowEnd&&actual.at<=t.deadlineAt);
      assert.deepEqual(before[i].task,t);assert.deepEqual(before[i].decision,d);assert.deepEqual(actions[i].decision,actual);assert.deepEqual(before[i].information.decision,info.decision);assert.deepEqual(actions[i].information,info);assert.deepEqual(before[i].budget,p.budget);
      assert.deepEqual(Object.keys(d.context).sort(),[...contextKeys,...(state.skill?['skill']:[])].sort());assert.equal(d.context.metric,'valid-config-change.v1');assert.equal(d.context.phase,phase);
      assert.deepEqual(Object.keys(actual.context).sort(),[...contextKeys,'priorDecisionId','informationDecisionId','observedRevision',...(state.skill?['skill']:[])].sort());
      for(const receipt of [d,actual]){
        const c=receipt.context,w=c.windowForecast;assert.deepEqual(Object.keys(w).sort(),['context','horizonMs','at','priorAlpha','priorBeta','maxRecent','predictions','samples'].sort());
        assert.equal(w.context,'file-task/1000');assert.equal(w.horizonMs,1000);assert.equal(w.at,t.windowStart);assert.equal(w.priorAlpha,1);assert.equal(w.priorBeta,1);assert.equal(w.maxRecent,32);
        numericMap(w.predictions,p.scopes,0,1);numericMap(w.samples,p.scopes,0,32);numericMap(c.rawPredictions,p.scopes,0,1);numericMap(c.conditionalPredictions,p.scopes,0,1);numericMap(c.expectedNetValue,p.scopes,-10,10);
        assert.deepEqual(c.rawPredictions,w.predictions);assert.deepEqual(c.resourceBudget,{unit:'work-credit',total:2.6,modelTokens:0,actionAttempts:1,informationAttempts:1});
        if(state.skill){assert.deepEqual(c.skill,{id:state.skill.id,digest:state.skill.digest,sourceTenant:state.skill.source.config.tenantId,sourceCutoff:state.skill.source.records.at(-1).observation.at,resourceBudget:p.budget});assert.ok(d.at>=state.skill.createdAt&&d.at<state.skill.validUntil);}
      }
      probability(d,p.scopes);probability(actual,p.scopes);const expected=Object.fromEntries(p.scopes.map((s,j)=>[s,bytes(i+1,schedule[offset+i][j].valid,j)]));
      const baseline=Object.fromEntries(p.scopes.map((s,j)=>[s,i===0?bytes(0,true,j):bytes(i,schedule[offset+i-1][j].valid,j)]));assert.deepEqual(r.baseline,baseline);assert.deepEqual(r.observation.files,expected);
      assert.deepEqual(d.context.baselineDigests,Object.fromEntries(p.scopes.map(s=>[s,digest(baseline[s])])));
      const operationId='op1.'+sha(JSON.stringify([state.config.tenantId,t.id,'verify-valid-config-v1']));assert.equal(r.operationId,operationId);const op=state.operations.records.find(o=>o.id===operationId);assert.equal(op.attempts.length,1);
      assert.ok(['tool-completed','effect-confirmed','goal-verified'].includes(op.state));const artifact=fs.readFileSync(path.join(dir,'artifacts',operationId+'.json'),'utf8');assert.equal(artifact,r.observation.artifact);
      const a=JSON.parse(artifact);assert.deepEqual(a,{version:'valid-config-change.v1',taskId:t.id,decisionId:actual.id,operationId,scope:actual.chosenModel,digest:digest(expected[actual.chosenModel])});
      let queries=0;if(info.decision.chosenModel!=='none'){
        const q=state.operations.records.find(o=>o.id===info.operationId);assert.equal(q.attempts.length,1);assert.equal(q.state,'effect-confirmed');queries=1;
        const o=JSON.parse(fs.readFileSync(path.join(dir,'artifacts',info.operationId+'.json')));assert.deepEqual(o,info.observation);assert.equal(o.bytes,expected[o.scope]);assert.equal(o.digest,digest(o.bytes));assert.equal(o.qualifies,schedule[offset+i][p.scopes.indexOf(o.scope)].valid);
      }else{assert.equal(info.observation,undefined);assert.equal(info.attempts,0);}if(phase==='eval')assert.equal(queries,0);
      const changed=digest(baseline[actual.chosenModel])!==digest(expected[actual.chosenModel]),valid=schedule[offset+i][p.scopes.indexOf(actual.chosenModel)].valid;
      const goal=changed&&valid&&r.observation.at<=t.deadlineAt;assert.ok(r.observation.at>=actual.at);previousAt=r.observation.at;
      const used=resources(row.resources,p.budget);total.cpuMs+=used.cpuMs;total.wallMs+=used.wallMs;total.withinBudget&&=used.withinBudget;total.goals+=+goal;total.queries+=queries;total.attempts++;
      total.net+=10*goal-.2-.4*queries-1-.4-.5*!goal-used.cost;
      // The model's original numbers are scored directly; no learner is rerun here.
      for(let j=0;j<p.scopes.length;j++){const s=p.scopes[j];total.jointBrier+=(d.predictions[s]-Number(schedule[offset+i][j].valid))**2;total.worldBrier+=(d.context.rawPredictions[s]-1)**2;}
      total.actionBrier+=(actual.predictions[actual.chosenModel]-Number(goal))**2;
    }
    total.jointBrier/=count*p.scopes.length;total.worldBrier/=count*p.scopes.length;total.actionBrier/=count;return total;
  }
  const source=run('source',p.sourceTasks,'train',0),skill=read(path.join(root,'skill.json')),training=read(path.join(root,'source','training-state.json'));assert.deepEqual(skill.source,training);assert.equal(skill.source.records.length,p.sourceTasks);
  const compilation=resources(m.compilation,p.budget);const runs=p.cases.map(c=>{
    const result=run(c.id,p.targetTasks,'eval',p.sourceTasks),entry=m.runs.find(r=>r.id===c.id),start=read(path.join(root,c.id,'target-start.json')),setup=resources(entry.setup,p.budget);
    assert.deepEqual(start.records,[]);assert.deepEqual(start.operations.records,[]);assert.deepEqual(start.goals,[]);assert.equal(start.config.mode,c.mode);
    if(c.transfer){assert.deepEqual(start.skill,skill);assert.deepEqual(start.learner,{...training.learner,randomState:p.policySeed+1,staticArm:null});}else assert.equal(start.skill,undefined);
    const setupCost=setup.cost+(c.transfer?compilation.cost:0);return {...result,setupCost,netAfterSetup:result.net-setupCost,netIncludingCommonTraining:result.net-setupCost+source.net,withinBudget:result.withinBudget&&setup.withinBudget&&(!c.transfer||compilation.withinBudget)&&source.withinBudget};
  });
  const full=runs.find(r=>r.id==='full'),comparisons=runs.filter(r=>r!==full).map(r=>({comparison:`full-${r.id}`,goalDifference:full.goals-r.goals,netDifference:full.netAfterSetup-r.netAfterSetup}));
  return {version:'independent-file-skill-transfer.v1',classification:p.classification,identifiableFixedSuite:true,populationBenefitIdentifiable:false,automaticPromotion:false,allWithinBudget:runs.every(r=>r.withinBudget),source,runs,comparisons,
    outsideEnvelopes:m.measurement,limitations:['One fixed synthetic trajectory with real file effects, not natural deployment or cross-domain transfer.','No information acquisition treatment: queries are disabled during target evaluation to test reliance on history.','Cold pays common training but discards its state; this is an ablation, not an optimized no-training deployment.','Per-case net includes full task envelopes and import/compilation. Whole-process work outside these envelopes is separately reported and is not silently treated as free.','No confidence interval, policy promotion or general causal advantage from this small dependent trajectory.']};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const root=path.resolve(process.argv[2]),report=scoreFileSkillTransfer(root);fs.writeFileSync(path.join(root,'independent-score.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
