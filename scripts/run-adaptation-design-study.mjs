// Run: node --import tsx scripts/run-adaptation-design-study.mjs <new-output.json>
// Selected mechanism counterexamples. This does not train or deploy a policy.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {FileFiniteEvidence} from '../src/runtime/file-finite-evidence.ts';
import {FileFinitePolicy} from '../src/runtime/file-finite-policy.ts';

const output=process.argv[2];if(!output||fs.existsSync(output))throw Error('new output path required');
const hash=b=>createHash('sha256').update(b).digest('hex');
const parameters={priorInverse:1e-10,noise:.1,discount:.9,switchProbability:.05,steps:12,benefit:10,failureCost:.5,queryCost:.4};
const logistic=x=>1/(1+Math.exp(-x)),logit=p=>Math.log(p)-Math.log1p(-p);
const likelihood=(z,m)=>z===m?1-parameters.noise:parameters.noise;
const update=(p,z)=>p*likelihood(z,1)/(p*likelihood(z,1)+(1-p)*likelihood(z,0));
const transition=p=>parameters.switchProbability+(1-2*parameters.switchProbability)*p;
const controls=['cumulative','discount-to-original-prior','markov-between-pairs','frozen','no-query'];
function curve(observations,control){
 let p=parameters.priorInverse,logOdds=logit(p);const rows=[];
 for(let i=0;i<observations.length;i++){
  if(control==='markov-between-pairs'&&i>0)p=transition(p);
  if(control==='discount-to-original-prior'&&i>0){logOdds=parameters.discount*logOdds+(1-parameters.discount)*logit(parameters.priorInverse);p=logistic(logOdds);}
  const z=observations[i],before=p,preferred=Number(p>.5);
  if(!['frozen','no-query'].includes(control)){logOdds=logit(p)+Math.log(likelihood(z,1)/likelihood(z,0));p=logistic(logOdds);}
  rows.push({before,observation:z,preferred,after:p});
 }
 return rows;
}
const sequences=[{id:'consistent-inverse',observations:Array(18).fill(1)},{id:'four-copy-then-inverse',observations:[...Array(4).fill(0),...Array(14).fill(1)]}];
const assumptions=['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'];
const world={version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions,models:[0,1].map(m=>({id:'m'+m,prior:m?parameters.priorInverse:1-parameters.priorInverse,contexts:{c:[false,true].flatMap(q=>[false,true].map(y=>({query:[q,!q],goal:[y,!y],probability:.5*((q!==!!m)===y?1-parameters.noise:parameters.noise)})))}}))};
const runtime=sequences.map(s=>{
 const model=new FileFiniteEvidence(world,'full'),rows=[];
 s.observations.forEach((z,i)=>{
  const q=!!(i%2),event={id:'g'+i+'/finite-pair',context:'c',phase:'eval',at:i,sourceDecisionId:'q'+i,targetDecisionId:'g'+i,
   query:{scope:'s0',label:q,behaviorProbability:1},goal:{scope:'s0',outcome:q!==!!z,behaviorProbability:1}};
  const before=model.forecast('c',{scope:'s0',label:q});model.observe(event);rows.push({event,before,after:model.snapshot().weights});
 });
 return {id:s.id,rows,snapshot:model.snapshot()};
});
// Integrate the exact 48-bit epsilon action law over the fair query bit.
const grid=2n**48n,preferredProbability=(Number(19n*grid/20n)/Number(grid)+1-Number(grid/20n)/Number(grid))/2;
const regimes=[{id:'stationary-copy',latent:Array(12).fill(0)},{id:'stationary-inverse',latent:Array(12).fill(1)},
 {id:'shift-after-four',latent:[...Array(4).fill(0),...Array(8).fill(1)]},{id:'recovery-after-six',latent:[...Array(6).fill(1),...Array(6).fill(0)]}];
const expected=regimes.map(regime=>({id:regime.id,controls:controls.map(control=>{
 let mass=0,goals=0,cost=0,logLoss=0;
 for(let code=0;code<2**parameters.steps;code++){
  const observations=Array.from({length:parameters.steps},(_,i)=>(code>>i)&1),probability=observations.reduce((p,z,i)=>p*likelihood(z,regime.latent[i]),1),rows=curve(observations,control);
  let g=0,ll=0;for(const row of rows){g+=control==='no-query'?.5:row.preferred===row.observation?preferredProbability:1-preferredProbability;
   const predicted=parameters.noise+(1-2*parameters.noise)*row.before;ll-=Math.log(row.observation?predicted:1-predicted);}
  mass+=probability;goals+=probability*g;cost+=probability*(parameters.failureCost*(parameters.steps-g)+(control==='no-query'?0:parameters.steps*parameters.queryCost));logLoss+=probability*ll;
 }
 return {control,paths:2**parameters.steps,mass,expectedGoals:goals,expectedCost:cost,expectedTariffValue:parameters.benefit*goals-cost,relationLogLoss:control==='no-query'?null:logLoss};
})}));
const coherentPrior=.9,zMass=[1-(parameters.noise+(1-2*parameters.noise)*coherentPrior),parameters.noise+(1-2*parameters.noise)*coherentPrior];
const posterior=zMass.map((_,z)=>update(coherentPrior,z));
const coherence={prior:coherentPrior,zMass,posterior,
 staticExpectedPosterior:zMass.reduce((s,p,z)=>s+p*posterior[z],0),
 mismatchedDiscountExpectedPosterior:zMass.reduce((s,p,z)=>s+p*logistic(.5*logit(coherentPrior)+Math.log(likelihood(z,1)/likelihood(z,0))),0),
 nextTargetPrediction:parameters.noise+(1-2*parameters.noise)*transition(coherentPrior),
 nextTargetAfterObservation:zMass.reduce((s,p,z)=>s+p*(parameters.noise+(1-2*parameters.noise)*transition(posterior[z])),0),
 currentTargetPrediction:parameters.noise+(1-2*parameters.noise)*coherentPrior};

// Read an existing adverse native trajectory without changing its evidence.
const archive='benchmarks/proactive/evidence-upgrade/phase3-batch38/experiment-v1/rfe73121b3ca076525ed8c8d0/state.json';
const bytes=fs.readFileSync(archive),saved=JSON.parse(bytes),recordIndex=21,q=saved.records[20],g=saved.records[recordIndex];
const policy=new FileFinitePolicy(saved.config.finiteEvidence,saved.config.mode);
for(let i=0;i<20;i+=2)policy.observe({config:saved.config,records:saved.records.slice(i,i+2),operations:saved.operations});
const checkpoint=policy.snapshot(),receipt=g.decision.context.finiteEvidence;
const actual=policy.choice(g.task,receipt,g.decision.context.actionRandomization.numerator,q);
assert.deepEqual(actual.predictions,g.decision.predictions);assert.deepEqual(actual.probabilities,g.decision.behaviorProbabilities);assert.equal(actual.chosen,g.decision.chosenModel);
assert.deepEqual(policy.snapshot(),checkpoint);assert.deepEqual(fs.readFileSync(archive),bytes);
const boundary={archive,sha256:hash(bytes),recordIndex,decisionId:g.decision.id,originalGuard:receipt.forecastGuard.status,
 diagnosticAuthorization:receipt.diagnostic.authorization,diagnosticMode:receipt.diagnostic.mode,preferred:actual.actionDistribution.preferred,
 chosen:actual.chosen,predictions:actual.predictions,probabilities:actual.probabilities,fallbackPreferred:'s0',goalAchieved:g.verdict.goalAchieved,originalStateUnchanged:true};
const discountLimit=logit(parameters.priorInverse)+Math.log(9)/(1-parameters.discount);
const report={version:'adaptation-design-study.v1',classification:'selected synthetic mechanism counterexamples plus read-only replay of one archived native decision',node:process.version,
 productionPolicyChanged:false,processNetAdvantage:null,populationAdvantage:null,parameters,world,sequences,runtime,
 curves:sequences.map(s=>({id:s.id,controls:controls.filter(c=>c!=='no-query').map(control=>({control,rows:curve(s.observations,control)}))})),
 discountLimit:{logOdds:discountLimit,probability:logistic(discountLimit)},preferredProbability,regimes,expected,coherence,boundary,
 support:{loggingQuery:{none:1,inspect:0},candidateQuery:{none:0,inspect:1},businessAction:{s0:.5,s1:.5},identified:false},
 calibration:{observations:6,firings:0,delta:.05,zeroFiringUpperBound:1-Math.pow(.05,1/6),requiredForFivePercent:Math.ceil(Math.log(.05)/Math.log(.95)),scope:'fixed gate, independent iid protected prompts; not six adaptively selected diagnostic observations'},
 sourceHashes:Object.fromEntries(['scripts/run-adaptation-design-study.mjs','scripts/score-adaptation-design-study.mjs','src/runtime/file-finite-evidence.ts','src/runtime/file-finite-policy.ts'].map(p=>[p,hash(fs.readFileSync(p))]))};
fs.mkdirSync(path.dirname(path.resolve(output)),{recursive:true});fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({output,nativeDecision:boundary.decisionId,mechanisms:regimes.length,observationPathsPerMechanism:2**parameters.steps,productionChanged:false}));
