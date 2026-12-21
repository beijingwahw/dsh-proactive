import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {FileChangeDomain,FileFiniteReleaseController,compileFileFiniteProgram,validateFileFiniteProgram} from '../dist/index.mjs';
import {createBaselinePolicy} from '../src/policy/policy-types.ts';
import {finiteDigest} from '../src/runtime/file-finite-binding.ts';
import {auditFileFiniteControlState} from '../src/runtime/finite-evidence-audit/file-finite-control-audit.mjs';

const [raw,location,out]=process.argv.slice(2),p=JSON.parse(fs.readFileSync(path.join(raw,'protocol.json')));
const root=path.resolve(location);
const source=p.cases.find(c=>c.mode==='full'&&c.estimator==='joint'&&c.queryControl==='value');
const base={sourceRoot:path.resolve(raw,source.id),policy:createBaselinePolicy('cold-regime',1),mode:'full',createdAt:110000,
  validUntil:194000,perRun:{pairs:4,queries:4,tariff:14,forecastAlpha:.05},newPriors:[.25,.25,.25,.25]};
const lone=compileFileFiniteProgram(base);
assert.notDeepEqual(lone.fit.weights,base.newPriors);
assert.deepEqual(lone.template.finiteEvidence.world.models.map(m=>m.prior),base.newPriors,
  'a new independent sequence has no identified initial regime from the previous endpoint');
assert.throws(()=>compileFileFiniteProgram({...base,transfer:{rule:'independent-trajectory.v1',localWeights:[.5,.5,.5,.5]}}),/persistent family/);
assert.equal(lone.fit.rule,'independent-regime-prior.v1');
assert.ok(!fs.existsSync(root));fs.mkdirSync(root,{recursive:true});

const world=structuredClone(p.config.finiteEvidence.world),t=world.transition;
const persistent=['fixed','variable'],groups=persistent.flatMap(f=>Array(4).fill(f));
const block=(left,right)=>left.map(row=>[...row,0,0,0,0]).concat(right.map(row=>[0,0,0,0,...row]));
world.models=persistent.flatMap((_,h)=>world.models.map(m=>({...m,id:'h'+h+m.id,prior:.5*m.prior})));
world.transition={estimator:'joint',families:[...t.families,...t.families],persistentFamilies:groups,
  matrix:block(t.referenceMatrix,t.matrix),referenceMatrix:block(t.referenceMatrix,t.referenceMatrix)};
const config={...p.config,mode:'full',finiteEvidence:{...p.config.finiteEvidence,queryControl:'value',world,horizon:1,
  pairs:p.config.finiteEvidence.pairs.slice(0,8)}};
let clock=1000;
const scopes=world.scopes, context=Object.keys(world.models[0].contexts)[0];
const manifest=(revision,chosen,s)=>Buffer.from(JSON.stringify({schema:'config.v1',revision,value:s===chosen?42:-1,unit:'ms'}));
const initial=Object.fromEntries(scopes.map(s=>[s,manifest(0,'s1',s).toString('base64')]));
async function execute(domain,pairs,signals,relations){
  const choices=[];
  const write=(revision,good)=>{for(const s of scopes)fs.writeFileSync(path.join(domain.root,'input',s+'.txt'),manifest(revision,'s'+good,s));};
  for(const [i,{query,goal}]of pairs.entries()){
    clock=query.windowStart;
    const q=await domain.plan(query);
    clock=query.windowEnd;write(2*i+1,signals[i]);await domain.acquireInformation(query.id);
    domain.closeUnexecuted(query.id,'observation only');
    clock=goal.windowStart;await domain.plan(goal);clock=goal.windowEnd;
    const a=await domain.prepareAction(goal.id);
    const target=signals[i]^relations[i];write(2*i+2,target);
    await domain.execute(goal.id,i%2?'ordinary':'prospective');
    assert.deepEqual(domain.settle(goal.id).decision,a.decision);
    const plan=q.decision.context.finiteEvidence.plan;
    choices.push({weights:plan.weights,structure:plan.familyBelief,regime:plan.regimeBelief,
      action:a.decision.chosenModel,achieved:a.decision.chosenModel==='s'+target});
  }
  return choices;
}
const training=path.join(root,'source');fs.mkdirSync(path.join(training,'input'),{recursive:true});
for(const s of scopes)fs.writeFileSync(path.join(training,'input',s+'.txt'),Buffer.from(initial[s],'base64'));
const domain=new FileChangeDomain({...config,root:training,now:()=>clock,actionEntropy:{method:'host-uniform-48.v1',sourceId:'regime-test',
  draw:(id,stage)=>p.entropy[id][stage]}});
const readBits=s=>Array.from(s,Number);
await execute(domain,config.finiteEvidence.pairs,readBits('10010110'),readBits('01011111'));
const trained=domain.snapshot();
assert.equal(auditFileFiniteControlState(trained).pairs,8);

// Independently refit the registered structural mixture using only the labels
// the source actually bought and the original executed action's verified goal.
const local=[.5,.125,.25,.125],prior=[...local,...local].map(w=>w/2);
let weights=[...prior];
for(const event of trained.finiteEvidence.model.events){
  const qi=scopes.indexOf(event.query.scope),gi=scopes.indexOf(event.goal.scope);
  const filtered=weights.map((w,i)=>w*world.models[i].contexts[context].filter(row=>
    (event.query.label===null||row.query[qi]===event.query.label)&&(event.goal.outcome===null||row.goal[gi]===event.goal.outcome))
    .reduce((s,r)=>s+r.probability,0));
  const mass=filtered.reduce((a,b)=>a+b);
  weights=prior.map((_,j)=>filtered.reduce((s,w,i)=>s+w*world.transition.matrix[i][j]/mass,0));
}
const fixed=weights.slice(0,4).reduce((a,b)=>a+b),expected=[...local.map(w=>w*fixed),...local.map(w=>w*(1-fixed))];
assert.ok(Math.abs(fixed-.5)>1e-5);
const near=(x,y)=>assert.ok(Math.abs(x-y)<2e-12,JSON.stringify([x,y]));
const results=[];
for(const method of ['cold','transfer']){
  const input={...base,sourceRoot:training,policy:createBaselinePolicy('test-'+method,1),newPriors:prior};
  if(method==='transfer')input.transfer={rule:'independent-trajectory.v1',localWeights:[...local,...local]};
  const program=compileFileFiniteProgram(input);
  validateFileFiniteProgram(program);
  program.fit.weights.forEach((v,i)=>near(v,weights[i]));
  const start=method==='cold'?prior:expected;
  program.template.finiteEvidence.world.models.forEach((m,i)=>near(m.prior,start[i]));
  if(method==='transfer'){
    const {digest,...forged}=structuredClone(program);
    forged.template.finiteEvidence.world.models.forEach((m,i)=>m.prior=program.fit.weights[i]);
    assert.throws(()=>validateFileFiniteProgram({...forged,digest:finiteDigest(forged)}),/refit contradicts/);
  }
  const dir=path.join(root,method);fs.mkdirSync(dir);clock=120000;
  const options={root:dir,programs:[program],initialPolicyId:input.policy.id,limits:{runs:2,queries:8,tariff:28,forecastAlpha:.1},
    now:()=>clock,actionDraw:()=>2**47};
  const release=new FileFiniteReleaseController(options);
  for(const [index,relations]of ['0101','0011'].entries()){
    const id='fresh-'+index;clock=120000+index*30000;
    const pairs=Array.from({length:4},(_,i)=>{
      const at=clock+1000+i*6000,target={id:id+'-g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};
      const query={id:id+'-q'+i,phase:'eval',purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context,target}};
      return {query,goal:{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context,taskId:query.id}}};
    });
    release.reserveRun({id,pairs,initial});
    await release.withRun(id,async d=>{
      const rows=await execute(d,pairs,readBits('0101'),readBits(relations)),state=d.snapshot();
      rows[0].weights.forEach((w,i)=>near(w,start[i]));
      near(rows[0].structure.fixed,method==='cold'?.5:fixed);
      assert.deepEqual(Object.keys(rows[0].regime),['f0','f1']);
      const audit=auditFileFiniteControlState(state);
      assert.equal(audit.goals,rows.filter(r=>r.achieved).length);
      results.push({method,id,rows,goals:audit.goals});
    });
    await new FileFiniteReleaseController(options).withRun(id,d=>assert.equal(auditFileFiniteControlState(d.snapshot()).pairs,4));
  }
}
const report={node:process.version,plainWorld:{source:source.id,fitted:lone.fit.weights,independentStart:base.newPriors},
  structuralSource:{events:trained.finiteEvidence.model.events.length,fixed},results};
fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({fixed,goals:results.map(r=>r.goals)}));
