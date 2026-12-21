// Run: node --import tsx scripts/audit-file-query-pacing.mjs <experiment> <report>
// Post-hoc acquisition-support diagnostics, NOT a sequential policy-value estimate.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {scoreFileLookaheadPilot} from './score-file-lookahead-pilot.mjs';
import {importanceWeights,tabularPolicy} from '../src/core/off-policy-evaluation.ts';
const root=path.resolve(process.argv[2]),score=scoreFileLookaheadPilot(root);assert.equal(score.fixedSuiteIdentifiable,true);
const state=JSON.parse(fs.readFileSync(path.join(root,'full-two/state.json'))),actual=score.runs.find(x=>x.caseId==='full-two'),actions=['none',...state.config.scopes.map(s=>'inspect:'+s)],rows=[];
let weight=1;const weights=[];
for(const [i,r]of state.records.entries()){
 const d=r.information.decision;assert.ok(d.behaviorProbabilities);assert.equal(d.chosenModel==='none',actual.details[i].queried===null);
 const mu=actions.map(k=>d.candidates.includes(k)?d.behaviorProbabilities[k]:0);assert.ok(mu.every(x=>Number.isFinite(x)&&x>=0&&x<=1));assert.ok(Math.abs(mu.reduce((a,b)=>a+b,0)-1)<1e-12);
 const action=actions.indexOf(d.chosenModel);assert.ok(action>=0&&mu[action]>0);const ratio=Number(action===0)/mu[action];weight*=ratio;weights.push(weight);
 rows.push({index:i,originalDecision:d,originalActionDecision:r.decision,behavior:mu,targetNoQuery:[1,0,0],action,observedTariffNet:actual.details[i].tariffNet,observedStepRatio:ratio,observedPrefixWeight:weight,noQuerySupportedAtLoggedHistory:mu[0]>0});
}
const episode={states:Array.from({length:rows.length+1},(_,i)=>i),actions:rows.map(r=>r.action),rewards:rows.map(r=>r.observedTariffNet)},mu=tabularPolicy([...rows.map(r=>r.behavior),[1,0,0]]),pi=tabularPolicy(Array.from({length:rows.length+1},()=>[1,0,0]));
let trace=null,supportError=null;try{trace=importanceWeights([episode],pi,mu)[0];assert.deepEqual(trace.cumulative,weights);}catch(e){if(!/support/.test(e.message))throw e;supportError=e.message;}
const report={version:'file-paced-acquisition-support.v1',classification:'post-hoc-observed-history-diagnostic',independentEpisodes:1,rows,
 observedHistorySupportGaps:rows.filter(r=>!r.noQuerySupportedAtLoggedHistory).map(r=>r.index),offPathSupportEstablished:false,acquisitionTrace:trace,supportError,
 observedAcquisitionTrajectoryWeight:weight,observedWeightESS:weight>0?1:0,maxObservedWeight:weight,
 tariffReturnBounds:{lower:rows.length*-2.6,upper:rows.length*8.3,unit:'work-credit; fixed task tariff only'},fullLifecycleReturnBounds:null,
 sequentialValue:null,confidenceInterval:null,policyImprovementIdentifiable:false,automaticPromotion:false,
 reasons:['One adaptive episode is not sixteen independent episodes.','Only original acquisition propensities are evaluated; no complete counterfactual downstream learner policy is supplied.','Observed-history checks do not establish support on unvisited target histories.','Whole worker-tree costs cannot be allocated to hypothetical trajectories from this log.','Zero observed trajectory weight is a support/precision diagnostic, not a zero-valued target policy.']};
if(process.argv[3])fs.writeFileSync(process.argv[3],JSON.stringify(report,null,2));console.log(JSON.stringify({...report,rows:rows.map(({originalDecision,originalActionDecision,...r})=>({...r,decisionId:originalDecision.id}))},null,2));
