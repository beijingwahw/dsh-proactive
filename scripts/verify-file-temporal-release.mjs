import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compileFileFiniteProgram,validateFileFiniteProgram,FileFiniteReleaseController } from '../dist/index.mjs';
import { createBaselinePolicy } from '../src/policy/policy-types.ts';
import { auditFileFiniteControlState } from '../src/runtime/finite-evidence-audit/file-finite-control-audit.mjs';
import { finiteDigest } from '../src/runtime/file-finite-binding.ts';

const [location,output,reportPath]=process.argv.slice(2),root=path.resolve(location),dest=path.resolve(output);
assert.ok(!fs.existsSync(dest));fs.mkdirSync(dest,{recursive:true});
const p=JSON.parse(fs.readFileSync(path.join(root,'protocol.json'))),results=[];
for(const estimator of ['filtered','last-pair']){
 try{
  const c=p.cases.find(c=>c.estimator===estimator&&c.mode==='full'&&c.queryControl==='value'&&fs.existsSync(path.join(root,c.id+'.eval.done.json')));
  assert.ok(c);const sourceRoot=path.join(root,c.id),newPriors=[.5,.5],id='tested-'+estimator;
  const program=compileFileFiniteProgram({sourceRoot,policy:createBaselinePolicy(id,1),mode:'full',createdAt:110000,validUntil:194000,newPriors,
   perRun:{pairs:1,queries:1,tariff:4,forecastAlpha:.05}});
  validateFileFiniteProgram(program);
  const world=program.template.finiteEvidence.world,initial=world.models.map(m=>m.prior);
  assert.deepEqual(initial,estimator==='last-pair'?newPriors:program.fit.weights);
  assert.deepEqual(world.temporal.redrawWeights??initial,[.65,.35],'source renewal distribution changed during refit');
  assert.equal(program.fit.rule,estimator==='last-pair'?'cold-context-retrieval.v1':'transfer-predictive-prior.v1');
  const {digest,...forged}=structuredClone(program);forged.template.finiteEvidence.world.temporal.redrawWeights.reverse();
  assert.throws(()=>validateFileFiniteProgram({...forged,digest:finiteDigest(forged)}),/refit contradicts/);
  const config={root:path.join(dest,estimator),programs:[program],initialPolicyId:id,limits:{runs:1,queries:1,tariff:4,forecastAlpha:.05},
   now:()=>now,actionDraw:()=>2**47};
  fs.mkdirSync(config.root);
  let now=120000;const release=new FileFiniteReleaseController(config),context=Object.keys(world.models[0].contexts)[0];
  const target={id:'future-g',windowStart:124000,windowEnd:125000,deadlineAt:126000};
  const query={id:'future-q',phase:'eval',purpose:'observation-only',windowStart:121000,windowEnd:122000,deadlineAt:123000,evidencePlan:{context,target}};
  const goal={...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context,taskId:query.id}};
  const inventory=(rev,s)=>Buffer.from(JSON.stringify({schema:'config.v1',revision:rev,value:s==='s0'?42:-1,unit:'ms'}));
  release.reserveRun({id:'future',pairs:[{query,goal}],initial:Object.fromEntries(world.scopes.map(s=>[s,inventory(0,s).toString('base64')]))});
  const snapshot=await release.withRun('future',async d=>{
   now=query.windowStart;const r=await d.plan(query),plan=r.decision.context.finiteEvidence.plan;
   assert.deepEqual(plan.weights,initial);if(estimator==='last-pair')assert.equal(plan.retrievedEventId,null);
   const write=rev=>{for(const s of world.scopes)fs.writeFileSync(path.join(d.root,'input',s+'.txt'),inventory(rev,s));};
   now=query.windowEnd;write(1);await d.acquireInformation(query.id);d.closeUnexecuted(query.id,'observation only');
   now=goal.windowStart;await d.plan(goal);now=goal.windowEnd;write(2);await d.execute(goal.id);d.settle(goal.id);return d.snapshot();
  });
  const scored=auditFileFiniteControlState(snapshot);assert.equal(scored.pairs,1);
  const reopened=new FileFiniteReleaseController(config);await reopened.withRun('future',d=>assert.deepEqual(d.snapshot(),snapshot));
  results.push({estimator,passed:true,id,sourceCase:c.id,initial,fit:program.fit.weights,renewal:world.temporal.redrawWeights,goals:scored.goals});
 }catch(e){results.push({estimator,passed:false,error:e.message.slice(0,400)});}
}
const report={node:process.version,results,passed:results.every(r=>r.passed)};
fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report));if(!report.passed)process.exitCode=1;
