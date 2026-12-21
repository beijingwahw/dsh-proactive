// Opt-in existing filesystem domain. No ordinary project directories are touched.
// node --import tsx scripts/run-verified-file-learning.mjs [--output DIR]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { FileChangeDomain } from '../src/runtime/file-change-domain.ts';
const i=process.argv.indexOf('--output'),out=path.resolve(i<0?'benchmarks/proactive/evidence-upgrade/phase2-batch6/experiment':process.argv[i+1]);
if(fs.existsSync(path.join(out,'manifest.json')))throw new Error('experiment already exists; use a new output directory');
fs.mkdirSync(out,{recursive:true});
const protocolPath=path.resolve('benchmarks/proactive/verified-file-learning.protocol.json'),protocol=JSON.parse(fs.readFileSync(protocolPath));
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const sourcePaths=['scripts/run-verified-file-learning.mjs','scripts/score-verified-file-learning.mjs','src/runtime/file-change-domain.ts','src/runtime/file-change-learner.ts','src/runtime/file-change-contract.ts','src/world-model.ts','src/scope-hazard.ts','src/plasticity/loop.ts'];
const manifest={protocol,protocolSha256:sha(fs.readFileSync(protocolPath)),sources:Object.fromEntries(sourcePaths.map(p=>[p,sha(fs.readFileSync(p))])),completed:false,runs:[]};
// Seal protocol and source versions before generating or inspecting outcomes.
fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2));
function random(seed){let s=seed>>>0;return()=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return s/4294967296;};}
for(let world=0;world<protocol.worldSeeds.length;world++){
  const seed=protocol.worldSeeds[world],rng=random(seed),schedule=[];
  // Private controller data: never included in decision context or learner arguments.
  for(let step=0;step<protocol.trainTasks+protocol.evalTasks;step++){
    const hot=(seed%protocol.scopes.length+(step>=protocol.trainTasks?1:0))%protocol.scopes.length;
    schedule.push(protocol.scopes.map((_,s)=>rng()<(s===hot?protocol.hotChangeProbability:protocol.coldChangeProbability)));
  }
  fs.writeFileSync(path.join(out,`controller-${world}.json`),JSON.stringify({world,seed,schedule}));
  for(const mode of protocol.modes){
    const runId=`world-${world}-${mode}`,root=path.join(out,runId);fs.mkdirSync(path.join(root,'input'),{recursive:true});
    for(const scope of protocol.scopes)fs.writeFileSync(path.join(root,'input',`${scope}.txt`),`initial:${scope}`);
    let clock=100000;
    const config={root,scopes:protocol.scopes,tenantId:`world-${world}`,seed:protocol.policySeed,mode,now:()=>clock};
    let domain=new FileChangeDomain(config);const decisionsFile=path.join(root,'before-action.jsonl'),resultsFile=path.join(root,'results.jsonl');
    for(let step=0;step<schedule.length;step++){
      clock=100000+step*protocol.windowMs;
      if(step===40){domain=new FileChangeDomain(config);domain.resumeLearning();}
      const phase=step<protocol.trainTasks?'train':'eval',task={id:`${phase}-${String(step).padStart(3,'0')}`,phase,windowStart:clock,windowEnd:clock+protocol.windowMs,deadlineAt:clock+protocol.windowMs+protocol.deadlineSlackMs};
      const planned=await domain.plan(task);
      // Actual immutable action-before record is on disk before changing the world.
      fs.appendFileSync(decisionsFile,JSON.stringify({step,task,decision:planned.decision,operationId:planned.operationId})+'\n');
      for(let s=0;s<protocol.scopes.length;s++)if(schedule[step][s])fs.writeFileSync(path.join(root,'input',`${protocol.scopes[s]}.txt`),`revision:${step}:${s}`);
      clock=task.windowEnd;
      await domain.execute(task.id,step%2===0?'ordinary':'prospective');
      const record=domain.settle(task.id);fs.appendFileSync(resultsFile,JSON.stringify({step,record})+'\n');
    }
    // Verify final restart too; a hash match is not the learner recovery check.
    new FileChangeDomain(config);
    manifest.runs.push({world,mode,runId,decisionSha256:sha(fs.readFileSync(decisionsFile)),resultsSha256:sha(fs.readFileSync(resultsFile))});
    fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2));
    console.log(`Completed ${runId}: ${schedule.length} verified tasks`);
  }
}
manifest.completed=true;fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2));
console.log(`Evidence: ${out}`);
