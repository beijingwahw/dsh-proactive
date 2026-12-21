// Run: node scripts/verify-file-goal-score.mjs
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import crypto from 'node:crypto';import assert from 'node:assert/strict';
import {scoreFileGoalValue} from './score-file-goal-value.mjs';
const i=process.argv.indexOf('--evidence'),source=path.resolve(i>=0?process.argv[i+1]:'benchmarks/proactive/evidence-upgrade/phase2-batch7/experiment');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'goal-score-'));fs.cpSync(source,root,{recursive:true});
const manifestFile=path.join(root,'manifest.json'),manifestRaw=fs.readFileSync(manifestFile,'utf8'),manifest=JSON.parse(manifestRaw),run=manifest.runs[0];
const preFile=path.join(root,run.runId,'before-action.jsonl'),postFile=path.join(root,run.runId,'results.jsonl'),preRaw=fs.readFileSync(preFile,'utf8'),postRaw=fs.readFileSync(postFile,'utf8');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex'),results=[],baseline=scoreFileGoalValue(root);
function mutate(fn){
  const pre=preRaw.trim().split('\n').map(JSON.parse),post=postRaw.trim().split('\n').map(JSON.parse),m=JSON.parse(manifestRaw);fn(post[16].record,pre[16]);
  const a=pre.map(JSON.stringify).join('\n')+'\n',b=post.map(JSON.stringify).join('\n')+'\n';fs.writeFileSync(preFile,a);fs.writeFileSync(postFile,b);
  m.runs[0].beforeSha256=hash(a);m.runs[0].resultsSha256=hash(b);fs.writeFileSync(manifestFile,JSON.stringify(m));
}
function check(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}finally{fs.writeFileSync(preFile,preRaw);fs.writeFileSync(postFile,postRaw);fs.writeFileSync(manifestFile,manifestRaw);}}
try{
  check('claimed semantic success and rewards are ignored in favor of fixed source-byte validation',()=>{
    mutate(r=>{r.verdict={goalAchieved:true,netValue:1e9,accepted:{s0:true,s1:true,s2:true,s3:true}};});assert.deepEqual(scoreFileGoalValue(root),baseline);
  });
  check('independent prediction scores use the frozen conditional and joint forecasts',()=>{
    mutate((r,p)=>{for(const s of r.decision.candidates){const c=r.decision.context;c.conditionalPredictions[s]*=.9;r.decision.predictions[s]=c.rawPredictions[s]*c.conditionalPredictions[s];const q=r.decision.predictions[s];c.expectedNetValue[s]=10*q-.2-.1-1-.4-.5*(1-q);}p.decision=structuredClone(r.decision);});
    const report=scoreFileGoalValue(root);assert.equal(report.totals[0].netValue,baseline.totals[0].netValue);assert.notEqual(report.totals[0].conditionalGoalBrier,baseline.totals[0].conditionalGoalBrier);
  });
  check('unknown conditional forecasts cannot be filled with priors at scoring time',()=>{
    mutate((r,p)=>{delete r.decision.context.conditionalPredictions;p.decision=structuredClone(r.decision);});assert.throws(()=>scoreFileGoalValue(root));
  });
  check('semantic aliases of hidden future acceptance are excluded from decision context',()=>{
    mutate((r,p)=>{r.decision.context.futureValidScope='s2';p.decision=structuredClone(r.decision);});assert.throws(()=>scoreFileGoalValue(root));
  });
  check('fabricated source observations cannot change the fixed task truth',()=>{
    mutate(r=>{r.observation.files[r.decision.chosenModel]=Buffer.from(JSON.stringify({schema:'config.v1',revision:17,value:123,unit:'ms'})).toString('base64');});assert.throws(()=>scoreFileGoalValue(root));
  });
  check('self-reported expected value must include the signed failure and resource costs',()=>{
    mutate((r,p)=>{r.decision.context.expectedNetValue.s0=1000;p.decision=structuredClone(r.decision);});assert.throws(()=>scoreFileGoalValue(root));
  });
}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const report=process.argv.indexOf('--report');if(report>=0)fs.writeFileSync(process.argv[report+1],JSON.stringify({suite:'file-goal-score',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
