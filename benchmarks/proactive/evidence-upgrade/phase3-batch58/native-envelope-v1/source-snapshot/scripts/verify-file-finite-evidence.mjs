// Run: node --import tsx scripts/verify-file-finite-evidence.mjs
import fs from 'node:fs';import assert from 'node:assert/strict';
import {referenceFinitePlan} from './lib/file-finite-reference.mjs';
let api,error;try{api=await import('../src/runtime/file-finite-evidence.ts');}catch(e){error=e;}
const results=[],close=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,`${a} != ${b}`);
function test(name,fn){try{assert.ok(api,`finite evidence model missing: ${error?.message}`);fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1500)??e.message});}}
const config=()=>({version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],
 models:[{id:'m0',prior:.5,contexts:{c:[{query:[false,true],goal:[false,true],probability:.5},{query:[true,false],goal:[true,false],probability:.5}]}},
 {id:'m1',prior:.5,contexts:{c:[{query:[false,true],goal:[true,false],probability:.5},{query:[true,false],goal:[false,true],probability:.5}]}}]});
const observed=(patch={})=>({id:'g0/finite-pair',context:'c',phase:'eval',at:1,sourceDecisionId:'q0',targetDecisionId:'g0',query:{scope:'s0',label:true,behaviorProbability:1},goal:{scope:'s0',outcome:true,behaviorProbability:.5},...patch});
const plan=(model,patch={})=>model.plan({contexts:['c','c'],queryBudget:2,creditBudget:6.6,additionalCostPerPair:0,maxNodes:20000,...patch});
test('explicit prior and selected joint feedback identify a mechanism; separate marginals cannot',()=>{
 const m=new api.FileFiniteEvidence(config());close(m.forecast('c').goal.s0,.5);m.observe(observed());assert.deepEqual(m.snapshot().weights,[1,0]);
 const n=new api.FileFiniteEvidence(config());n.observe(observed({query:{scope:null,label:null,behaviorProbability:1}}));assert.deepEqual(n.snapshot().weights,[.5,.5]);
 const q=new api.FileFiniteEvidence(config());q.observe(observed({goal:{scope:'s0',outcome:null,behaviorProbability:.5}}));assert.deepEqual(q.snapshot().weights,[.5,.5]);
});
test('duplicate evidence is idempotent, conflicts and unknown probabilities fail atomically, restore replays numerical weights',()=>{
 const m=new api.FileFiniteEvidence(config());m.observe(observed());const before=m.snapshot();m.observe(observed());assert.deepEqual(m.snapshot(),before);assert.throws(()=>m.observe(observed({goal:{scope:'s0',outcome:false,behaviorProbability:.5}})));assert.deepEqual(m.snapshot(),before);
 assert.throws(()=>m.observe(observed({id:'p1',query:{scope:'s0',label:true,behaviorProbability:null}})));const restored=new api.FileFiniteEvidence(config());restored.restore(before);assert.deepEqual(restored.snapshot(),before);const bad=structuredClone(before);bad.weights=[.5,.5];assert.throws(()=>restored.restore(bad));assert.deepEqual(restored.snapshot(),before);
});
test('a query has negative one-pair value but positive two-pair learning value under the declared finite law',()=>{
 const m=new api.FileFiniteEvidence(config()),one=plan(m,{contexts:['c'],creditBudget:3.3}),two=plan(m);
 assert.equal(one.status,'model-conditional');close(one.choices['inspect:s0'].increment,-.4);assert.equal(one.selected,'none');
 close(two.choices['inspect:s0'].increment,3.925);assert.equal(two.selected,'inspect:s0');assert.equal(two.policyValueIdentifiable,false);assert.equal(two.confidenceInterval,null);assert.equal(two.horizon,2);
});
test('frozen and reset feedback eliminate the delayed learning value while retaining current observation conditioning',()=>{
 for(const mode of ['frozen','reset']){const m=new api.FileFiniteEvidence(config(),mode),r=plan(m);close(r.choices['inspect:s0'].increment,-.4);assert.equal(r.selected,'none');}
 const known=config();known.models[0].prior=1;known.models[1].prior=0;const frozen=new api.FileFiniteEvidence(known,'frozen');assert.ok(plan(frozen,{contexts:['c'],creditBudget:3.3}).choices['inspect:s0'].increment>4);
});
test('missing future context and computation limits do not receive invented probabilities or precise advantages',()=>{
 const m=new api.FileFiniteEvidence(config());for(const patch of [{contexts:['c','unseen']},{maxNodes:1}]){const r=plan(m,patch);assert.equal(r.selected,null);assert.equal(r.choices,null);assert.equal(r.policyValueIdentifiable,false);}
 assert.throws(()=>new api.FileFiniteEvidence({...config(),models:config().models.map(({prior,...m})=>m)}));assert.throws(()=>plan(m,{contexts:[]}));
});
test('negative goal feedback is not missing feedback, and unsupported events are retained without a fabricated posterior',()=>{
 const m=new api.FileFiniteEvidence(config());m.observe(observed());m.observe(observed({id:'g1/finite-pair',at:2,sourceDecisionId:'q1',targetDecisionId:'g1',goal:{scope:'s0',outcome:false,behaviorProbability:.5}}));
 assert.equal(m.snapshot().status,'contradicted');assert.equal(m.snapshot().weights,null);assert.equal(m.snapshot().events.length,2);assert.equal(plan(m).selected,null);
 const n=new api.FileFiniteEvidence(config());n.observe(observed({goal:{scope:'s0',outcome:null,behaviorProbability:.5}}));assert.equal(n.snapshot().status,'ready');
});
test('all branches share a finite task horizon and enforce query and work-credit budgets',()=>{
 const m=new api.FileFiniteEvidence(config()),none=plan(m,{queryBudget:0});assert.equal(none.selected,'none');assert.deepEqual(Object.keys(none.choices),['none']);
 const insufficient=plan(m,{creditBudget:2});assert.equal(insufficient.status,'budget-infeasible');assert.equal(insufficient.selected,null);
 const charged=plan(m,{additionalCostPerPair:.1,creditBudget:6.8}),free=plan(m);close(charged.choices.none.value,free.choices.none.value-.2);close(charged.choices['inspect:s0'].value,free.choices['inspect:s0'].value-.2);
});
test('an original result cannot be learned again through a different event identity or a reused query receipt',()=>{
 const m=new api.FileFiniteEvidence(config());m.observe(observed());const before=m.snapshot();
 assert.throws(()=>m.observe(observed({id:'alias'})));assert.deepEqual(m.snapshot(),before);
 assert.throws(()=>m.observe(observed({id:'g1/finite-pair',targetDecisionId:'g1',at:2})));assert.deepEqual(m.snapshot(),before);
});
test('independent complete trajectories reproduce values, costs, adaptive probabilities and paired model differences',()=>{
 const worlds=[];
 for(let variant=0;variant<4;variant++){
  const c=config();c.models.forEach((m,i)=>{m.prior=i? .75:.25;m.contexts={};for(const context of ['c','d']){const rows=[];let total=0;
   for(let code=0;code<16;code++){const weight=1+(code*7+i*11+variant*5+(context==='d'?3:0))%9;total+=weight;rows.push({query:[Boolean(code&1),Boolean(code&2)],goal:[Boolean(code&4),Boolean(code&8)],probability:weight});}
   for(const row of rows)row.probability/=total;m.contexts[context]=rows;
  }});worlds.push(c);
 }
 for(const w of worlds)for(const mode of ['full','frozen','reset','static'])for(const contexts of [['c'],['c','d']])for(const queryBudget of [0,2]){
  const input={contexts,queryBudget,creditBudget:contexts.length*3.4,additionalCostPerPair:.1,maxNodes:20000},r=new api.FileFiniteEvidence(w,mode).plan(input),reference=referenceFinitePlan(w,input,mode);
  assert.equal(r.selected,reference.selected);assert.deepEqual(Object.keys(r.choices),Object.keys(reference.choices));
  const mean=xs=>xs.reduce((n,v,i)=>n+v*w.models[i].prior,0);
  for(const [key,expected]of Object.entries(reference.choices)){const actual=r.choices[key];close(actual.value,expected.value);close(actual.increment,expected.value-reference.choices.none.value);
   close(actual.expectedGoals,mean(expected.goals));close(actual.expectedQueries,mean(expected.queries));close(actual.expectedCost,mean(expected.costs));assert.ok(actual.worstCaseCost<=input.creditBudget+1e-10);
   actual.modelValues.forEach((m,i)=>{close(m.value,expected.values[i]);close(m.increment,expected.values[i]-reference.choices.none.values[i]);});
  }
 }
});
test('rare positive likelihood is numerically unresolved rather than impossible, and no normalization is invented',()=>{
 const c=config();c.models=[{id:'tiny',prior:1,contexts:{c:[{query:[true,false],goal:[true,false],probability:1e-13},{query:[false,true],goal:[false,true],probability:1-1e-13}]}}];
 const m=new api.FileFiniteEvidence(c);assert.equal(m.forecast('c',{scope:'s0',label:true}).status,'numerically-unresolved');m.observe(observed());assert.equal(m.snapshot().status,'numerically-unresolved');assert.equal(m.snapshot().weights,null);const recovered=new api.FileFiniteEvidence(c);recovered.restore(m.snapshot());assert.deepEqual(recovered.snapshot(),m.snapshot());
});
const finiteReadout=api?Object.fromEntries(['full','frozen','reset'].map(mode=>{const m=new api.FileFiniteEvidence(config(),mode);return [mode,{one:plan(m,{contexts:['c'],creditBudget:3.3}),two:plan(m)}];})):null;
const report={suite:'file-finite-evidence',runtime:process.version,classification:'explicit finite model counterexamples; no environmental policy-benefit claim',independentTrajectoryCases:api?64:0,results,finiteReadout},i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify(report,null,2));console.log(JSON.stringify({...report,finiteReadout:finiteReadout?Object.fromEntries(Object.entries(finiteReadout).map(([m,r])=>[m,{oneIncrement:r.one.choices['inspect:s0'].increment,twoIncrement:r.two.choices['inspect:s0'].increment}])):null},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
