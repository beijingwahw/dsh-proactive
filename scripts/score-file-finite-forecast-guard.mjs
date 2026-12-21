// Independent raw-evidence scoring. This is explicitly a mechanism study.
// node scripts/score-file-finite-forecast-guard.mjs <fixtures> <new-report>
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
const root=path.resolve(process.argv[2]),out=process.argv[3];if(!out||fs.existsSync(out))throw Error('new report path required');
const names=['persistent-optimism','supported-mechanism','delayed-shift','legacy-optimism','recovery-without-reset'],states={},cases=[];
for(const id of names){const file=path.join(root,id,'state.json'),bytes=fs.readFileSync(file),s=JSON.parse(bytes);states[id]=s;const score=auditFileFiniteControlState(s);
 cases.push({id,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),...score});}
const guarded=states['persistent-optimism'],legacy=states['legacy-optimism'];
assert.deepEqual(guarded.config.finiteEvidence.world,legacy.config.finiteEvidence.world);assert.deepEqual(guarded.config.finiteEvidence.pairs,legacy.config.finiteEvidence.pairs);
assert.equal(guarded.config.informationBudget,legacy.config.informationBudget);assert.equal(guarded.config.finiteEvidence.tariffBudget,legacy.config.finiteEvidence.tariffBudget);
for(let i=0;i<guarded.records.length;i++){const a=guarded.records[i],b=legacy.records[i];assert.deepEqual(a.baseline,b.baseline);assert.deepEqual(a.observation.files,b.observation.files);assert.deepEqual(a.decision.context.actionRandomization,b.decision.context.actionRandomization);}
const g=cases[0],l=cases[3];
const report={version:'file-finite-forecast-guard-score.v1',classification:'declared deterministic local-file mechanism experiment; not randomized native-budget performance',cases,
 comparison:{goalsDelta:g.goals-l.goals,queryDelta:g.queries-l.queries,tariffNetDelta:g.tariffNet-l.tariffNet,originalSelectedBrierDelta:g.originalGoalBrier-l.originalGoalBrier,
  sameModelAndDeclaredQueryTariffBudgets:true,sameRawFileTrajectoryAndActionDraws:true,totalProcessCostIdentifiable:false,totalNetAdvantage:null,populationAdvantageIdentifiable:false,confidenceInterval:null},
 limitations:['No LLM or natural-project generalization result','No inference/waiting process-tree measurements in this deterministic mechanism fixture','A rejected conditional success claim does not identify the cause or certify a better policy','Fallback 0.5 forecasts are placeholders, not calibrated guarantees','No production promotion']};
fs.writeFileSync(out,JSON.stringify(report,null,2),{flag:'wx'});console.log(JSON.stringify({cases:cases.map(c=>({id:c.id,queries:c.queries,goals:c.goals,tariffNet:c.tariffNet,brier:c.originalGoalBrier,rejectedAt:c.forecastGuard?.rejectedAt??null})),comparison:report.comparison},null,2));
