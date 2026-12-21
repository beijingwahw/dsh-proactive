// node scripts/score-file-finite-diagnostic.mjs <fixtures> <new-output.json>
// Fixed tasks and raw artifact bytes, not agent-reported rewards.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
const root=path.resolve(process.argv[2]),output=process.argv[3];if(!output||fs.existsSync(output))throw Error('new report path required');
const names=['full','frozen','legacy','learning-retry','query-reconcile','zero-budget','tamper-base'];const states=new Map();
const cases=names.map(id=>{const raw=fs.readFileSync(path.join(root,id,'state.json')),s=JSON.parse(raw);states.set(id,s);return {id,sha256:crypto.createHash('sha256').update(raw).digest('hex'),...auditFileFiniteControlState(s)};});
const baseline=states.get('full');
for(const id of ['frozen','legacy']){
 const s=states.get(id);assert.deepEqual(s.config.finiteEvidence.world,baseline.config.finiteEvidence.world);assert.deepEqual(s.config.finiteEvidence.pairs,baseline.config.finiteEvidence.pairs);
 assert.equal(s.config.finiteEvidence.tariffBudget,baseline.config.finiteEvidence.tariffBudget);assert.equal(s.config.informationBudget,baseline.config.informationBudget);
 const trace=x=>x.records.map(r=>({task:r.task,files:r.observation.files,priorDraw:(r.priorDecision??r.decision).context.actionRandomization.numerator,actionDraw:r.priorDecision?r.decision.context.actionRandomization.numerator:null}));assert.deepEqual(trace(s),trace(baseline));
}
assert.deepEqual(states.get('frozen').config.finiteEvidence.diagnostic,baseline.config.finiteEvidence.diagnostic);
const full=cases[0],frozen=cases[1],legacy=cases[2];assert.equal(full.queries,15);assert.equal(frozen.queries,15);assert.equal(legacy.queries,9);assert.equal(full.goals,6);assert.equal(frozen.goals,2);assert.equal(legacy.goals,5);
const comparisons=[['frozen',full.tariffNet-frozen.tariffNet],['legacy',full.tariffNet-legacy.tariffNet]].map(([against,tariffNetDelta])=>({against,tariffNetDelta,totalProcessNetAdvantage:null,populationConfidenceInterval:null}));
assert.ok(Math.abs(comparisons[0].tariffNetDelta-42)<1e-10);assert.ok(Math.abs(comparisons[1].tariffNetDelta-8.1)<1e-10);
const report={version:'file-finite-diagnostic-score.v1',classification:'intentionally selected deterministic local-file mechanism and faults; not randomized performance',cases,comparisons,
 modelAndTaskScheduleMatched:true,originalDrawsAndRawSourceTrajectoriesMatched:true,totalAllowanceMatched:true,allProcessCostsMeasured:false,
 limitation:'True inverse mechanism has declared prior 1e-10; this stresses recovery from concentrated wrong beliefs, not its prevalence in natural tasks.',productionPromotion:false};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({cases:cases.map(x=>({id:x.id,goals:x.goals,queries:x.queries,diagnosticQueries:x.diagnosticQueries??null,tariffNet:x.tariffNet,brier:x.originalGoalBrier})),comparisons}));
