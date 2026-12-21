// Run: node scripts/verify-file-window-score.mjs
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';
import {scoreFileWindowInformation} from './score-file-window-information.mjs';
const flag=process.argv.indexOf('--evidence'),source=path.resolve(flag<0?'benchmarks/proactive/evidence-upgrade/phase3-batch2/experiment':process.argv[flag+1]);
const root=fs.mkdtempSync(path.join(os.tmpdir(),'window-score-'));fs.cpSync(source,root,{recursive:true});const manifestFile=path.join(root,'manifest.json'),manifestRaw=fs.readFileSync(manifestFile,'utf8'),manifest=JSON.parse(manifestRaw),run=manifest.runs[0];
const raw=Object.fromEntries(Object.keys(run.files).map(f=>[f,fs.readFileSync(path.join(root,run.runId,f),'utf8')])),hash=x=>crypto.createHash('sha256').update(x).digest('hex'),results=[];
const baseline=scoreFileWindowInformation(root);
function mutate(fn){const m=JSON.parse(manifestRaw),files=Object.fromEntries(Object.entries(raw).map(([f,s])=>[f,f.endsWith('.jsonl')?s.trim().split('\n').map(JSON.parse):JSON.parse(s)]));
  fn({m,pre:files['before-information.jsonl'],action:files['before-action.jsonl'],post:files['results.jsonl'],state:files['state.json'],start:files['training-start.json']});
  for(const [f,x] of Object.entries(files)){const text=f.endsWith('.jsonl')?x.map(JSON.stringify).join('\n')+'\n':JSON.stringify(x);fs.writeFileSync(path.join(root,run.runId,f),text);m.runs[0].files[f]=hash(text);}fs.writeFileSync(manifestFile,JSON.stringify(m));}
function check(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}finally{for(const [f,text] of Object.entries(raw))fs.writeFileSync(path.join(root,run.runId,f),text);fs.writeFileSync(manifestFile,manifestRaw);}}
try{
  check('agent goal and reward claims do not affect source-based net value',()=>{mutate(({post,state})=>{for(const r of [post[0].record,state.records[12]])r.verdict={goalAchieved:true,netValue:1e9};});assert.deepEqual(scoreFileWindowInformation(root),baseline);});
  check('common training means equal learned state, not a matching re-signed hash',()=>{mutate(({start})=>{start.learner.randomState++;});assert.throws(()=>scoreFileWindowInformation(root));});
  check('hidden label aliases cannot enter original decision context',()=>{mutate(({pre,post,state})=>{for(const d of [pre[0].decision,post[0].record.priorDecision,state.records[12].priorDecision])d.context.futureValidScope='s2';});assert.throws(()=>scoreFileWindowInformation(root));});
  check('unknown probabilities are not replaced while scoring',()=>{mutate(({action,post,state})=>{for(const d of [action[0].decision,post[0].record.decision,state.records[12].decision])d.behaviorProbabilities=null;});assert.throws(()=>scoreFileWindowInformation(root));});
  check('CPU outside named phases is charged from the complete task counter',()=>{mutate(({post,m})=>{const z=post[0].resources;z.end.cpu.user+=1000;z.cpuMs++;z.outsidePhaseCpuMs++;m.measurement.taskCpuMs++;m.measurement.totalCpuMs++;});const score=scoreFileWindowInformation(root);assert.ok(Math.abs(score.totals[0].netValue-baseline.totals[0].netValue+.001)<1e-8);});
  check('omitting outside-phase CPU cannot make a full task cheaper',()=>{mutate(({post})=>{post[0].resources.cpuMs=post[0].resources.phaseCpuMs-1;});assert.throws(()=>scoreFileWindowInformation(root));});
  check('resource limit verdicts are recomputed from raw counters',()=>{mutate(({post,m})=>{const i=post.findIndex(x=>x.resources.withinBudget);assert.ok(i>=0);const z=post[i].resources;z.end.cpu.user+=600000;z.cpuMs+=600;z.outsidePhaseCpuMs+=600;z.withinBudget=false;m.measurement.taskCpuMs+=600;m.measurement.totalCpuMs+=600;});const score=scoreFileWindowInformation(root);assert.equal(score.withinTaskBudget,false);assert.ok(score.totals[0].budgetViolations>baseline.totals[0].budgetViolations);});
}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const arg=process.argv.indexOf('--report');if(arg>=0)fs.writeFileSync(process.argv[arg+1],JSON.stringify({suite:'file-window-score',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
