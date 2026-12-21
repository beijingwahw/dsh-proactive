// Run: node --import tsx scripts/verify-file-temporal-evidence.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FileFiniteEvidence } from '../src/runtime/file-finite-evidence.ts';
import { referenceFinitePlan } from '../src/runtime/finite-evidence-audit/file-finite-reference.mjs';
const results = [];
const near = (a,b) => assert.ok(Math.abs(a-b)<1e-10, String(a)+' != '+b);
const check = (name,run) => { const values=run();results.push({name,...values}); };
function world(estimator='filtered',redrawProbability=.25){
 const scopes=['s0','s1'];
 return {version:'file-finite-evidence-world.v3',scopes,assumptions:['independent-emissions-given-current-mechanism-and-context',
  'all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],
  temporal:{estimator,redrawProbability},models:[0,1].map(i=>({id:'m'+i,prior:i?.25:.75,contexts:Object.fromEntries(['a','b'].map(c=>[c,
    [false,true].flatMap(q=>[false,true].map(y=>({query:[q,!q],goal:[y,!y],probability:(q===y)===(i===0)?.45:.05}))) ]))}))};
}
const event=(i,context,q,y,phase='train')=>({id:'g'+i+'/finite-pair',sourceDecisionId:'q'+i,targetDecisionId:'g'+i,at:i,
 context,phase,query:{scope:q===null?null:'s0',label:q,behaviorProbability:1},goal:{scope:'s0',outcome:y,behaviorProbability:.5}});
const input={contexts:['a','a'],queryBudget:2,creditBudget:20,maxNodes:50000,additionalCostPerPair:0};
check('filter propagates an observed posterior exactly once per pair, including missing evidence',()=>{
 const d=new FileFiniteEvidence(world()), first=event(0,'a',true,true);
 d.observe(first);const expected=.75*(27/28)+.25*.75;
 near(d.snapshot().weights[0],expected);const p=d.plan(input);near(p.weights[0],expected);
 d.observe(first);near(d.snapshot().weights[0],expected);
 const next=event(1,'b',null,null);d.observe(next);near(d.snapshot().weights[0],.75*expected+.25*.75);
 const clone=new FileFiniteEvidence(world());clone.restore(d.snapshot());assert.deepEqual(clone.plan(input),d.plan(input));
 return {firstNextPrior:expected,afterMissing:d.snapshot().weights[0]};
});
check('last complete pair is read by context; unpurchased and missing evidence cannot replace it',()=>{
 const w=world('last-pair'), d=new FileFiniteEvidence(w);
 for(const e of [event(0,'a',true,true),event(1,'b',true,false),event(2,'a',null,true),event(3,'a',true,null)])d.observe(e);
 const a=d.plan({...input,contexts:['a']}),b=d.plan({...input,contexts:['b']});
 assert.equal(a.retrievedEventId,'g0/finite-pair');assert.equal(b.retrievedEventId,'g1/finite-pair');
 near(a.weights[0],27/28);near(b.weights[0],.25);
 const snapshot=d.snapshot(),reopened=new FileFiniteEvidence(w);reopened.restore(snapshot);
 assert.deepEqual(reopened.plan({...input,contexts:['b','a']}),d.plan({...input,contexts:['b','a']}));
 const forged=structuredClone(snapshot);forged.weights.reverse();assert.throws(()=>reopened.restore(forged));
 return {sourceA:a.retrievedEventId,sourceB:b.retrievedEventId};
});
check('two-pair utility averages over actual future mechanisms even for a frozen controller',()=>{
 const w=world('filtered',1);
 for(const [i,m] of w.models.entries())for(const c of ['a','b'])
  m.contexts[c]=[false,true].map(q=>({query:[q,!q],goal:[i===0,i===1],probability:.5}));
 const d=new FileFiniteEvidence(w,'frozen'),p=d.plan({...input,queryBudget:0});
 // Literal probability of first-scope selection is grid-rounded within 1e-14 of .95.
 const expected=[.95,.05].map(x=>10.5*(x+.725)-5.8);
 p.choices.none.modelValues.forEach((m,i)=>near(m.value,expected[i]));
 near(p.choices.none.expectedGoals,1.45);
 return {modelValues:expected,goals:p.choices.none.expectedGoals};
});
check('independent trajectory enumeration covers both horizons, all five controls and three estimators',()=>{
 let comparisons=0;
 for(const estimator of ['filtered','stationary','last-pair'])for(const mode of ['full','reset','static','frozen','shuffled']){
  const w=world(estimator),d=new FileFiniteEvidence(w,mode);
  for(const e of [event(0,'a',true,false),event(1,'b',false,false),event(2,'a',false,true,'eval')])
   d.observe(e,mode==='shuffled'&&e.phase==='eval'?{version:'file-finite-feedback-draw.v1',method:'crypto-uniform-48',numerator:2**46}:undefined);
  for(const contexts of [['a'],['a','b'],['b','a']]){
   const args={...input,contexts};
   const plan=d.plan(args),s=d.snapshot(),ref=referenceFinitePlan(w,args,mode,{phase:'eval',weights:plan.weights,history:s.events,feedback:s.feedback});
   assert.equal(plan.selected,ref.selected);
   for(const [key,row] of Object.entries(ref.choices)){
    near(plan.choices[key].value,row.value);
    for(const [i,m] of plan.choices[key].modelValues.entries())near(m.value,row.values[i]);
    comparisons++;
   }
  }
 }
 return {comparedChoices:comparisons};
});
check('malformed temporal definitions and a mismatched reader cannot reinterpret an existing snapshot',()=>{
 for(const h of [-.1,Infinity,1.01])assert.throws(()=>new FileFiniteEvidence(world('filtered',h)));
 for(const v of [[1],[-1,2],[.1,.5],[NaN,1]]){
  const w=world();w.temporal.redrawWeights=v;assert.throws(()=>new FileFiniteEvidence(w));
 }
 assert.throws(()=>new FileFiniteEvidence(world('unknown')));
 assert.throws(()=>new FileFiniteEvidence({...world(),version:'file-finite-evidence-world.v2'}));
 const saved=new FileFiniteEvidence(world()).snapshot();
 assert.throws(()=>new FileFiniteEvidence(world('last-pair')).restore(saved));return {};
});
check('renewal can enter a state with zero initial mass while the policy stays frozen',()=>{
 const w=world('filtered',1);w.temporal.redrawWeights=[0,1];w.models[0].prior=1;w.models[1].prior=0;
 for(const [i,m] of w.models.entries())m.contexts.a=[false,true].map(q=>({query:[q,!q],goal:[i===0,i===1],probability:.5}));
 const d=new FileFiniteEvidence(w,'frozen'),args={...input,queryBudget:0},plan=d.plan(args),ref=referenceFinitePlan(w,args,'frozen');
 near(plan.choices.none.expectedGoals,1);near(plan.choices.none.value,4.7);near(ref.choices.none.value,4.7);
 const active=new FileFiniteEvidence(w);active.observe(event(0,'a',true,true));assert.deepEqual(active.snapshot().weights,[0,1]);
 return {expectedGoals:plan.choices.none.expectedGoals,nextPrior:active.snapshot().weights};
});
const report={checks:results.length,results};
if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(report));
