// Independent rational interval scorer. No production sampler/model imports.
import assert from 'node:assert/strict';
const grid=281474976710656;
export function independentActionLaw(scopes,best){
 assert.ok(scopes.length>=2&&scopes.length<=16&&new Set(scopes).size===scopes.length&&scopes.includes(best));
 const counts=scopes.map(s=>s===best?9*scopes.length+1:1),thresholds={},probabilities={};let cumulative=0,previous=0;
 for(let i=0;i<scopes.length;i++){cumulative+=counts[i];const upper=Number(BigInt(cumulative)*BigInt(grid)/BigInt(10*scopes.length));thresholds[scopes[i]]=upper;probabilities[scopes[i]]=(upper-previous)/grid;previous=upper;}
 assert.equal(previous,grid);return {thresholds,probabilities};
}
export function auditFileActionReceipt(d,{stage,best,entropy,numerator}){
 const scopes=d.candidates,law=independentActionLaw(scopes,best),r=d.context.actionRandomization;
 assert.equal(d.context.actionSampling,'epsilon-uniform-48.v1');assert.deepEqual(d.context.actionEntropy,entropy);
 assert.deepEqual(Object.keys(r).sort(),entropy?['method','numerator','sourceId','stage']:['method','numerator','stage']);assert.equal(r.method,entropy?.method??'crypto-uniform-48');assert.equal(r.stage,stage);if(entropy)assert.equal(r.sourceId,entropy.sourceId);
 assert.ok(Number.isSafeInteger(r.numerator)&&r.numerator>=0&&r.numerator<grid);if(numerator!==undefined)assert.equal(r.numerator,numerator);
 assert.deepEqual(d.context.actionDistribution,{version:'epsilon-uniform-48.v1',grid,preferred:best,thresholds:law.thresholds});assert.deepEqual(d.behaviorProbabilities,law.probabilities);
 assert.equal(d.chosenModel,scopes.find(s=>r.numerator<law.thresholds[s]));return law;
}
export function auditFileActions(state,tape){
 const c=state.config;if(!c.actionSampling)return {applicable:false,exactBehaviorProbabilitiesIdentified:false,reason:'legacy seeded action sampler; ideal epsilon values are not certified propensities'};
 assert.equal(c.actionSampling,'epsilon-uniform-48.v1');if(tape)assert.equal(tape.length,state.records.length);
 let staticBest,decisions=0;for(const [i,r]of state.records.entries()){
  const d=r.priorDecision??r.decision,scopes=d.candidates,values=d.context.expectedNetValue;assert.deepEqual(scopes,c.scopes);let best=scopes.reduce((a,b)=>values[b]>values[a]?b:a);
  if((r.task.phase==='train'&&c.evidenceTraining||d.context.evidenceContinuation?.experiment)&&d.context.evidenceContinuation?.queryScope)best=d.context.evidenceContinuation.queryScope;
  if(r.task.phase==='eval'&&c.mode==='static'){staticBest??=best;best=staticBest;}
  const entropy=c.actionEntropy,prior=auditFileActionReceipt(d,{stage:'prior',best,entropy,numerator:tape?.[i].prior});decisions++;
  if(r.priorDecision){const a=r.decision,query=r.information.observation;best=query?scopes.reduce((x,y)=>a.predictions[y]>a.predictions[x]?y:x):best;const law=auditFileActionReceipt(a,{stage:'action',best,entropy,numerator:tape?.[i].action});if(!query)assert.deepEqual(law.probabilities,prior.probabilities);decisions++;}
 }
 return {applicable:true,version:c.actionSampling,decisions,exactIntervalLawVerified:true,hostUniformityAssumed:!!c.actionEntropy,registeredTapeVerified:!!tape,policyBenefitClaimed:false};
}
