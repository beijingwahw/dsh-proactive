// Run: node --import tsx scripts/run-file-goal-value.mjs --output DIR
// A separate predeclared experiment; never rewrite the earlier v1 world-learning report.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {FileChangeDomain} from '../src/runtime/file-change-domain.ts';
const flag=process.argv.indexOf('--output'),out=path.resolve(flag<0?'benchmarks/proactive/evidence-upgrade/phase2-batch7/experiment':process.argv[flag+1]);
if(fs.existsSync(path.join(out,'manifest.json')))throw new Error('use a new output directory; prior evidence is immutable');
fs.mkdirSync(out,{recursive:true});
const protocolFile='benchmarks/proactive/file-goal-value.protocol.json',p=JSON.parse(fs.readFileSync(protocolFile)),hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const sources=['scripts/run-file-goal-value.mjs','scripts/score-file-goal-value.mjs','src/runtime/file-change-domain.ts','src/runtime/file-change-learner.ts','src/runtime/file-change-contract.ts','src/scope-hazard.ts','src/plasticity/loop.ts','src/core/evidence.ts'];
const manifest={protocol:p,protocolSha256:hash(fs.readFileSync(protocolFile)),sources:Object.fromEntries(sources.map(file=>[file,hash(fs.readFileSync(file))])),completed:false,runs:[]};
fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2));
for(let world=0;world<p.worldSeeds.length;world++){
  let random=p.worldSeeds[world]>>>0;const draw=()=>{random=(Math.imul(1664525,random)+1013904223)>>>0;return random/4294967296;};
  const schedule=[];
  for(let step=0;step<p.trainTasks+p.evalTasks;step++){
    const preferred=(p.worldSeeds[world]%4+(step>=p.trainTasks?1:0))%4;
    schedule.push(p.scopes.map((_,i)=>draw()<(i===preferred?0.9:0.1)));
  }
  fs.writeFileSync(path.join(out,`private-controller-${world}.json`),JSON.stringify({world,schedule}));
  for(const mode of p.modes){
    const runId=`world-${world}-${mode}`,root=path.join(out,runId);fs.mkdirSync(path.join(root,'input'),{recursive:true});
    for(const scope of p.scopes)fs.writeFileSync(path.join(root,'input',`${scope}.txt`),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));
    let clock=200000;
    const config={root,scopes:p.scopes,tenantId:`goal-world-${world}`,seed:p.policySeed,mode,objective:'valid-config',now:()=>clock};
    let domain=new FileChangeDomain(config);const before=path.join(root,'before-action.jsonl'),after=path.join(root,'results.jsonl');
    for(let step=0;step<schedule.length;step++){
      clock=200000+step*p.windowMs;
      if(step===48){domain=new FileChangeDomain(config);domain.resumeLearning();}
      const phase=step<p.trainTasks?'train':'eval',task={id:`${phase}-${String(step).padStart(3,'0')}`,phase,windowStart:clock,windowEnd:clock+1000,deadlineAt:clock+1100};
      const r=await domain.plan(task);fs.appendFileSync(before,JSON.stringify({step,task,decision:r.decision,operationId:r.operationId})+'\n');
      for(let s=0;s<4;s++)fs.writeFileSync(path.join(root,'input',`${p.scopes[s]}.txt`),JSON.stringify({schema:'config.v1',revision:step+1,value:schedule[step][s]?42+s:-1,unit:'ms'}));
      clock=task.windowEnd;await domain.execute(task.id,step%2?'prospective':'ordinary');
      fs.appendFileSync(after,JSON.stringify({step,record:domain.settle(task.id)})+'\n');
    }
    new FileChangeDomain(config);
    manifest.runs.push({world,mode,runId,beforeSha256:hash(fs.readFileSync(before)),resultsSha256:hash(fs.readFileSync(after))});
    fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2));console.log(`Completed ${runId}`);
  }
}
manifest.completed=true;fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2));console.log(`Evidence: ${out}`);
