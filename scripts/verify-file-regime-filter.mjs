// Run: node --import tsx scripts/verify-file-regime-filter.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {FileFiniteEvidence} from '../src/runtime/file-finite-evidence.ts';
import {referenceFinitePlan} from '../src/runtime/finite-evidence-audit/file-finite-reference.mjs';

const context='suite', groups=['A','A','B','B'];
const matrix=[[49,7,1,7],[7,49,7,1],[7,1,7,49],[1,7,49,7]].map(row=>row.map(p=>p/64));
const locked=[[7,1,0,0],[1,7,0,0],[0,0,1,7],[0,0,7,1]].map(row=>row.map(p=>p/8));
function world(estimator='joint'){
  return {version:'file-finite-evidence-world.v5', scopes:['left','right'],
    assumptions:['independent-emissions-given-current-mechanism-and-context','all-scopes-revised','on-time-valid-manifest',
      'query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],
    transition:{families:groups,matrix,referenceMatrix:locked,estimator},
    models:groups.map((_,i)=>({id:'s'+i,prior:Number(i===0),contexts:{[context]:[false,true].map(q=>{
      const y=i%2?!q:q;return {query:[q,!q],goal:[y,!y],probability:.5};
    })}}))};
}
const args={contexts:[context,context],queryBudget:2,creditBudget:12,additionalCostPerPair:0,maxNodes:50000};
const event=(t,q,y)=>({id:'a'+t+'/finite-pair',sourceDecisionId:'q'+t,targetDecisionId:'a'+t,context,at:t,phase:'train',
  query:{scope:q===null?null:'left',label:q,behaviorProbability:1},goal:{scope:'left',outcome:y,behaviorProbability:.5}});
const close=(x,y)=>assert.ok(Number.isFinite(x)&&Math.abs(x-y)<1e-10,JSON.stringify([x,y]));
const results=[];
const check=(name,fn)=>{const detail=fn();results.push({name,...detail});};
check('a missing pair permits a physical change but supplies zero regime evidence',()=>{
  const d=new FileFiniteEvidence(world());
  d.observe(event(1,null,null));
  assert.deepEqual(d.snapshot().weights,matrix[0]);
  const plan=d.plan(args);
  assert.deepEqual(plan.regimeBelief,{A:7/8,B:1/8});
  assert.equal(plan.familyBelief,undefined);
  assert.equal(d.snapshot().logPredictiveProbability,0);
  d.observe(event(2,true,false));
  close(d.plan(args).regimeBelief.B,.5);
  return {noEvidenceProbability:1/8,afterEvidence:.5};
});
check('hidden paths independently recover likelihood, current beliefs and a restarted estimator',()=>{
  const stream=[event(1,true,true),event(2,false,null),event(3,null,true),event(4,false,true),event(5,true,true)];
  let pathsChecked=0;
  for(const estimator of ['joint','reference']){
    const w=world(estimator);w.models.forEach(m=>m.prior=.25);
    const d=new FileFiniteEvidence(w),transition=estimator==='joint'?matrix:locked;
    let paths=w.models.map((m,i)=>({i,p:m.prior}));
    for(const e of stream){
      paths=paths.flatMap(({i,p})=>w.models[i].contexts[context].filter(r=>(e.query.label===null||r.query[0]===e.query.label)
        &&(e.goal.outcome===null||r.goal[0]===e.goal.outcome)).flatMap(r=>transition[i].flatMap((edge,j)=>
          edge?[{i:j,p:p*r.probability*edge}]:[])));
      d.observe(e);const s=d.snapshot(),z=paths.reduce((sum,x)=>sum+x.p,0);
      s.weights.forEach((v,i)=>close(v,paths.filter(x=>x.i===i).reduce((sum,x)=>sum+x.p/z,0)));
      close(s.logPredictiveProbability,Math.log(z));
      const recovered=new FileFiniteEvidence(w);recovered.restore(s);recovered.observe(e);
      assert.deepEqual(recovered.snapshot(),s);pathsChecked+=paths.length;
    }
    const p=d.plan(args),s=d.snapshot(),independent=referenceFinitePlan(w,args,'full',{weights:p.weights,history:s.events});
    for(const [key,v] of Object.entries(independent.choices)){
      close(p.choices[key].value,v.value);
      close(p.choices[key].expectedGoals,v.goals.reduce((sum,g,i)=>sum+p.weights[i]*g,0));
    }
  }
  return {pathsChecked};
});
check('older persistent-family worlds reject the cross-family edge',()=>{
  assert.throws(()=>new FileFiniteEvidence({...world(),version:'file-finite-evidence-world.v4'}),/family change/);
  const bad=structuredClone(world());bad.transition.matrix[1][0]+=1/2**48;
  assert.throws(()=>new FileFiniteEvidence(bad),/transition row/);return {};
});
check('persistent hypotheses must be closed under both physical and reference transitions',()=>{
  const w=structuredClone(world());w.transition.persistentFamilies=['h0','h0','h1','h1'];
  assert.throws(()=>new FileFiniteEvidence(w),/family change/);
  w.transition.matrix=locked;w.transition.referenceMatrix=matrix;
  assert.throws(()=>new FileFiniteEvidence(w),/family change/);
  w.transition.referenceMatrix=locked;w.transition.families=['A','B','A','B'];
  w.models.forEach(m=>m.prior=.25);
  const d=new FileFiniteEvidence(w);d.observe(event(1,true,false));
  const p=d.plan(args);
  assert.deepEqual(p.familyBelief,{h0:.5,h1:.5});assert.deepEqual(p.regimeBelief,{A:.5,B:.5});
  const wrong=structuredClone(w);wrong.transition.persistentFamilies.pop();
  assert.throws(()=>new FileFiniteEvidence(wrong),/persistent families/);
  return {persistent:p.familyBelief,current:p.regimeBelief};
});
const report={node:process.version,results};
if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(report));
