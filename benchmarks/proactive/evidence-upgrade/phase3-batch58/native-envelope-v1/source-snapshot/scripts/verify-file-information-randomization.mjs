// node --import tsx scripts/verify-file-information-randomization.mjs
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {chooseFileInformation} from '../src/runtime/file-information-policy.ts';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/runtime/file-change-domain.ts');
const results=[];async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
const prior={s0:.7,s1:.4,s2:.2};
await check('randomized information records actual half-probabilities only for none and the preselected query',()=>{
  const a=chooseFileInformation(prior,'randomized',.4,.25),b=chooseFileInformation(prior,'randomized',.4,.75),best=chooseFileInformation(prior,'always',.4).selected;
  assert.equal(a.selected,'none');assert.equal(b.selected,best);assert.deepEqual(a.predictions,b.predictions);assert.deepEqual(a.probabilities,b.probabilities);
  assert.equal(a.probabilities.none,.5);assert.equal(a.probabilities[best],.5);assert.equal(Object.values(a.probabilities).filter(p=>p===0).length,2);
});
await check('unknown draw is never imputed and boundary sampling is explicit',()=>{
  for(const x of [undefined,null,NaN,Infinity,-.1,1])assert.throws(()=>chooseFileInformation(prior,'randomized',.4,x));
  assert.equal(chooseFileInformation(prior,'randomized',.4,0).selected,'none');assert.notEqual(chooseFileInformation(prior,'randomized',.4,.5).selected,'none');
});
await check('exploration can measure negative predicted query value without calling it a benefit',()=>{
  const x=chooseFileInformation({s0:1,s1:0},'randomized',.4,.75);assert.notEqual(x.selected,'none');assert.equal(x.predictedGain[x.selected],-.4);assert.equal(chooseFileInformation({s0:1,s1:0},'value',.4).selected,'none');
});
async function fixture(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'file-random-info-'));let now=10000;try{fs.mkdirSync(path.join(root,'input'));for(const s of ['s0','s1'])fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));const config={root,scopes:['s0','s1'],tenantId:'random-test',seed:5931,mode:'full',objective:'valid-config',forecast:'task-window',information:'randomized',now:()=>now};const d=new FileChangeDomain(config);await fn({root,config,d,time:t=>now=t});}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}}
const task={id:'random',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000};
await check('preaction random draw and probability survive preparation retry and restart exactly',()=>fixture(async({config,d})=>{
  const r=await d.plan(task),q=r.information.decision,random=q.context.randomization;assert.equal(random.method,'crypto-uniform-48');assert.ok(Number.isSafeInteger(random.numerator)&&random.numerator>=0&&random.numerator<2**48);
  assert.equal(q.chosenModel==='none',random.numerator<2**47);assert.equal(q.behaviorProbabilities[q.chosenModel],.5);assert.deepEqual(await d.plan(task),r);
  const restored=new FileChangeDomain(config);assert.deepEqual(await restored.plan(task),r);assert.deepEqual(restored.snapshot(),d.snapshot());
}));
await check('write failure retains the original lottery rather than drawing again to get a preferred action',()=>fixture(async({d,config})=>{
  const flush=d.flush.bind(d);let fail=true;d.flush=()=>{if(fail)throw new Error('disk');flush();};await assert.rejects(d.plan(task));const first=d.records()[0];fail=false;
  assert.deepEqual(await d.plan(task),first);assert.deepEqual(new FileChangeDomain(config).records()[0],first);
}));
await check('query/no-query is bound to original selection and real artifact through learning and recovery',()=>fixture(async({d,config,root,time})=>{
  const r=await d.plan(task);for(const s of ['s0','s1'])fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:1,value:42,unit:'ms'}));time(11000);
  await d.execute(task.id);const out=d.settle(task.id);assert.equal(out.verdict.goalAchieved,true);assert.deepEqual(out.information.decision,r.information.decision);
  assert.equal(out.information.attempts,r.information.decision.chosenModel==='none'?0:1);assert.deepEqual(new FileChangeDomain(config).snapshot(),d.snapshot());
}));
await check('substituted randomization or invented uniform probabilities are rejected on recovery',()=>fixture(async({d,config,root})=>{
  await d.plan(task);const saved=d.snapshot();for(const change of [s=>s.records[0].information.decision.context.randomization.numerator=2**48,s=>s.records[0].information.decision.context.randomization.method='posthoc',s=>s.records[0].information.decision.behaviorProbabilities=null]){const s=structuredClone(saved);change(s);fs.writeFileSync(path.join(root,'state.json'),JSON.stringify(s));assert.throws(()=>new FileChangeDomain(config));}
}));
const report={suite:'file-information-randomization',results};const i=process.argv.indexOf('--report');if(i>=0){fs.mkdirSync(path.dirname(process.argv[i+1]),{recursive:true});fs.writeFileSync(process.argv[i+1],JSON.stringify(report,null,2));}console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
