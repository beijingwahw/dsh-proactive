// Diagnostic from already independently scored observations; no new policy score.
import fs from 'node:fs';import path from 'node:path';
const root=path.resolve(process.argv[2]??'benchmarks/proactive/evidence-upgrade/phase3-batch2/experiment-v2'),m=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'))),score=JSON.parse(fs.readFileSync(path.join(root,'independent-score.json')));
if(!m.completed)throw new Error('incomplete experiment');const load=(base,name)=>fs.readFileSync(path.join(base,name),'utf8').trim().split('\n').map(JSON.parse);
const rows=[];
for(const run of m.runs){
  const base=path.join(root,run.runId),pre=load(base,'before-information.jsonl'),post=load(base,'results.jsonl');let chosenForecastGain=0,policyProbabilityChange=0,queryFees=0;
  for(let i=0;i<post.length;i++){
    const r=post[i].record,d=pre[i].decision,q=r.information.decision;chosenForecastGain+=q.context.predictedGain[q.chosenModel];queryFees+=.4*r.information.attempts;
    // Descriptive reweighting of known fixed-file labels, not a counterfactual
    // verification of a second action or its latency/cost under a new policy.
    for(const s of d.candidates){let valid=false;try{const x=JSON.parse(Buffer.from(r.observation.files[s],'base64').toString());valid=x.schema==='config.v1'&&x.unit==='ms'&&Number.isFinite(x.value)&&x.value>=0&&x.value<=1000;}catch{}
      const qualifies=r.baseline[s]!==r.observation.files[s]&&valid;policyProbabilityChange+=(r.decision.behaviorProbabilities[s]-d.behaviorProbabilities[s])*Number(qualifies);
    }
  }
  rows.push({world:run.world,caseId:run.caseId,tasks:post.length,chosenForecastGain,knownLabelWeightedProbabilityChange:policyProbabilityChange,queryFees,
    staticLabelValueChangeMinusQueryFee:10.5*policyProbabilityChange-queryFees});
}
const primary=score.comparisons.find(c=>c.a==='full-value'&&c.b==='full-none'),delta=primary.worlds.reduce((sum,r)=>sum+r.netDifference,0);
const report={kind:'post-run attribution diagnostic, no new policy evaluation',rows,
  primary:{measuredNetDifference:delta,worldDifferences:primary.worlds.map(r=>r.netDifference),outsideTaskCpuMs:m.measurement.outsideTasksCpuMs,
    outsideTaskCpuCost:m.measurement.outsideTasksCpuMs*.001,unallocatedCostExceedsPointDifference:m.measurement.outsideTasksCpuMs*.001>Math.abs(delta)},
  limitations:['static-label reweighting assumes unchanged source truth; it does not execute or verify a counterfactual action','does not include additional counterfactual deadline, resource or failure effects','deterministic information choices provide no support for an OPE superiority certificate','only two previously controlled worlds; small aggregate difference is not robust evidence of the full research hypothesis']};
const target=path.join(root,'information-diagnostic.json');if(fs.existsSync(target))throw new Error('preserve prior diagnostic');fs.writeFileSync(target,JSON.stringify(report,null,2));console.log(JSON.stringify({primary:report.primary,rows:rows.filter(r=>r.caseId==='full-value'||r.caseId==='frozen-value')},null,2));
