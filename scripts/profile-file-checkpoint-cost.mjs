// node --import tsx scripts/profile-file-checkpoint-cost.mjs
// CPU microbenchmark on the retained mature state. Logical deadlines here are
// deliberately not a real-time experiment or an advantage/acceptance score.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import {performance} from 'node:perf_hooks';
import {FileChangeDomain as Before} from '../.verifier-tmp/evidence-upgrade-batch12/profile-before/src/runtime/file-change-domain.ts';
import {FileChangeDomain as After} from '../src/runtime/file-change-domain.ts';
const base=path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch2/experiment/world-0-full-value'),seed=JSON.parse(fs.readFileSync(path.join(base,'state.json'))),results=[];
let start=Math.max(Date.now(),seed.records.at(-1).observation.at+2000);
for(let pair=0;pair<3;pair++)for(const [name,Domain] of pair%2?[['after',After],['before',Before]]:[['before',Before],['after',After]]){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'checkpoint-profile-'));let now=start;
  try{
    for(const dir of ['input','artifacts'])fs.cpSync(path.join(base,dir),path.join(root,dir),{recursive:true});fs.writeFileSync(path.join(root,'state.json'),JSON.stringify(seed));
    const domain=new Domain({root,...seed.config,now:()=>now});let writes=0;const flush=domain.flush.bind(domain);domain.flush=()=>{writes++;return flush();};
    const cpu=process.cpuUsage(),wall=performance.now();const r=await domain.plan({id:'profile-task',phase:'eval',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000});
    for(const s of seed.config.scopes)fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:100,value:42,unit:'ms'}));
    now=start+1000;await domain.prepareAction(r.task.id);await domain.execute(r.task.id,pair%2?'prospective':'ordinary');const out=domain.settle(r.task.id),used=process.cpuUsage(cpu),elapsed=performance.now()-wall;
    assert.equal(out.verdict.goalAchieved,true);new Domain({root,...seed.config,now:()=>now});
    results.push({pair,name,cpuMs:(used.user+used.system)/1000,elapsedMs:elapsed,checkpointCalls:writes,
      choice:out.decision.chosenModel,predictions:out.decision.predictions,probabilities:out.decision.behaviorProbabilities,queries:out.information.attempts,netValue:out.verdict.netValue,next:domain.learner.choose(start+2000,'eval')});
  }finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
}
for(let pair=0;pair<3;pair++){const [a,b]=results.filter(r=>r.pair===pair);for(const key of ['choice','predictions','probabilities','queries','netValue','next'])assert.deepEqual(a[key],b[key]);}
const summary=['before','after'].map(name=>{const rows=results.filter(r=>r.name===name);return {name,meanCpuMs:rows.reduce((s,r)=>s+r.cpuMs,0)/3,meanWallMs:rows.reduce((s,r)=>s+r.elapsedMs,0)/3,checkpointCalls:rows.map(r=>r.checkpointCalls)};});
const flag=process.argv.indexOf('--report'),output=flag<0?'benchmarks/proactive/evidence-upgrade/phase3-batch2/checkpoint-profile.json':process.argv[flag+1];
if(fs.existsSync(output))throw new Error('preserve previous profile; choose a new --report path');
fs.writeFileSync(output,JSON.stringify({claim:'serialization CPU profile only; logical deadlines; no policy improvement claim',summary,results},null,2));console.log(JSON.stringify(summary,null,2));
