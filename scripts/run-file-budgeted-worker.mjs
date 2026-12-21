// Real-clock lifecycle worker. Synthetic task law; genuine file operations and OS costs.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';
import {FileChangeDomain,FileFiniteReleaseController,compileFileFiniteProgram} from '../src/index.ts';
import {createBaselinePolicy} from '../src/policy/policy-types.ts';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
const [root,stageId]=process.argv.slice(2),read=p=>JSON.parse(fs.readFileSync(p)),hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v,digest=v=>hash(JSON.stringify(canonical(v)));
const setup=read(path.join(root,'setup.json'));for(const [file,h]of Object.entries(setup.code))assert.equal(hash(fs.readFileSync(file)),h,'registered code changed');
const inventory=(revision,good)=>Object.fromEntries([0,1].map(i=>['s'+i,Buffer.from(JSON.stringify({schema:'config.v1',revision,value:good===null||good===i?42:-1,unit:'ms'})).toString('base64')]));
const schedule=(prefix,at)=>Array.from({length:2},(_,i)=>{const start=at+6000*i,target={id:prefix+'-g'+i,windowStart:start+3000,windowEnd:start+4000,deadlineAt:start+5000};return {query:{id:prefix+'-q'+i,phase:'eval',purpose:'observation-only',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000,evidencePlan:{context:'c',target}},goal:{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:prefix+'-q'+i}}};});
const wait=at=>new Promise(resolve=>setTimeout(resolve,Math.max(0,at-Date.now())));
async function execute(d,pairs,expected){const before=[],actions=[];
 for(let i=0;i<pairs.length;i++)for(const [stage,t]of [pairs[i].query,pairs[i].goal].entries()){
  await wait(t.windowStart-500);before.push(structuredClone(await d.plan(t)));await wait(t.windowEnd);
  for(const [scope,bytes]of Object.entries(expected[i][stage?'goal':'query']))fs.writeFileSync(path.join(d.root,'input',scope+'.txt'),Buffer.from(bytes,'base64'));
  if(!stage){await d.acquireInformation(t.id);d.closeUnexecuted(t.id,'registered observation-only task');}
  else{actions.push(structuredClone(await d.prepareAction(t.id)));await d.execute(t.id,i%2?'ordinary':'prospective');d.settle(t.id);}
 }
 fs.writeFileSync(path.join(d.root,'before.json'),JSON.stringify(before));fs.writeFileSync(path.join(d.root,'actions.json'),JSON.stringify(actions));auditFileFiniteControlState(d.snapshot());
}
let subject,outputs;
if(stageId==='source'){
 const dir=path.join(root,'source');fs.mkdirSync(path.join(dir,'input'),{recursive:true});for(const [s,v]of Object.entries(inventory(0,null)))fs.writeFileSync(path.join(dir,'input',s+'.txt'),Buffer.from(v,'base64'));
 const template=structuredClone(setup.template),pairs=schedule('source',Date.now()+1200);template.finiteEvidence.world.models.forEach((m,i)=>m.prior=i?.75:.25);
 const d=new FileChangeDomain({...template,root:dir,mode:'full',informationBudget:2,actionEntropy:{method:'host-uniform-48.v1',sourceId:'finite-release-host-48.v1',draw:()=>crypto.randomBytes(6).readUIntBE(0,6)},finiteEvidence:{...template.finiteEvidence,pairs,tariffBudget:6.6}});
 await execute(d,pairs,[0,1].map(i=>({query:inventory(i*2+1,i),goal:inventory(i*2+2,1-i)})));subject=hash(fs.readFileSync(path.join(dir,'state.json')));outputs={state:subject};
}else if(stageId.endsWith('-fit')){
 const role=stageId.slice(0,-4),program=compileFileFiniteProgram({sourceRoot:path.join(root,'source'),policy:createBaselinePolicy(role,role==='candidate'?2:1),mode:role==='candidate'?'full':'static',createdAt:Date.now(),validUntil:Date.now()+86400000,newPriors:[.5,.5],perRun:{pairs:2,queries:2,tariff:6.6,forecastAlpha:.005}});
 fs.writeFileSync(path.join(root,role+'-program.json'),JSON.stringify(program));subject=program.digest;outputs={program:subject};
}else{
 const plan=read(path.join(root,'plan.json'));
 if(stageId==='audit'){
  const programs=Object.values(plan.programs);for(const p of programs)auditFileFiniteControlState(read(path.join(p.source.root,'state.json')));
  const runs={};for(const r of plan.runs){const file=path.join(plan.series.releaseRoot,'run-'+digest(r.id),'state.json');auditFileFiniteControlState(read(file));runs[r.id]=hash(fs.readFileSync(file));}subject=plan.id;outputs={runs};
 }else{
  const run=plan.runs.find(r=>r.id===stageId);assert.ok(run);const release=plan.series.releaseRoot;fs.mkdirSync(release,{recursive:true});
  const c=new FileFiniteReleaseController({root:release,programs:Object.values(plan.programs),initialPolicyId:'baseline',limits:{runs:8,queries:16,tariff:52.8,forecastAlpha:.04}});
  c.reserveRun({id:run.id,pairs:run.pairs,initial:run.initial,trial:{policyId:plan.programs[run.role].policy.id,suiteId:plan.id}});
  await c.withRun(run.id,d=>execute(d,run.pairs,run.expected));const dir=path.join(release,'run-'+digest(run.id));subject=run.id;outputs=Object.fromEntries(['state.json','before.json','actions.json'].map(f=>[f,hash(fs.readFileSync(path.join(dir,f)))]));
 }
}
fs.writeFileSync(path.join(root,'costs',stageId,'completion.json'),JSON.stringify({version:'file-finite-cost-completion.v1',stageId,pid:process.pid,at:Date.now(),subject,outputs}),{flag:'wx'});
console.log(JSON.stringify({stageId,subject,complete:true}));
