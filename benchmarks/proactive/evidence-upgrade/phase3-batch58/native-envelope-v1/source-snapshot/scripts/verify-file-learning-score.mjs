// Run: node scripts/verify-file-learning-score.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {scoreFileExperiment} from './score-verified-file-learning.mjs';
const source=path.resolve('benchmarks/proactive/evidence-upgrade/phase2-batch6/experiment-v3');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'file-score-')),results=[];
fs.cpSync(source,root,{recursive:true});
const manifestFile=path.join(root,'manifest.json'),originalManifest=fs.readFileSync(manifestFile,'utf8'),manifest=JSON.parse(originalManifest);
const run=manifest.runs[0],file=path.join(root,run.runId,'results.jsonl'),before=path.join(root,run.runId,'before-action.jsonl');
const original=fs.readFileSync(file,'utf8'),originalBefore=fs.readFileSync(before,'utf8'),hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const baseline=scoreFileExperiment(root);
function mutate(fn){
  const output=original.trim().split('\n').map(JSON.parse),decisions=originalBefore.trim().split('\n').map(JSON.parse),m=JSON.parse(originalManifest);
  fn(output[16].record,decisions[16]);const raw=output.map(JSON.stringify).join('\n')+'\n',pre=decisions.map(JSON.stringify).join('\n')+'\n';
  fs.writeFileSync(file,raw);fs.writeFileSync(before,pre);m.runs[0].resultsSha256=hash(raw);m.runs[0].decisionSha256=hash(pre);fs.writeFileSync(manifestFile,JSON.stringify(m));
}
function check(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}finally{fs.writeFileSync(file,original);fs.writeFileSync(before,originalBefore);fs.writeFileSync(manifestFile,originalManifest);}}
try{
  check('independent score ignores agent-reported reward and goal flags',()=>{
    mutate(r=>{r.verdict={goalAchieved:true,netValue:1e9,costs:{total:0},status:'goal-achieved'};});assert.deepEqual(scoreFileExperiment(root),baseline);
  });
  check('score uses original action-before prediction rather than a later posterior',()=>{
    mutate((r,d)=>{r.decision.predictions[r.decision.chosenModel]=0.123;d.decision=structuredClone(r.decision);});
    const changed=scoreFileExperiment(root);assert.equal(changed.totals[0].netValue,baseline.totals[0].netValue);assert.notEqual(changed.totals[0].goalBrier,baseline.totals[0].goalBrier);
  });
  check('unknown behavior probabilities cannot become a uniform distribution',()=>{
    mutate((r,d)=>{r.decision.behaviorProbabilities=null;d.decision=structuredClone(r.decision);});assert.throws(()=>scoreFileExperiment(root));
  });
  check('hidden-label aliases outside the public context contract are rejected',()=>{
    mutate((r,d)=>{r.decision.context.nextScope='s2';d.decision=structuredClone(r.decision);});assert.throws(()=>scoreFileExperiment(root));
  });
  check('invalid signed probabilities cannot pass just because their sum is one',()=>{
    mutate((r,d)=>{const unchosen=Object.keys(r.decision.behaviorProbabilities).filter(s=>s!==r.decision.chosenModel);r.decision.behaviorProbabilities[unchosen[0]]-=0.3;r.decision.behaviorProbabilities[unchosen[1]]+=0.3;d.decision=structuredClone(r.decision);});assert.throws(()=>scoreFileExperiment(root));
  });
  check('an unfrozen or larger decision budget is not accepted as the fixed comparison',()=>{
    mutate((r,d)=>{r.decision.budget.tokens=1000;d.decision=structuredClone(r.decision);});assert.throws(()=>scoreFileExperiment(root));
  });
}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify({suite:'file-learning-score',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
