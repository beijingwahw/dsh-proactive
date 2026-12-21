// Run: node scripts/score-adaptation-design-study.mjs <input.json> <new-score.json>
// No producer or production imports. Recompute hypotheses and values from laws.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const [input,output]=process.argv.slice(2);if(!input||!output||fs.existsSync(output))throw Error('input and new output required');
const raw=fs.readFileSync(input),d=JSON.parse(raw),checks=[];
const hash=b=>createHash('sha256').update(b).digest('hex');
const close=(a,b,t=2e-10)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=t*Math.max(1,Math.abs(b)),`${a} != ${b}`);
const prob=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=2e-8*Math.max(1e-12,Math.abs(b)),`${a} != ${b}`);
assert.equal(d.version,'adaptation-design-study.v1');assert.equal(d.productionPolicyChanged,false);assert.equal(d.processNetAdvantage,null);assert.equal(d.populationAdvantage,null);
assert.deepEqual(d.parameters,{priorInverse:1e-10,noise:.1,discount:.9,switchProbability:.05,steps:12,benefit:10,failureCost:.5,queryCost:.4});
const p=d.parameters,emission=(m,z)=>m===z?.9:.1,initial=[1-p.priorInverse,p.priorInverse],transition=[[.95,.05],[.05,.95]];
const controls=['cumulative','discount-to-original-prior','markov-between-pairs','frozen','no-query'];
const logit=x=>Math.log(x/(1-x)),sigmoid=x=>1/(1+Math.exp(-x));
// Direct finite likelihood evaluation for static and weighted candidates;
// two-state forward marginalization for a declared Markov law, never true labels.
function posterior(history,control){
 if(control==='frozen'||control==='no-query')return initial[1];
 if(control!=='markov-between-pairs'){
  const odds=logit(initial[1])+history.reduce((v,z,i)=>v+(z?1:-1)*Math.log(9)*(control==='cumulative'?1:p.discount**(history.length-1-i)),0);
  return sigmoid(odds);
 }
 let joint=[...initial];
 history.forEach((z,i)=>{if(i)joint=transition[0].map((_,m)=>joint[0]*transition[0][m]+joint[1]*transition[1][m]);joint=joint.map((v,m)=>v*emission(m,z));const s=joint[0]+joint[1];joint=joint.map(v=>v/s);});
 return joint[1];
}
function prior(history,control){
 const a=posterior(history,control);
 if(!history.length)return a;
 if(control==='markov-between-pairs')return (1-a)*transition[0][1]+a*transition[1][1];
 if(control==='discount-to-original-prior')return sigmoid(logit(initial[1])+history.reduce((v,z,i)=>v+(z?1:-1)*Math.log(9)*p.discount**(history.length-i),0));
 return a;
}
assert.deepEqual(d.sequences,[{id:'consistent-inverse',observations:Array(18).fill(1)},{id:'four-copy-then-inverse',observations:[...Array(4).fill(0),...Array(14).fill(1)]}]);
assert.deepEqual(d.world.scopes,['s0','s1']);assert.equal(d.world.models.length,2);
d.world.models.forEach((m,i)=>{assert.equal(m.prior,initial[i]);assert.equal(m.id,'m'+i);assert.equal(m.contexts.c.length,4);
 for(const row of m.contexts.c){assert.equal(row.query[1],!row.query[0]);assert.equal(row.goal[1],!row.goal[0]);close(row.probability,.5*emission(i,Number(row.query[0]!==row.goal[0])));}});
for(let si=0;si<d.sequences.length;si++){
 const s=d.sequences[si],r=d.runtime[si];assert.equal(r.id,s.id);assert.equal(r.rows.length,s.observations.length);let logMass=0;
 r.rows.forEach((row,i)=>{
  const q=!!(i%2),z=s.observations[i];assert.deepEqual(row.event,{id:'g'+i+'/finite-pair',context:'c',phase:'eval',at:i,sourceDecisionId:'q'+i,targetDecisionId:'g'+i,
   query:{scope:'s0',label:q,behaviorProbability:1},goal:{scope:'s0',outcome:q!==!!z,behaviorProbability:1}});
  const before=prior(s.observations.slice(0,i),'cumulative'),after=posterior(s.observations.slice(0,i+1),'cumulative'),goal=q?(1-before)*.9+before*.1:(1-before)*.1+before*.9;
  assert.equal(row.before.status,'model-conditional');prob(row.before.goal.s0,goal);prob(row.before.goal.s1,1-goal);prob(row.after[1],after);close(row.after[0]+row.after[1],1);
  logMass+=Math.log(.5*((1-before)*emission(0,z)+before*emission(1,z)));
 });
 assert.deepEqual(r.snapshot.events,r.rows.map(x=>x.event));assert.deepEqual(r.snapshot.world,d.world);assert.equal(r.snapshot.status,'ready');assert.deepEqual(r.snapshot.weights,r.rows.at(-1).after);close(r.snapshot.logPredictiveProbability,logMass);
 assert.equal(d.curves[si].id,s.id);assert.deepEqual(d.curves[si].controls.map(c=>c.control),controls.slice(0,4));
 for(const c of d.curves[si].controls){assert.equal(c.rows.length,s.observations.length);c.rows.forEach((r,i)=>{const a=prior(s.observations.slice(0,i),c.control);assert.equal(r.observation,s.observations[i]);prob(r.before,a);assert.equal(r.preferred,Number(a>.5));prob(r.after,posterior(s.observations.slice(0,i+1),c.control));});}
}
checks.push('real finite-model forecasts and factual posteriors match independent likelihood calculation');
const first=(si,control)=>{const i=d.curves[si].controls.find(c=>c.control===control).rows.findIndex(r=>r.after>.5);return i<0?null:i+1;};
assert.equal(first(0,'cumulative'),11);assert.equal(first(1,'cumulative'),null);assert.equal(first(0,'markov-between-pairs'),3);assert.equal(first(1,'markov-between-pairs'),6);
checks.push('concentrated prior and four training outcomes delay exact static Bayes beyond the remaining horizon');
const limit=logit(initial[1])+Math.log(9)/(1-p.discount);close(d.discountLimit.logOdds,limit);prob(d.discountLimit.probability,sigmoid(limit));assert.ok(limit<0);
checks.push('forgetting toward the same wrong prior can make correction impossible even with unlimited consistent evidence');

// Independently sum every latent state path for every prefix of both traces.
let latentPaths=0;
for(const s of d.sequences)for(let n=1;n<=s.observations.length;n++){
 const sums=[0,0];for(let code=0;code<2**n;code++){let prev=code&1,weight=initial[prev]*emission(prev,s.observations[0]);for(let t=1;t<n;t++){const m=(code>>t)&1;weight*=transition[prev][m]*emission(m,s.observations[t]);prev=m;}sums[prev]+=weight;latentPaths++;}
 prob(posterior(s.observations.slice(0,n),'markov-between-pairs'),sums[1]/(sums[0]+sums[1]));
}
checks.push('Markov forward values equal explicit enumeration of hidden paths; transitions occur only between pairs');

const grid=2**48,epsPreferred=(Math.floor(19*grid/20)/grid+1-Math.floor(grid/20)/grid)/2;close(d.preferredProbability,epsPreferred);
const regimes=[{id:'stationary-copy',latent:Array(12).fill(0)},{id:'stationary-inverse',latent:Array(12).fill(1)},
 {id:'shift-after-four',latent:[...Array(4).fill(0),...Array(8).fill(1)]},{id:'recovery-after-six',latent:[...Array(6).fill(1),...Array(6).fill(0)]}];assert.deepEqual(d.regimes,regimes);
const scores=regimes.map((r,ri)=>({id:r.id,controls:controls.map((control,ci)=>{
 let goals=0,cost=0,logLoss=0,totalMass=0;
 const visit=(history,mass)=>{
  const t=history.length;if(t===12){totalMass+=mass;return;}
  const belief=prior(history,control),preferred=Number(belief>.5),pred=.1+.8*belief;
  for(const z of [0,1]){const branch=mass*emission(r.latent[t],z),g=control==='no-query'?.5:preferred===z?epsPreferred:1-epsPreferred;
   goals+=branch*g;cost+=branch*(.5*(1-g)+(control==='no-query'?0:.4));logLoss-=branch*Math.log(z?pred:1-pred);visit([...history,z],branch);}
 };visit([],1);
 const actual={control,paths:4096,mass:totalMass,expectedGoals:goals,expectedCost:cost,expectedTariffValue:10*goals-cost,relationLogLoss:control==='no-query'?null:logLoss};
 const supplied=d.expected[ri].controls[ci];assert.equal(d.expected[ri].id,r.id);assert.equal(supplied.control,control);assert.equal(supplied.paths,4096);
 for(const key of ['mass','expectedGoals','expectedCost','expectedTariffValue'])close(supplied[key],actual[key]);if(control==='no-query')assert.equal(supplied.relationLogLoss,null);else close(supplied.relationLogLoss,logLoss);
 return actual;
})}));
const delta=(regime,a,b)=>{const c=scores.find(r=>r.id===regime).controls;return c.find(r=>r.control===a).expectedTariffValue-c.find(r=>r.control===b).expectedTariffValue;};
assert.ok(delta('stationary-copy','markov-between-pairs','cumulative')<0);assert.ok(delta('stationary-inverse','markov-between-pairs','cumulative')>0);
checks.push('all observation paths reproduce conditional tariff values, including stationary harm from an unnecessary transition law');
const c=d.coherence;assert.equal(c.prior,.9);const masses=[.18,.82],post=[.5,.81/.82];c.zMass.forEach((x,i)=>close(x,masses[i]));c.posterior.forEach((x,i)=>close(x,post[i]));
close(c.staticExpectedPosterior,.9);close(c.mismatchedDiscountExpectedPosterior,masses[0]*(.1/(.1+.9/3))+masses[1]*(.9/(.9+.1/3)));
assert.ok(Math.abs(c.mismatchedDiscountExpectedPosterior-c.prior)>.01);close(c.nextTargetPrediction,.788);close(c.nextTargetAfterObservation,.788);close(c.currentTargetPrediction,.82);
checks.push('coherence compares the same future target; a valid temporal model can differ from a current-target prediction');

const b=d.boundary,archived=fs.readFileSync(b.archive),s=JSON.parse(archived);assert.equal(hash(archived),b.sha256);assert.equal(b.recordIndex,21);
const g=s.records[21],receipt=g.decision.context.finiteEvidence,q=s.records[20],o=q.information.observation;
assert.equal(b.decisionId,g.decision.id);assert.equal(b.originalGuard,'rejected');assert.equal(receipt.forecastGuard.status,'rejected');assert.equal(b.diagnosticMode,'diagnostic');
assert.equal(b.diagnosticAuthorization,'predeclared-low-risk-inspection-sub-budget');assert.equal(b.diagnosticAuthorization,receipt.diagnostic.authorization);
assert.equal(b.preferred,'s1');assert.equal(b.preferred,g.decision.context.actionDistribution.preferred);assert.equal(b.fallbackPreferred,'s0');
assert.equal(b.chosen,g.decision.chosenModel);assert.deepEqual(b.predictions,g.decision.predictions);assert.deepEqual(b.probabilities,g.decision.behaviorProbabilities);
assert.equal(b.goalAchieved,false);assert.equal(g.verdict.goalAchieved,false);assert.equal(b.originalStateUnchanged,true);
const qValue=JSON.parse(Buffer.from(o.bytes,'base64').toString()).value===42,weights=receipt.modelCursor.weights;
const s0=qValue?weights[0]*.9+weights[1]*.1:weights[0]*.1+weights[1]*.9;close(b.predictions.s0,s0);close(b.predictions.s1,1-s0);
const chosenFile=JSON.parse(Buffer.from(g.observation.files[b.chosen],'base64').toString());assert.equal(chosenFile.value,-1);
checks.push('archived native diagnostic still routes a business action through the rejected model; current policy replay reproduces it');

assert.deepEqual(d.support,{loggingQuery:{none:1,inspect:0},candidateQuery:{none:0,inspect:1},businessAction:{s0:.5,s1:.5},identified:false});
assert.equal(d.support.loggingQuery.inspect,0);assert.ok(d.support.candidateQuery.inspect>0);
checks.push('business-action positivity cannot identify a query policy outside the logging query support');
const cal=d.calibration;assert.equal(cal.observations,6);assert.equal(cal.firings,0);assert.equal(cal.delta,.05);
let lo=0,hi=1;for(let i=0;i<80;i++){const mid=(lo+hi)/2;if((1-mid)**6>.05)lo=mid;else hi=mid;}close(cal.zeroFiringUpperBound,(lo+hi)/2);
let needed=0;while(.95**needed>.05)needed++;assert.equal(cal.requiredForFivePercent,needed);assert.equal(needed,59);assert.ok(cal.zeroFiringUpperBound>.39);
checks.push('six zero-fire iid examples cannot certify a five-percent gate rate at 95 percent confidence');
const report={version:'adaptation-design-score.v1',node:process.version,inputHash:hash(raw),passed:true,checks,latentPathsEnumerated:latentPaths,syntheticObservationPaths:4*4096,
 correction:{cumulativeConsistent:first(0,'cumulative'),cumulativeAfterShift:first(1,'cumulative'),markovConsistent:first(0,'markov-between-pairs'),markovAfterShift:first(1,'markov-between-pairs')-4},
 discountLimit:d.discountLimit,calibration:cal,scores,markovDelta:scores.map(r=>({regime:r.id,vsCumulative:delta(r.id,'markov-between-pairs','cumulative'),vsNoQuery:delta(r.id,'markov-between-pairs','no-query')})),
 actualRuntimeBoundary:b,processNetAdvantage:null,populationAdvantage:null,policyPromoted:false,interpretation:'mechanism selection evidence only; the Markov law is declared, not inferred or validated as a natural-world law'};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({output,checks:checks.length,latentPaths,markovDelta:report.markovDelta,passed:true}));
