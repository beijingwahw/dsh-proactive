// Diagnostic ONLY: changes no policy and issues no counterfactual reward claim.
// node scripts/audit-file-information-exposure.mjs DIR
import fs from 'node:fs';import path from 'node:path';
const root=path.resolve(process.argv[2]??'benchmarks/proactive/evidence-upgrade/phase3-batch1/experiment-v2');
const manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json')));if(!manifest.completed)throw new Error('experiment incomplete');
const load=(base,name)=>fs.readFileSync(path.join(base,name),'utf8').trim().split('\n').map(JSON.parse);
const decision=ps=>{
  const names=Object.keys(ps),utility=x=>.9*Math.max(...Object.values(x))+.1*Object.values(x).reduce((a,b)=>a+b,0)/names.length;
  const base=utility(ps),gains=Object.fromEntries(names.map(s=>[s,10.5*(ps[s]*utility({...ps,[s]:1})+(1-ps[s])*utility({...ps,[s]:0})-base)-.4]));
  return {query:Math.max(...Object.values(gains))>0,gains};
};
const runs=[];
for(const run of manifest.runs.filter(r=>r.caseId==='full-value')){
  const base=path.join(root,run.runId),pre=load(base,'before-information.jsonl'),post=load(base,'results.jsonl');
  const counts={s0:0,s1:0},rows=[];let exposures=0,previousAt;
  for(let i=0;i<pre.length;i++){
    const r=post[i].record,d=pre[i].decision,priorWindowProbability=Object.fromEntries(Object.entries(counts).map(([s,n])=>[s,(n+1)/(exposures+2)]));
    const diagnosticPredictions=Object.fromEntries(Object.entries(priorWindowProbability).map(([s,p])=>[s,p*d.context.conditionalPredictions[s]]));
    if(r.task.phase==='eval')rows.push({taskId:r.task.id,interObservationMs:previousAt===undefined?null:r.task.windowStart-previousAt,
      actualWorldPredictions:d.context.rawPredictions,actualJointPredictions:d.predictions,actualInformationChoice:r.information.decision.chosenModel,
      actualPredictedGain:r.information.decision.context.predictedGain,priorWindowProbability,diagnosticPredictions,diagnosticInformation:decision(diagnosticPredictions)});
    // Only completed, independently readable past windows are available here.
    for(const s of Object.keys(counts))if(r.baseline[s]!==r.observation.files[s])counts[s]++;
    exposures++;previousAt=r.observation.at;
  }
  runs.push({world:run.world,evaluationTasks:rows.length,actualQueries:rows.filter(r=>r.actualInformationChoice!=='none').length,
    diagnosticQueries:rows.filter(r=>r.diagnosticInformation.query).length,actualMeanWorldPrediction:rows.reduce((sum,r)=>sum+(r.actualWorldPredictions.s0+r.actualWorldPredictions.s1)/2,0)/rows.length,
    observedWindowChangeRate:Object.values(counts).reduce((a,b)=>a+b,0)/(exposures*2),rows});
}
const pairs=manifest.runs.filter(r=>r.caseId==='frozen-value').map(run=>{
  const a=load(path.join(root,run.runId),'before-information.jsonl').filter(r=>r.task.phase==='eval');
  const other=manifest.runs.find(r=>r.world===run.world&&r.caseId==='frozen-none'),b=load(path.join(root,other.runId),'before-information.jsonl').filter(r=>r.task.phase==='eval');
  return {world:run.world,tasks:a.length,differentConditionalPriors:a.filter((r,i)=>JSON.stringify(r.decision.context.conditionalPredictions)!==JSON.stringify(b[i].decision.context.conditionalPredictions)).length,
    conclusion:'these frozen policies had different training histories; their difference does not isolate immediate query value'};
});
const report={kind:'post-run diagnostic, not an evaluated policy',claim:'calendar-time hazard and conditional-on-task-window change are different targets; diagnostic uses past observed windows only',
  limitations:['no policy was deployed or rescored using diagnostic predictions','does not prove diagnostic predictions improve real goals or costs','frozen query/no-query controls differ in training histories; do not interpret them as a pure immediate-information intervention'],runs,frozenPairAudit:pairs};
const file=path.join(root,'exposure-audit.json');if(fs.existsSync(file))throw new Error('audit already exists');fs.writeFileSync(file,JSON.stringify(report,null,2));console.log(JSON.stringify({runs:runs.map(({rows,...r})=>r),frozenPairAudit:pairs},null,2));
