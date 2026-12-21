// Exact finite mechanism audit. This is not a learned policy or a business trial.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-12,`${a} != ${b}`);
// x and a are public binary context and action. y is a verified binary outcome.
// Tables are in (x,a) order: (0,0), (0,1), (1,0), (1,1).
const worlds=[{id:'action-causes-outcome',y:[0,1,0,1]},
  {id:'context-causes-outcome',y:[0,0,1,1]}];
const task={contexts:[0,1],contextMass:[.5,.5],benefit:10,actionCost:2,rewardBounds:[-2,10]};
const reward=(y,a)=>task.benefit*y-task.actionCost*a;
const truth=(w,x,a)=>w.y[2*x+a];
const value=(w,policy)=>task.contexts.reduce((s,x)=>s+.5*reward(truth(w,x,policy[x]),policy[x]),0);
const policies=[[0,0],[0,1],[1,0],[1,1]];
const rows=(w,randomized)=>task.contexts.flatMap(x=>(randomized?[0,1]:[x]).map(a=>({
  x,a,y:truth(w,x,a),behavior:randomized?[.5,.5]:(x?[0,1]:[1,0]),prediction:x,
  claimedScore:1e9,
})));

// Separate scoring path: reads raw outcomes, checks the fixed task, reconstructs
// rewards and support. It never consumes the supplied prediction or score.
function scoreLogged(w,records,target){
  assert.deepEqual([...new Set(records.map(r=>r.x))].sort(),task.contexts);
  let weights=[],weighted=[];
  let unsupported=false;
  for(const r of records){
    assert.ok([0,1].includes(r.x)&&[0,1].includes(r.a));
    assert.equal(r.y,truth(w,r.x,r.a),'outcome must agree with fixed task');
    assert.ok(Array.isArray(r.behavior)&&r.behavior.length===2,'unknown behavior probabilities');
    assert.ok(r.behavior.every(p=>typeof p==='number'&&Number.isFinite(p)&&p>=0&&p<=1),'invalid behavior probabilities');
    close(r.behavior[0]+r.behavior[1],1);
    assert.ok(r.behavior[r.a]>0,'recorded action has zero support');
    if(r.behavior[target[r.x]]===0)unsupported=true;
    const rwd=reward(r.y,r.a);assert.ok(rwd>=task.rewardBounds[0]&&rwd<=task.rewardBounds[1]);
    const weight=Number(r.a===target[r.x])/r.behavior[r.a];weights.push(weight);weighted.push(weight*rwd);
  }
  // This diagnostic reports exact values only for its declared balanced design.
  for(const x of task.contexts){const group=records.filter(r=>r.x===x);close(group.length/records.length,.5);
    for(const r of group)assert.deepEqual(r.behavior,group[0].behavior);
    for(const a of [0,1])close(group.filter(r=>r.a===a).length/group.length,group[0].behavior[a]);}
  if(unsupported)return {status:'not-identifiable',reason:'target-outside-conditional-support',value:null,ess:null};
  const sum=weights.reduce((a,b)=>a+b,0),sq=weights.reduce((a,b)=>a+b*b,0);
  return {status:'identified-in-exhaustive-design',value:weighted.reduce((a,b)=>a+b,0)/records.length,
    ess:sq?sum*sum/sq:0,maxWeight:Math.max(...weights),rewardBounds:task.rewardBounds};
}

const cases=[];
const factual=worlds.map(w=>rows(w,false));assert.deepEqual(factual[0],factual[1]);
const brier=factual.map(rs=>rs.reduce((s,r)=>s+(r.prediction-r.y)**2,0)/rs.length);
assert.deepEqual(brier,[0,0]);
const actualValues=worlds.map(w=>({world:w.id,alwaysAct:value(w,[1,1]),neverAct:value(w,[0,0]),
  loggedPolicy:value(w,[0,1]),best:Math.max(...policies.map(p=>value(w,p)))}));
assert.deepEqual(actualValues.map(v=>[v.alwaysAct,v.neverAct,v.best]),[[8,0,8],[3,5,5]]);
const unsupported=worlds.map((w,i)=>scoreLogged(w,factual[i],[1,1]));
assert.ok(unsupported.every(s=>s.status==='not-identifiable'&&s.value===null));
cases.push({name:'identical-perfect-factual-fit-does-not-identify-action-value',brier,loggedRows:factual[0],actualValues,unsupported});

const randomized=worlds.map(w=>{const data=rows(w,true),score=scoreLogged(w,data,[1,1]);
  close(score.value,value(w,[1,1]));close(score.ess,2);close(score.maxWeight,2);
  return {world:w.id,rows:data,score};});
cases.push({name:'known-randomization-restores-support-in-an-exhaustive-finite-design',randomized});

const mutations=[
  {name:'missing-probability',change:r=>{delete r.behavior;},error:/unknown/},
  {name:'null-probability',change:r=>{r.behavior=[null,null];},error:/invalid/},
  {name:'zero-probability-selected-action',change:r=>{r.behavior=[0,1];},error:/zero support/},
  {name:'fabricated-outcome',change:r=>{r.y=1-r.y;},error:/fixed task/},
];
for(const m of mutations){const bad=structuredClone(randomized[0].rows);m.change(bad[0]);assert.throws(()=>scoreLogged(worlds[0],bad,[1,1]),m.error);}
const changedClaims=structuredClone(randomized[0].rows);changedClaims.forEach(r=>{r.claimedScore=-1e20;r.prediction=1-r.prediction;});
assert.deepEqual(scoreLogged(worlds[0],changedClaims,[1,1]),randomized[0].score);
cases.push({name:'unknown-probabilities-and-fabricated-outcomes-fail-without-imputation',rejected:mutations.map(m=>m.name),agentScoresIgnored:true});

// Under an explicit equal prior, a reversible sandbox probe at x=0,a=1
// distinguishes these two deterministic worlds. No real action is repeated.
const prior=[.5,.5];
const priorValues=policies.map(p=>worlds.reduce((s,w,i)=>s+prior[i]*value(w,p),0));
const beforePolicy=policies[priorValues.indexOf(Math.max(...priorValues))];
assert.deepEqual(beforePolicy,[1,1]);
const outcomes=worlds.map(w=>truth(w,0,1));assert.deepEqual(outcomes,[1,0]);
const afterPolicies=outcomes.map(y=>policies.reduce((best,p)=>{
  const compatible=worlds.filter(w=>truth(w,0,1)===y);
  const v=compatible.reduce((s,w)=>s+value(w,p),0)/compatible.length;
  return v>best.value?{policy:p,value:v}:best;
},{policy:null,value:-Infinity}).policy);
const before=Math.max(...priorValues),after=worlds.reduce((s,w,i)=>s+prior[i]*value(w,afterPolicies[i]),0);
close(before,5.5);close(after,6.5);
const information=[{horizon:1,fee:.2},{horizon:1,fee:1.2},{horizon:3,fee:1.2}].map(c=>({
  ...c,adaptiveNetGain:c.horizon*(after-before)-c.fee,frozenConsumerNetGain:-c.fee,
  adaptiveWouldAcquire:c.horizon*(after-before)>c.fee,frozenWouldAcquire:false,
}));
close(information[0].adaptiveNetGain,.8);close(information[1].adaptiveNetGain,-.2);close(information[2].adaptiveNetGain,1.8);
cases.push({name:'information-value-depends-on-actual-consumer-horizon-and-cost',prior,beforePolicy,afterPolicies,before,after,information});

// More deterministic observations cannot repair missing action support.
const repeated=factual[0].flatMap(r=>Array.from({length:100},()=>structuredClone(r)));
assert.deepEqual(scoreLogged(worlds[0],repeated,[1,1]),unsupported[0]);
cases.push({name:'two-hundred-identical-support-observations-remain-unidentified',records:repeated.length,score:unsupported[0]});

// Even full randomized marginal laws do not identify a same-event coupling.
const mechanisms=[(u,a)=>u,(u,a)=>u^a];
const joint=mechanisms.map(f=>[0,1].flatMap(a=>[0,1].map(y=>({a,y,
  mass:[0,1].filter(u=>f(u,a)===y).length/4}))));
assert.deepEqual(joint[0],joint[1]);
const conditionalCounterfactuals=mechanisms.map(f=>[0,1].filter(u=>f(u,0)===0).map(u=>f(u,1)));
assert.deepEqual(conditionalCounterfactuals,[[0],[1]]);
cases.push({name:'randomized-average-effects-do-not-identify-individual-counterfactuals',
  actionProbability:.5,latentMass:[.5,.5],joint:joint[0],observed:{a:0,y:0},
  alternativeAction:1,conditionalCounterfactuals,individualCounterfactualIdentified:false});

// Residual reuse is exact for an additive same-event disturbance. Its advantage
// reverses for the next event when the disturbance is independently redrawn.
const persistent=[-1,1].map(u=>({observed:u,prediction:1+u,truth:1+u,baseline:1}));
const fresh=[-1,1].flatMap(u=>[-1,1].map(v=>({observed:u,prediction:1+u,truth:1+v,baseline:1})));
const mse=(data,key)=>data.reduce((s,r)=>s+(r[key]-r.truth)**2,0)/data.length;
const errors={persistent:{reuse:mse(persistent,'prediction'),baseline:mse(persistent,'baseline')},
  fresh:{reuse:mse(fresh,'prediction'),baseline:mse(fresh,'baseline')}};
assert.deepEqual(errors,{persistent:{reuse:0,baseline:1},fresh:{reuse:2,baseline:1}});
// Y=a*U violates action-independent additive disturbance. The factual mean is
// still exact (E[U]=1), but residual reuse from a=0 cannot recover U.
const multiplicative=[0,2].map(u=>({observed:0,prediction:1,truth:u,baseline:1}));
close(mse(multiplicative,'prediction'),1);
cases.push({name:'residual-reuse-needs-valid-event-and-dynamics-assumptions',persistent,fresh,errors,
  multiplicative,multiplicativeReuseMse:1,refutesPaper:false});
const report={version:'action-identification-review.v2',passed:true,task,worlds,cases,
  scope:{syntheticMechanism:true,enumeratedKnownWorlds:true,randomSampleConfidenceInterval:null,
    externalPaperReproduced:false,productionLearnerModified:false,productionImprovementEstablished:false,
    probeFeeIsAssumed:true,modelCalls:0,businessOperations:0}};
const output=process.argv[2];if(output)fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({passed:true,cases:cases.length,factualBrier:brier,alwaysActValues:actualValues.map(v=>v.alwaysAct),information}));
