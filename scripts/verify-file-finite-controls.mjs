// Run: node --import tsx scripts/verify-file-finite-controls.mjs
import fs from 'node:fs';import assert from 'node:assert/strict';
import {FileFiniteEvidence} from '../src/runtime/file-finite-evidence.ts';import {referenceFinitePlan} from './lib/file-finite-reference.mjs';
const results=[],near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,`${a} != ${b}`);
function test(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1800)});}}
const world=()=>({version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],models:[0,1].map(m=>({id:'m'+m,prior:.5,contexts:{c:[false,true].map(q=>({query:[q,!q],goal:m?[!q,q]:[q,!q],probability:.5}))}}))});
const event=(i,q=true,y=q,phase='eval')=>({id:'g'+i+'/finite-pair',context:'c',phase,at:i+1,sourceDecisionId:'q'+i,targetDecisionId:'g'+i,query:{scope:'s0',label:q,behaviorProbability:1},goal:{scope:'s0',outcome:y,behaviorProbability:.5}});
const draw=(n=0)=>({version:'file-finite-feedback-draw.v1',method:'host-uniform-48.v1',sourceId:'independent-regression-draws',numerator:n});
const input={contexts:['c','c'],queryBudget:2,creditBudget:6.6,additionalCostPerPair:0,maxNodes:40000};
test('empty historical bank suppresses only synthetic goal learning; actual evidence remains true',()=>{
 const m=new FileFiniteEvidence(world(),'shuffled'),e=event(0);m.observe(e,draw());const s=m.snapshot();assert.deepEqual(s.weights,[.5,.5]);assert.deepEqual(s.events,[e]);
 assert.equal(s.feedback[0].borrowedTargetDecisionId,null);assert.equal(s.feedback[0].label,null);near(s.logPredictiveProbability,Math.log(.25));
});
test('resampling references a previous selected result and cannot rewrite the current failure or propensity',()=>{
 const m=new FileFiniteEvidence(world(),'shuffled');m.observe(event(0),draw());const e=event(1,false,false);m.observe(e,draw());const s=m.snapshot();assert.deepEqual(s.weights,[0,1]);assert.deepEqual(s.events[1],e);
 assert.equal(s.feedback[1].borrowedTargetDecisionId,'g0');assert.equal(s.feedback[1].label,true);assert.equal(s.feedback[1].kind,'synthetic-resampled-goal');
 const copy=new FileFiniteEvidence(world(),'shuffled');copy.restore(s);assert.deepEqual(copy.snapshot(),s);const bad=structuredClone(s);bad.feedback[1].borrowedTargetDecisionId='g1';assert.throws(()=>copy.restore(bad));assert.deepEqual(copy.snapshot(),s);
});
test('unknown draws, alias draws and unknown original probabilities fail atomically',()=>{
 const m=new FileFiniteEvidence(world(),'shuffled');assert.throws(()=>m.observe(event(0)));m.observe(event(0),draw());const s=m.snapshot();m.observe(event(0),draw());assert.deepEqual(m.snapshot(),s);
 assert.throws(()=>m.observe(event(0),draw(1)));const e=event(1);e.goal.behaviorProbability=null;assert.throws(()=>m.observe(e,draw()));assert.deepEqual(m.snapshot(),s);
});
test('missing current goal feedback cannot borrow an old label and is distinct from an empty bank',()=>{
 const m=new FileFiniteEvidence(world(),'shuffled');m.observe(event(0),draw());const before=m.snapshot().weights,e=event(1);e.query={scope:null,label:null,behaviorProbability:1};e.goal.outcome=null;m.observe(e,draw());
 assert.deepEqual(m.snapshot().weights,before);assert.equal(m.snapshot().feedback[1].kind,'missing-current-goal');assert.equal(m.snapshot().feedback[1].label,null);assert.equal(m.snapshot().feedback[1].borrowedTargetDecisionId,null);
});
test('training ignores evaluation ablations and its finite plans agree with full factual learning',()=>{
 for(const mode of ['frozen','reset','static','shuffled']){const m=new FileFiniteEvidence(world(),mode),full=new FileFiniteEvidence(world());
  const planned=m.plan(input,'train');near(planned.choices['inspect:s0'].increment,3.925);assert.equal(planned.selected,'inspect:s0');
  m.observe(event(0,true,true,'train'));full.observe(event(0,true,true,'train'));assert.deepEqual(m.snapshot().weights,full.snapshot().weights);
 }
});
test('the shuffled two-pair plan cannot silently retain full learning value',()=>{
 const m=new FileFiniteEvidence(world(),'shuffled'),p=m.plan(input);assert.equal(p.selected,'none');near(p.choices['inspect:s0'].increment,-.4);assert.equal(p.policyValueIdentifiable,false);
});
test('synthetic belief elimination cannot erase a still-possible true mechanism from continuation value',()=>{
 const m=new FileFiniteEvidence(world(),'shuffled'),e=event(0);e.query={scope:null,label:null,behaviorProbability:1};m.observe(e,draw());assert.deepEqual(m.snapshot().weights,[.5,.5]);
 const actual=m.plan(input),expected=referenceFinitePlan(world(),input,'shuffled',{weights:m.snapshot().weights,history:m.snapshot().events});
 // The first borrowed label creates unwarranted confidence and induces a
 // second paid query. Neither query improves expected goals: two costs = 0.8.
 assert.equal(actual.selected,'none');near(expected.choices['inspect:s0'].value-expected.choices.none.value,-.8);near(actual.choices['inspect:s0'].increment,-.8);
});
test('independent full trajectories reproduce shuffled values with unequal priors and historical label frequencies',()=>{
 const w=world();for(const [i,m]of w.models.entries()){m.prior=i?.3:.7;const p=i?.2:.8;m.contexts.c=[false,true].flatMap(q=>[false,true].map(y=>({query:[q,!q],goal:[y,!y],probability:.5*(q===y?p:1-p)})));}
 for(const n of [0,1,3]){const m=new FileFiniteEvidence(w,'shuffled');for(let i=0;i<n;i++)m.observe(event(i,i%2===0,i%3===0),draw(i*13));
  const s=m.snapshot();for(const phase of ['train','eval'])for(const contexts of [['c'],['c','c']])for(const queryBudget of [0,2]){
   const x={...input,contexts,queryBudget},actual=m.plan(x,phase),expected=referenceFinitePlan(w,x,'shuffled',{phase,weights:s.weights,history:s.events});assert.equal(actual.selected,expected.selected);
   for(const [key,value]of Object.entries(expected.choices)){near(actual.choices[key].value,value.value);near(actual.choices[key].increment,value.value-expected.choices.none.value);}
  }
 }
});
const report={suite:'file-finite-controls',classification:'synthetic control semantics and independently enumerated conditional values; no empirical policy advantage',results},i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
