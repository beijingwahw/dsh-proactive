// Run: node --import tsx scripts/verify-file-transition-families.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FileFiniteEvidence } from '../src/runtime/file-finite-evidence.ts';
import { referenceFinitePlan } from '../src/runtime/finite-evidence-audit/file-finite-reference.mjs';

const near=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<2e-10,`${a} != ${b}`);
const results=[];
const test=(name,f)=>results.push({name,...f()});
const assumptions=['independent-emissions-given-current-mechanism-and-context','all-scopes-revised',
  'on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'];
function world(noisy=false){
  const matrix=[[.875,.125,0,0],[.125,.875,0,0],[0,0,.125,.875],[0,0,.875,.125]];
  const referenceMatrix=matrix.map((row,i)=>i<2?[...row]:[0,0,...matrix[i-2].slice(0,2)]);
  const models=matrix.map((_,i)=>({id:'m'+i,prior:.25,contexts:{c:[true,false].flatMap(q=>{
    const goal=i%2===0?q:!q;
    return (noisy?[goal,!goal]:[goal]).map(y=>({query:[q,!q],goal:[y,!y],probability:noisy?(goal===y?.45:.05):.5}));
  })}}));
  return {version:'file-finite-evidence-world.v4',scopes:['x','y'],models,assumptions,
    transition:{families:['a','a','b','b'],estimator:'joint',matrix,referenceMatrix}};
}
const event=(i,q,y,phase='train')=>({id:'d'+i+'/finite-pair',sourceDecisionId:'q'+i,targetDecisionId:'d'+i,at:i,context:'c',phase,
  query:{scope:q===null?null:'x',label:q,behaviorProbability:1},goal:{scope:'x',outcome:y,behaviorProbability:.5}});
const args={contexts:['c','c'],queryBudget:2,creditBudget:9,maxNodes:50000,additionalCostPerPair:0};
test('identical marginal observations identify different laws from order alone',()=>{
  const read=labels=>{
    const d=new FileFiniteEvidence(world());
    labels.forEach((y,i)=>d.observe(event(i,true,y)));
    const p=d.plan(args);return p.familyBelief.a;
  };
  const blocked=read([true,true,false,false]),interleaved=read([true,false,true,false]);
  near(blocked,7/8);near(interleaved,1/344);
  return {blocked,interleaved};
});
test('partial observations propagate a latent state but never become a measured transition',()=>{
  const d=new FileFiniteEvidence(world());
  d.observe(event(0,true,true));d.observe(event(1,null,false));d.observe(event(2,true,true));
  near(d.plan(args).familyBelief.a,.5);
  const s=d.snapshot();d.observe(event(2,true,true));assert.deepEqual(d.snapshot(),s);
  const reopened=new FileFiniteEvidence(world());reopened.restore(s);
  assert.deepEqual(reopened.forecast('c'),d.forecast('c'));
  return {familyAfterGap:d.plan(args).familyBelief};
});
test('explicit latent-path probabilities recover the joint filtering weights and log score',()=>{
  const w=world(true),d=new FileFiniteEvidence(w);
  const es=[event(0,true,false),event(1,null,null),event(2,false,true),event(3,true,true),event(4,null,true)];
  // Enumerate paths without the online filter. An edge follows every closed
  // pair, even when the evaluator observes no label from that pair.
  let paths=w.models.map((m,i)=>({state:i,mass:m.prior}));
  for(const e of es){
    d.observe(e);
    paths=paths.flatMap(({state,mass})=>{
      const likelihood=w.models[state].contexts.c.filter(r=>(e.query.label===null||r.query[0]===e.query.label)
        &&(e.goal.outcome===null||r.goal[0]===e.goal.outcome)).reduce((n,r)=>n+r.probability,0);
      return w.transition.matrix[state].flatMap((p,j)=>p?[{state:j,mass:mass*likelihood*p}]:[]);
    });
    const z=paths.reduce((n,r)=>n+r.mass,0),s=d.snapshot();
    s.weights.forEach((v,j)=>near(v,paths.filter(r=>r.state===j).reduce((n,r)=>n+r.mass,0)/z));
    near(s.logPredictiveProbability,Math.log(z));
  }
  return {paths:paths.length,events:es.length};
});
test('physical continuation follows the registered kernel under a fixed belief or a reference filter',()=>{
  const w=world();w.models.forEach((m,i)=>{m.prior=Number(i===0);m.contexts.c=[true,false].map(q=>({
    query:[q,!q],goal:[i===0,i!==0],probability:.5}));});
  w.transition.matrix=[[0,1,0,0],[1,0,0,0],[0,0,0,1],[0,0,1,0]];
  w.transition.referenceMatrix=w.models.map((_,i)=>w.models.map((_,j)=>Number(i===j)));
  w.transition.estimator='reference';const d=new FileFiniteEvidence(w,'frozen');
  const p=d.plan({...args,queryBudget:0});
  near(p.choices.none.expectedGoals,1);near(p.choices.none.value,4.7);
  return {expectedGoals:p.choices.none.expectedGoals,value:p.choices.none.value};
});
test('all estimators and five learning controls agree with independent two-step path scoring',()=>{
  let choices=0;
  for(const estimator of ['joint','reference','last-pair'])for(const mode of ['full','frozen','reset','shuffled','static']){
    const w=world(true);w.transition.estimator=estimator;
    const d=new FileFiniteEvidence(w,mode);
    d.observe(event(0,true,false));d.observe(event(1,false,false));
    d.observe(event(2,true,true,'eval'),mode==='shuffled'?{version:'file-finite-feedback-draw.v1',method:'crypto-uniform-48',numerator:7}:undefined);
    for(const n of [1,2]){
      const a={...args,contexts:Array(n).fill('c')},p=d.plan(a),s=d.snapshot();
      const ref=referenceFinitePlan(w,a,mode,{weights:p.weights,history:s.events,feedback:s.feedback});
      assert.equal(p.selected,ref.selected);
      for(const [k,r] of Object.entries(ref.choices)){
        near(p.choices[k].value,r.value);
        p.choices[k].modelValues.forEach((v,i)=>near(v.value,r.values[i]));
        choices++;
      }
    }
  }
  return {choices};
});
test('a malformed kernel, a cross-family edge or a modified checkpoint fails closed',()=>{
  for(const update of [
    t=>{t.matrix[0]=[.875,.125-2**-48,0,0];},t=>{t.matrix[0]=[.875,0,.125,0];},
    t=>{t.matrix[0]=Array(4);}, t=>{t.referenceMatrix[0]=[0,-1,0,2];},
    t=>{t.families.pop();},t=>{t.matrix[1][0]=NaN;}
  ]){const w=world();update(w.transition);assert.throws(()=>new FileFiniteEvidence(w));}
  const d=new FileFiniteEvidence(world());d.observe(event(0,true,true));const s=d.snapshot();
  [s.weights[0],s.weights[1]]=[s.weights[1],s.weights[0]];
  assert.throws(()=>d.restore(s));return {};
});
const report={node:process.version,results};if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(report));
