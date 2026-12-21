// Run: node scripts/verify-file-information-score.mjs
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';
import {scoreFileInformation} from './score-file-information.mjs';
const arg=process.argv.indexOf('--evidence'),source=path.resolve(arg>=0?process.argv[arg+1]:'benchmarks/proactive/evidence-upgrade/phase3-batch1/experiment-v2');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'information-score-'));fs.cpSync(source,root,{recursive:true});
const manifestFile=path.join(root,'manifest.json'),manifestRaw=fs.readFileSync(manifestFile,'utf8'),manifest=JSON.parse(manifestRaw),run=manifest.runs[0];
const raw=Object.fromEntries(Object.keys(run.files).map(f=>[f,fs.readFileSync(path.join(root,run.runId,f),'utf8')]));
const sha=x=>crypto.createHash('sha256').update(x).digest('hex'),results=[];
const baseline=scoreFileInformation(root);
function mutate(fn){
  const m=JSON.parse(manifestRaw),files=Object.fromEntries(Object.entries(raw).map(([f,s])=>[f,f.endsWith('.jsonl')?s.trim().split('\n').map(JSON.parse):JSON.parse(s)]));
  fn({manifest:m,pre:files['before-information.jsonl'],action:files['before-action.jsonl'],post:files['results.jsonl'],state:files['state.json']});
  for(const [f,value] of Object.entries(files)){const text=f.endsWith('.jsonl')?value.map(JSON.stringify).join('\n')+'\n':JSON.stringify(value);fs.writeFileSync(path.join(root,run.runId,f),text);m.runs[0].files[f]=sha(text);}
  fs.writeFileSync(manifestFile,JSON.stringify(m));
}
function check(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}finally{for(const [f,text] of Object.entries(raw))fs.writeFileSync(path.join(root,run.runId,f),text);fs.writeFileSync(manifestFile,manifestRaw);}}
try{
  check('agent-reported goal, cost and net reward cannot alter independent totals',()=>{
    mutate(({post,state})=>{for(const r of [post[8].record,state.records[8]])r.verdict={goalAchieved:true,netValue:1e9,costs:{total:0}};});assert.deepEqual(scoreFileInformation(root),baseline);
  });
  check('post-result prediction replacement contradicts the original pre-action journal',()=>{
    mutate(({post,state})=>{for(const r of [post[8].record,state.records[8]])r.decision.predictions.s0=.123;});assert.throws(()=>scoreFileInformation(root));
  });
  check('unknown actual propensity is not replaced by a uniform distribution',()=>{
    mutate(({action,post,state})=>{action[8].decision.behaviorProbabilities=null;for(const r of [post[8].record,state.records[8]])r.decision.behaviorProbabilities=null;});assert.throws(()=>scoreFileInformation(root));
  });
  check('hidden-label aliases in original context are rejected even if repeated logs and hashes agree',()=>{
    mutate(({pre,post,state})=>{pre[8].decision.context.futureValidScope='s0';for(const r of [post[8].record,state.records[8]])r.priorDecision.context.futureValidScope='s0';});assert.throws(()=>scoreFileInformation(root));
  });
  check('fabricated source observations cannot replace the fixed controller task truth',()=>{
    mutate(({post,state})=>{for(const r of [post[8].record,state.records[8]])r.observation.files.s0=Buffer.from('{}').toString('base64');});assert.throws(()=>scoreFileInformation(root));
  });
  check('measured planning CPU changes net value even when the agent reward is untouched',()=>{
    mutate(({post,manifest})=>{const z=post[8].resources;z.phases.plan.cpuUserUs+=1000;z.phases.plan.cpuMs+=1;z.cpuMs+=1;manifest.measurement.policyOwnedCpuMs+=1;manifest.measurement.excludedCpuMs-=1;});
    const report=scoreFileInformation(root);assert.ok(Math.abs(report.totals[0].netValue-baseline.totals[0].netValue+.001)<1e-8);
  });
  check('resource overruns remain visible and disqualify the within-budget claim',()=>{
    mutate(({post,manifest})=>{const z=post[8].resources;z.phases.plan.cpuUserUs+=600000;z.phases.plan.cpuMs+=600;z.cpuMs+=600;manifest.measurement.totalCpuMs+=600;manifest.measurement.policyOwnedCpuMs+=600;});
    const report=scoreFileInformation(root);assert.equal(report.withinBudget,false);assert.ok(report.totals[0].budgetViolations>baseline.totals[0].budgetViolations);
  });
}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const report=process.argv.indexOf('--report');if(report>=0)fs.writeFileSync(process.argv[report+1],JSON.stringify({suite:'file-information-score',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
