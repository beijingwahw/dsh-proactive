// Post-hoc diagnosis only. It cannot redefine the registered trial or certify a policy.
import fs from 'node:fs';import path from 'node:path';
const root=path.resolve(process.argv[2]),m=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'))),p=m.protocol;
const rows=id=>fs.readFileSync(path.join(root,id,'results.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s).record);
const summaries=p.cases.map(c=>{const rs=rows(c.id),count=xs=>Object.fromEntries(p.scopes.map(s=>[s,xs.filter(r=>r.decision.chosenModel===s).length]));return {id:c.id,
  earlyActions:count(rs.slice(0,p.targetSwitchAt)),lateActions:count(rs.slice(p.targetSwitchAt)),
  originalConditionalFirst:rs[0].priorDecision.context.conditionalPredictions,originalConditionalLast:rs.at(-1).priorDecision.context.conditionalPredictions,
  lateSelectionProbabilityByScope:Object.fromEntries(p.scopes.map(s=>[s,rs.slice(p.targetSwitchAt).reduce((n,r)=>n+r.priorDecision.behaviorProbabilities[s],0)])),
  observedLateLabels:Object.fromEntries(p.scopes.map(s=>[s,rs.slice(p.targetSwitchAt).filter(r=>r.decision.chosenModel===s).map(r=>r.verdict.goalAchieved)]))};});
const report={classification:'post-hoc-diagnosis-not-a-new-evaluation',summaries,
  nextTest:'Freeze a new future-only protocol for uncertainty-triggered paid observation or a bounded probation/reset rule. Retain this failed trial as development evidence; never reuse its tasks as unseen validation.',
  limitation:'Selection counts and original forecasts identify a mechanism to investigate; they do not establish a counterfactual remedy or a population learning advantage.'};
fs.writeFileSync(path.join(root,'diagnostic.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
