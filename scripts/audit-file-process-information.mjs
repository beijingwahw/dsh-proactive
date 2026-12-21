// Post-hoc mechanism diagnosis, not a new policy benefit experiment.
import fs from 'node:fs';import path from 'node:path';import {scoreFileHypothesisControl} from './score-file-hypothesis-control.mjs';
const root=path.resolve(process.argv[2]),score=scoreFileHypothesisControl(root),plan=JSON.parse(fs.readFileSync(path.join(root,'registered-plan.json'))),groups=[];
for(const w of plan.protocol.worlds){const records=JSON.parse(fs.readFileSync(path.join(root,w.id+'-mixture-value','state.json'))).records,rows=[];
 for(const r of records){const original=r.priorDecision,action=r.decision,q=r.information;if(q.decision.chosenModel==='none')continue;const i=Number(r.task.id.split('-').at(-1)),labels=plan.schedules[w.id][plan.protocol.sourceTasks+i],scopes=plan.protocol.scopes;
  const before=scopes.reduce((n,s,j)=>n+original.behaviorProbabilities[s]*Number(labels[j]),0),after=scopes.reduce((n,s,j)=>n+action.behaviorProbabilities[s]*Number(labels[j]),0);
  const variation=scopes.reduce((n,s)=>n+Math.abs(original.behaviorProbabilities[s]-action.behaviorProbabilities[s]),0)/2;
  rows.push({task:r.task.id,query:q.decision.chosenModel,queryQualified:q.observation.qualifies,predictedOneStepGain:q.decision.context.predictedGain[q.decision.chosenModel],sameHistoryOracleGoalBefore:before,sameHistoryOracleGoalAfter:after,oracleImmediateGainAfterQueryTariff:10.5*(after-before)-.4,policyTotalVariation:variation});
 }
 groups.push({world:w.id,queries:rows.length,unchangedDistribution:rows.filter(r=>r.policyTotalVariation<1e-12).length,qualifiedQueries:rows.filter(r=>r.queryQualified).length,predictedGainSum:rows.reduce((n,r)=>n+r.predictedOneStepGain,0),oracleImmediateGainAfterQueryTariffSum:rows.reduce((n,r)=>n+r.oracleImmediateGainAfterQueryTariff,0),rows});
}
const mixed=score.processLifetime.totals.find(r=>r.caseId==='mixture-value'),none=score.processLifetime.totals.find(r=>r.caseId==='mixture-none'),queries=score.totals.find(r=>r.caseId==='mixture-value').queries,net=mixed.netWorkerLifetime-none.netWorkerLifetime;
const report={classification:'post-hoc-synthetic-mechanism-diagnosis',notNewBenefitEvidence:true,observed:{goalDifference:mixed.goals-none.goals,netDifference:net,queryTariffDifference:queries*.4,otherCostDifference:10.5*(mixed.goals-none.goals)-queries*.4-net},groups,
 limitations:['Oracle diagnosis uses hidden fixed labels only after independent scoring, never as runtime input.','It compares pre-query and post-query distributions within the full policy actual history, assuming all alternative actions would finish on time.','It omits incremental CPU and counterfactual future learning; it is not longitudinal policy value or a new test of population benefit.','Fresh independent action draws and just two trajectories leave sampling uncertainty unresolved.']};
fs.writeFileSync(path.join(root,'information-cost-diagnosis.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,groups:groups.map(({rows,...g})=>g)},null,2));
