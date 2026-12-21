// Independent finite mechanism checks, not a production policy or paper reproduction.
// No imported learner, hidden model scores, sampled estimates, or business operations.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const close=(a,b)=>assert.ok(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-12,`${a} != ${b}`);
const results=[];
function check(name,run){results.push({name,passed:true,evidence:run()});}
const sum=xs=>xs.reduce((a,b)=>a+b,0);

// The target bit and nuisance bit are independent. History identifies which
// sensor is reliable, without revealing the target bit. All single marginals
// remain 1/2; the target/sensor JOINT distribution determines query value.
function sensorWorld(reliable){
  return [0,1].flatMap(target=>[0,1].map(noise=>({mass:.25,target,
    q0:reliable===0?target:noise,q1:reliable===1?target:noise})));
}
function bayesAccuracy(rows,key){
  const buckets=new Map();
  for(const row of rows){const observation=key===null?'none':row[key];
    if(!buckets.has(observation))buckets.set(observation,[0,0]);
    buckets.get(observation)[row.target]+=row.mass;
  }
  return sum([...buckets.values()].map(counts=>Math.max(...counts)));
}
function chooseSensor(rows,budget){
  const candidates=[{action:'none',cost:0,value:bayesAccuracy(rows,null)},
    ...['q0','q1'].map(key=>({action:key,cost:.1,value:bayesAccuracy(rows,key)-.1}))];
  return candidates.filter(c=>c.cost<=budget).sort((a,b)=>b.value-a.value)[0];
}

check('target-and-observation-marginals-do-not-preserve-query-decisions',()=>{
  const worlds=[sensorWorld(0),sensorWorld(1)];
  const marginals=worlds.map(rows=>Object.fromEntries(['target','q0','q1'].map(key=>[key,sum(rows.map(r=>r.mass*r[key]))])));
  assert.deepEqual(marginals[0],marginals[1]);
  const choices=worlds.map(rows=>chooseSensor(rows,.1));
  assert.deepEqual(choices.map(c=>c.action),['q0','q1']);
  choices.forEach(c=>close(c.value,.9));
  const blindChoices=['q0','q1'].map(key=>sum(worlds.map(rows=>.5*(bayesAccuracy(rows,key)-.1))));
  blindChoices.forEach(v=>close(v,.65));
  worlds.forEach(rows=>assert.equal(chooseSensor(rows,0).action,'none'));
  return {marginals,choices,bestMarginalOnlyValue:Math.max(.5,...blindChoices),
    fullBeliefValue:.9,zeroBudgetAction:'none',unit:'synthetic-credit',learnedImprovement:false};
});

// Exhaustively score all subsets of a publicly announced deterministic
// opportunity schedule. Gross gains are defined increments over no-query.
// This is a planning comparison; no mechanism has learned anything here.
function scheduleScore(gains,selected,cap,fee){
  assert.equal(new Set(selected).size,selected.length);
  assert.ok(selected.every(i=>Number.isSafeInteger(i)&&i>=0&&i<gains.length));
  assert.ok(selected.length<=cap);
  const gross=sum(selected.map(i=>gains[i]));
  return {selected,gross,cost:fee*selected.length,net:gross-fee*selected.length};
}
function bestSchedule(gains,cap,fee){
  let best=scheduleScore(gains,[],cap,fee);
  for(let mask=1;mask<2**gains.length;mask++){
    const selected=gains.map((_,i)=>i).filter(i=>mask&(1<<i));
    if(selected.length>cap)continue;
    const scored=scheduleScore(gains,selected,cap,fee);
    if(scored.net>best.net)best=scored;
  }
  return best;
}
function myopicSchedule(gains,cap,fee){
  const chosen=[];
  gains.forEach((gain,i)=>{if(chosen.length<cap&&gain>fee)chosen.push(i);});
  return scheduleScore(gains,chosen,cap,fee);
}
check('temporal-allocation-gain-depends-on-competition-for-capacity',()=>{
  const gains=[1,5],fee=.25;
  const scarce={myopic:myopicSchedule(gains,1,fee),planned:bestSchedule(gains,1,fee)};
  close(scarce.myopic.net,.75);close(scarce.planned.net,4.75);
  close(scarce.myopic.cost,scarce.planned.cost);
  const sufficient={myopic:myopicSchedule(gains,2,fee),planned:bestSchedule(gains,2,fee)};
  close(sufficient.myopic.net,5.5);assert.deepEqual(sufficient.myopic,sufficient.planned);
  return {gains,fee,scarce,sufficient,unit:'synthetic-credit',learnedImprovement:false};
});

check('hindsight-headroom-is-not-an-online-achievable-improvement',()=>{
  const currentGain=.6,fee=.1,futures=[{mass:.5,gain:0},{mass:.5,gain:1}];
  // At time zero the two worlds have identical observable histories. Therefore
  // a causal policy's choice is independent of the not-yet-revealed future.
  const now=currentGain-fee;
  const wait=sum(futures.map(w=>w.mass*Math.max(0,w.gain-fee)));
  const causal=Math.max(now,wait);
  const hindsight=sum(futures.map(w=>w.mass*bestSchedule([currentGain,w.gain],1,fee).net));
  close(now,.5);close(wait,.45);close(causal,.5);close(hindsight,.7);
  // Every mixture of the two causal first-step choices is bounded by .5.
  for(let i=0;i<=100;i++)assert.ok(i/100*now+(1-i/100)*wait<=causal+1e-12);
  return {currentGain,fee,futures,now,wait,causal,hindsight,
    headroom:hindsight-causal,unit:'synthetic-credit',oracleUsesHiddenFuture:true};
});

function clipAndNormalize(reference,candidate,beta){
  assert.ok(reference.length===candidate.length&&reference.length>0);
  assert.ok(reference.every(x=>x>0)&&candidate.every(x=>x>0));
  close(sum(reference),1);close(sum(candidate),1);assert.ok(beta>0);
  const raw=candidate.map((p,i)=>Math.min(p,beta*reference[i]));
  const normalizer=sum(raw),probabilities=raw.map(p=>p/normalizer);
  close(sum(probabilities),1);
  return {raw,normalizer,probabilities,ratios:probabilities.map((p,i)=>p/reference[i])};
}
const reference=[.99,.01],candidate=[.1,.9],beta=2;
check('clipped-policy-must-log-its-normalized-action-probabilities',()=>{
  const result=clipAndNormalize(reference,candidate,beta);
  close(result.normalizer,.12);close(result.probabilities[1],1/6);
  close(result.ratios[1],50/3);assert.ok(result.ratios[1]>beta);
  close(result.ratios[1],beta/result.normalizer);
  return {reference,candidate,beta,...result,
    interpretation:'beta bounds the unnormalized clip; actual probabilities and ratios include the normalizer'};
});

check('observed-weight-maximum-does-not-certify-unseen-action-weight',()=>{
  const distribution=clipAndNormalize(reference,candidate,beta),n=100;
  // An explicit possible calibration sample: 100 common safe actions, no rare
  // action. This is a fixed-policy IID mechanism, not CPC's adaptive theorem.
  const observedWeights=Array(n).fill(distribution.ratios[0]);
  const observedMaximum=Math.max(...observedWeights),supportMaximum=Math.max(...distribution.ratios);
  const estimatedTestWeight=observedMaximum/(sum(observedWeights)+observedMaximum);
  const exactWorstTestWeight=supportMaximum/(sum(observedWeights)+supportMaximum);
  close(estimatedTestWeight,1/101);close(exactWorstTestWeight,99/599);
  const alpha=.05,rareActionLoss=1,commonActionLoss=0;
  const actualRisk=distribution.probabilities[0]*commonActionLoss+distribution.probabilities[1]*rareActionLoss;
  assert.ok(estimatedTestWeight<alpha&&actualRisk>alpha&&exactWorstTestWeight>alpha);
  return {n,observedMaximum,supportMaximum,estimatedTestWeight,exactWorstTestWeight,alpha,actualRisk,
    probabilityOfThisAllCommonSample:reference[0]**n,
    interpretation:'an empirical maximum alone is not a valid support-wide upper bound; no claim to refute CPC'};
});

check('marginal-risk-does-not-imply-per-context-or-trajectory-safety',()=>{
  const rareContextMass=.01,rareContextRisk=1,commonContextRisk=0,alpha=.02;
  const marginal=rareContextMass*rareContextRisk+(1-rareContextMass)*commonContextRisk;
  close(marginal,.01);assert.ok(marginal<alpha&&rareContextRisk>alpha);
  const steps=100,independentStepRisk=.01,trajectoryRisk=1-(1-independentStepRisk)**steps;
  assert.ok(trajectoryRisk>.63&&trajectoryRisk<.64);
  const exampleStability=.1,lossUpperBound=1;
  const cpcTheoremExpression=alpha+Math.max(alpha,lossUpperBound-alpha)*exampleStability;
  close(cpcTheoremExpression,.118);
  return {alpha,marginal,rareContextRisk,steps,independentStepRisk,trajectoryRisk,
    exampleStability,lossUpperBound,cpcTheoremExpression,
    interpretation:'risk levels and stability slack must be explicit; not an estimated stability certificate'};
});

const report={version:'budget-belief-review.v1',kind:'synthetic-exact-mechanism-checks',
  productionImprovementEstablished:false,paperReproduction:false,externalOrBusinessCalls:0,
  results,passed:results.every(r=>r.passed)};
const index=process.argv.indexOf('--report');
if(index>=0){assert.ok(process.argv[index+1]);fs.writeFileSync(process.argv[index+1],JSON.stringify(report,null,2)+'\n',{flag:'wx'});}
console.log(JSON.stringify(report));
