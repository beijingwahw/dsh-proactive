// node --import tsx scripts/run-file-randomized-information.mjs --output DIR
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {performance} from 'node:perf_hooks';
import {FileChangeDomain} from '../src/runtime/file-change-domain.ts';import {TaskResourceMeter} from '../src/runtime/task-resource-meter.ts';
const flag=process.argv.indexOf('--output'),out=path.resolve(flag<0?'benchmarks/proactive/evidence-upgrade/phase3-batch4/experiment':process.argv[flag+1]);
if(fs.existsSync(path.join(out,'manifest.json')))throw new Error('new output directory required');fs.mkdirSync(out,{recursive:true});
const protocolFile='benchmarks/proactive/file-randomized-information.protocol.json',p=JSON.parse(fs.readFileSync(protocolFile)),sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const sources=['scripts/run-file-randomized-information.mjs','scripts/score-file-randomized-information.mjs','src/world-model.ts','src/scope-window.ts','src/runtime/file-change-domain.ts','src/runtime/file-change-learner.ts','src/runtime/task-resource-meter.ts','src/runtime/file-information-policy.ts','src/runtime/file-change-contract.ts','scripts/lib/file-information-statistics.mjs'];
const manifest={protocol:p,protocolSha256:sha(fs.readFileSync(protocolFile)),sources:Object.fromEntries(sources.map(f=>[f,sha(fs.readFileSync(f))])),completed:false,training:[],runs:[]};
for(const f of [...sources,protocolFile]){const target=path.join(out,'source-snapshot',f);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(f,target);}
const save=()=>fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2)),journal=(file,row)=>fs.appendFileSync(file,JSON.stringify(row)+'\n');save();
const processStart=process.cpuUsage(),wallStart=performance.now();let taskCPU=0,taskWall=0;
function inputs(root){fs.mkdirSync(path.join(root,'input'),{recursive:true});for(const s of p.scopes)fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));}
async function task(c,step,phase,truth){
  const meter=new TaskResourceMeter(p.budget),windowStart=Date.now()+p.planningLeadMs;
  const t={id:phase==='train'?`train-${step}`:`${c.id}-eval-${step}`,phase,windowStart,windowEnd:windowStart+1000,deadlineAt:windowStart+2000};let error,record;
  try{
    const pre=await meter.phase('plan',async()=>{if(!c.domain||phase==='eval'&&step===12)c.domain=new FileChangeDomain(c.config);return c.domain.plan(t);});
    journal(path.join(c.root,'before-information.jsonl'),{step,task:t,budget:p.budget,decision:pre.decision,information:pre.information});
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,t.windowEnd-Date.now())));
    for(let i=0;i<p.scopes.length;i++)if(truth[i].changed)fs.writeFileSync(path.join(c.root,'input',p.scopes[i]+'.txt'),JSON.stringify({schema:'config.v1',revision:(phase==='train'?step:p.trainTasks+step)+1,value:truth[i].valid?42+i:-1,unit:'ms'}));
    if(!meter.withinBudget())throw new Error('whole-task-budget-before-information');
    const prepared=await meter.phase('information',()=>c.domain.prepareAction(t.id));
    journal(path.join(c.root,'before-action.jsonl'),{step,task:t,decision:prepared.decision,information:prepared.information});
    if(!meter.withinBudget())throw new Error('whole-task-budget-before-action');
    await meter.phase('action',()=>c.domain.execute(t.id,step%2?'prospective':'ordinary'));
  }catch(e){error=e instanceof Error?e.message:String(e);}
  try{record=await meter.phase('verify',()=>c.domain.settle(t.id));}catch(e){error??=e instanceof Error?e.message:String(e);record=c.domain?.records().at(-1);}
  const resources=meter.finish();taskCPU+=resources.cpuMs;taskWall+=resources.elapsedMs;
  journal(path.join(c.root,'results.jsonl'),{step,record,resources,...(error?{error}:{})});
  if(error||!record?.applied)throw new Error(`${c.id}/${t.id}: ${error??'unresolved outcome retained'}`);
}
try{
  for(let world=0;world<p.worldSeeds.length;world++){
    let rng=p.worldSeeds[world]>>>0;const draw=()=>{rng=(Math.imul(1664525,rng)+1013904223)>>>0;return rng/4294967296;};
    const schedule=Array.from({length:p.trainTasks+p.evalTasks},()=>p.scopes.map((_,i)=>({changed:draw()<p.changeProbability,valid:draw()<(i===p.worldSeeds[world]%4?.7:.3)})));
    fs.writeFileSync(path.join(out,`private-controller-${world}.json`),JSON.stringify(schedule));
    const root=path.join(out,`world-${world}-training`);inputs(root);
    const config={root,scopes:p.scopes,tenantId:`${p.id}/world-${world}`,seed:p.policySeed,mode:'full',objective:'valid-config',forecast:'task-window',information:'always',trainingInformation:'always'};
    const parent={id:'training',root,config,domain:null};for(let i=0;i<p.trainTasks;i++)await task(parent,i,'train',schedule[i]);
    const training=parent.domain.snapshot();fs.writeFileSync(path.join(root,'training-state.json'),JSON.stringify(training));
    manifest.training.push({world,runId:path.basename(root),records:training.records.length});save();
    const cases=p.cases.map(policy=>{
      const runId=`world-${world}-${policy.id}`,base=path.join(out,runId);fs.mkdirSync(base);
      for(const dir of ['input','artifacts'])fs.cpSync(path.join(root,dir),path.join(base,dir),{recursive:true});
      const state=parent.domain.trainingBranch(policy);assert.deepEqual(state.learner,training.learner);assert.deepEqual(state.records,training.records);assert.deepEqual(state.operations,training.operations);
      fs.writeFileSync(path.join(base,'state.json'),JSON.stringify(state));fs.writeFileSync(path.join(base,'training-start.json'),JSON.stringify(state));
      return {...policy,runId,root:base,domain:null,config:{...config,root:base,mode:policy.mode,information:policy.information}};
    });
    for(let i=0;i<p.evalTasks;i++){
      const ordered=cases.slice(i%cases.length).concat(cases.slice(0,i%cases.length));for(const c of ordered)await task(c,i,'eval',schedule[p.trainTasks+i]);
      if(i%2===1)console.log(`World ${world}: ${i+1}/${p.evalTasks} evaluation groups`);
    }
    for(const c of cases){const restored=new FileChangeDomain(c.config);assert.deepEqual(restored.learner.snapshot(),c.domain.learner.snapshot());manifest.runs.push({world,caseId:c.id,runId:c.runId,files:Object.fromEntries(['before-information.jsonl','before-action.jsonl','results.jsonl','state.json','training-start.json'].map(f=>[f,sha(fs.readFileSync(path.join(c.root,f)))]))});}save();
  }
  manifest.completed=true;
}catch(e){manifest.failure=e instanceof Error?e.message:String(e);process.exitCode=1;console.error(manifest.failure);}
finally{const used=process.cpuUsage(processStart);manifest.measurement={totalCpuMs:(used.user+used.system)/1000,totalWallMs:performance.now()-wallStart,taskCpuMs:taskCPU,taskWallMs:taskWall,outsideTasksCpuMs:(used.user+used.system)/1000-taskCPU};save();}
