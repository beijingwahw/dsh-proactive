// node scripts/score-file-diagnostic-authority.mjs <fixtures> <new-score.json>
// Recompute original action forecasts, raw file goals, actual attempts and costs.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
const root=path.resolve(process.argv[2]),output=process.argv[3];if(!output||fs.existsSync(output))throw Error('new output required');
const names=['separation-action','separation-value','business-reconcile','static-training','full','frozen','learning-retry','query-reconcile','tamper-base','legacy-v4','horizon-two','zero-budget'];
const states=new Map(),cases=names.map(id=>{const raw=fs.readFileSync(path.join(root,id,'state.json')),s=JSON.parse(raw);states.set(id,s);return {id,sha256:crypto.createHash('sha256').update(raw).digest('hex'),...auditFileFiniteControlState(s)};});
const trace=s=>s.records.map(r=>({task:r.task,files:r.observation.files,priorDraw:(r.priorDecision??r.decision).context.actionRandomization.numerator,actionDraw:r.priorDecision?r.decision.context.actionRandomization.numerator:null}));
for(const [left,right]of [['full','frozen'],['separation-action','legacy-v4'],['learning-retry','zero-budget']]){
 const a=states.get(left),b=states.get(right);assert.deepEqual(a.config.finiteEvidence.world,b.config.finiteEvidence.world);assert.deepEqual(trace(a),trace(b));assert.equal(a.config.finiteEvidence.tariffBudget,b.config.finiteEvidence.tariffBudget);assert.equal(a.config.informationBudget,b.config.informationBudget);
}
const get=id=>cases.find(c=>c.id===id),full=get('full'),frozen=get('frozen');assert.equal(full.goals,5);assert.equal(frozen.goals,5);assert.equal(full.queries,15);assert.equal(frozen.queries,15);
assert.ok(states.get('full').finiteEvidence.model.weights[1]>.99);assert.equal(states.get('frozen').finiteEvidence.model.weights[1],1e-10);
const comparisons=[{candidate:'full',baseline:'frozen',expected:0,scope:'same eighteen fixed pairs'},
 {candidate:'separation-action',baseline:'legacy-v4',expected:10.5,scope:'same ten fixed pairs; one baseline business action differs'},
 {candidate:'learning-retry',baseline:'zero-budget',expected:-.8,scope:'same twelve fixed pairs; two extra diagnostic inspections with no activated learning benefit'}].map(x=>{
 const delta=get(x.candidate).tariffNet-get(x.baseline).tariffNet;assert.ok(Math.abs(delta-x.expected)<1e-10);return {candidate:x.candidate,baseline:x.baseline,scope:x.scope,tariffNetDelta:delta,totalProcessNetAdvantage:null,populationConfidenceInterval:null};});
const report={version:'file-diagnostic-authority-score.v1',classification:'selected deterministic execution/fault counterexamples; not a native performance trial',cases,comparisons,
 matchedRawTrajectoriesAndDraws:true,actualBusinessAuthorityVerified:true,allProcessCostsMeasured:false,learningBenefitActivated:false,productionPromotion:false,
 limitation:'Corrected diagnostic business authority is necessary infrastructure for candidate acceptance, not evidence of improved long-term learning returns.'};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({cases:cases.length,comparisons,goals:{full:full.goals,frozen:frozen.goals},productionPromotion:false}));
