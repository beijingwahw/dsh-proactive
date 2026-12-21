// Real-time controlled mechanism. Run: node --import tsx scripts/run-file-information.mjs --output DIR
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import {performance} from 'node:perf_hooks';
import {FileChangeDomain} from '../src/runtime/file-change-domain.ts';
const flag=process.argv.indexOf('--output'),out=path.resolve(flag<0?'benchmarks/proactive/evidence-upgrade/phase3-batch1/experiment-v2':process.argv[flag+1]);
if(fs.existsSync(path.join(out,'manifest.json')))throw new Error('use a new output directory; prior evidence is immutable');
fs.mkdirSync(out,{recursive:true});
const protocolFile='benchmarks/proactive/file-information.protocol.json',p=JSON.parse(fs.readFileSync(protocolFile)),sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const sources=['scripts/run-file-information.mjs','scripts/score-file-information.mjs','src/runtime/file-change-domain.ts','src/runtime/file-change-learner.ts','src/runtime/file-change-contract.ts','src/runtime/file-information-policy.ts','src/scope-hazard.ts','src/plasticity/loop.ts'];
const manifest={protocol:p,protocolSha256:sha(fs.readFileSync(protocolFile)),sources:Object.fromEntries(sources.map(f=>[f,sha(fs.readFileSync(f))])),completed:false,runs:[],startedAt:Date.now()};
const save=()=>fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2));save();
const journal=(file,row)=>fs.appendFileSync(file,JSON.stringify(row)+'\n');
const totalCPU=process.cpuUsage(),totalStart=performance.now();let ownedCPU=0,ownedWall=0;
async function measure(fn){
  const cpu=process.cpuUsage(),start=performance.now(),startedAt=Date.now();let value,error;
  try{value=await fn();}catch(e){error=e instanceof Error?e.message:String(e);}
  const elapsedMs=performance.now()-start,used=process.cpuUsage(cpu),endedAt=Date.now(),cpuMs=(used.user+used.system)/1000;
  ownedCPU+=cpuMs;ownedWall+=elapsedMs;
  return {value,measurement:{startedAt,endedAt,elapsedMs,cpuUserUs:used.user,cpuSystemUs:used.system,cpuMs,...(error?{error}:{})}};
}
try{
  for(let world=0;world<p.worldSeeds.length;world++){
    let rng=p.worldSeeds[world]>>>0;const draw=()=>{rng=(Math.imul(1664525,rng)+1013904223)>>>0;return rng/4294967296;};
    const schedule=Array.from({length:p.trainTasks+p.evalTasks},(_,step)=>p.scopes.map((_,i)=>draw()<(i===(p.worldSeeds[world]%2+(step>=p.trainTasks?1:0))%2?.8:.2)));
    fs.writeFileSync(path.join(out,`private-controller-${world}.json`),JSON.stringify({world,schedule}));
    const cases=p.cases.map(c=>{
      const runId=`world-${world}-${c.id}`,root=path.join(out,runId);fs.mkdirSync(path.join(root,'input'),{recursive:true});
      for(const s of p.scopes)fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));
      return {...c,runId,root,domain:null,config:{root,scopes:p.scopes,tenantId:`${p.id}/${runId}`,seed:p.policySeed,mode:c.mode,objective:'valid-config',information:c.information}};
    });
    for(let step=0;step<schedule.length;step++){
      const ordered=cases.slice(step%cases.length).concat(cases.slice(0,step%cases.length));
      for(const c of ordered){
        const windowStart=Date.now()+p.planningLeadMs,phase=step<p.trainTasks?'train':'eval';
        const task={id:`${phase}-${String(step).padStart(3,'0')}`,phase,windowStart,windowEnd:windowStart+p.windowMs,deadlineAt:windowStart+p.windowMs+p.deadlineSlackMs};
        const started=performance.now(),startedAt=Date.now(),plan=await measure(async()=>{
          if(!c.domain||step===16)c.domain=new FileChangeDomain(c.config);
          return c.domain.plan(task);
        });
        if(plan.measurement.error)throw new Error(`${c.runId}/${task.id}/plan: ${plan.measurement.error}`);
        const pre={step,task,hostBudget:p.hostBudget,startedAt,decision:plan.value.decision,information:plan.value.information};
        journal(path.join(c.root,'before-information.jsonl'),pre);
        const t={started,startedAt,plan:plan.measurement,query:null,action:null,verify:null};
        await new Promise(resolve=>setTimeout(resolve,Math.max(0,task.windowEnd-Date.now())));
        for(let i=0;i<p.scopes.length;i++)fs.writeFileSync(path.join(c.root,'input',p.scopes[i]+'.txt'),JSON.stringify({schema:'config.v1',revision:step+1,value:schedule[step][i]?42+i:-1,unit:'ms'}));
        const over=()=>performance.now()-t.started>p.hostBudget.wallMs||['plan','query','action','verify'].reduce((sum,k)=>sum+(t[k]?.cpuMs??0),0)>p.hostBudget.cpuMs;
        let error;
        if(over())error='host-budget-before-query';
        else{
          const query=await measure(()=>c.domain.prepareAction(task.id));t.query=query.measurement;
          if(query.measurement.error)error=query.measurement.error;
          else{
            journal(path.join(c.root,'before-action.jsonl'),{step,task,decision:query.value.decision,information:query.value.information});
            if(over())error='host-budget-before-action';
            else{const action=await measure(()=>c.domain.execute(task.id,step%2?'prospective':'ordinary'));t.action=action.measurement;error=action.measurement.error;}
          }
        }
        const verified=await measure(()=>c.domain.settle(task.id));t.verify=verified.measurement;error??=verified.measurement.error;
        const elapsedMs=performance.now()-t.started,endedAt=Date.now(),cpuMs=['plan','query','action','verify'].reduce((sum,k)=>sum+(t[k]?.cpuMs??0),0);
        const phaseWallMs=['plan','query','action','verify'].reduce((sum,k)=>sum+(t[k]?.elapsedMs??0),0);
        const resources={startedAt:t.startedAt,endedAt,elapsedMs,cpuMs,phaseWallMs,waitingAndSchedulingMs:elapsedMs-phaseWallMs,phases:{plan:t.plan,query:t.query,action:t.action,verify:t.verify}};
        journal(path.join(c.root,'results.jsonl'),{step,record:verified.value??c.domain.records().at(-1),resources,...(error?{error}:{})});
        if(error||!verified.value?.applied)throw new Error(`${c.runId}/${task.id}: ${error??'unresolved result; retained without fake reward'}`);
      }
      if(step%2===1)console.log(`World ${world}: ${step+1}/${schedule.length} task groups completed`);
    }
    for(const c of cases){
      const recovered=new FileChangeDomain(c.config);if(JSON.stringify(recovered.learner.snapshot())!==JSON.stringify(c.domain.learner.snapshot()))throw new Error('semantic recovery mismatch');
      const files=['before-information.jsonl','before-action.jsonl','results.jsonl','state.json'];
      manifest.runs.push({world,caseId:c.id,runId:c.runId,files:Object.fromEntries(files.map(f=>[f,sha(fs.readFileSync(path.join(c.root,f)))])),semanticRecovery:true});save();
    }
  }
  manifest.completed=true;
}catch(e){manifest.failure=e instanceof Error?e.message:String(e);process.exitCode=1;console.error(manifest.failure);}
finally{
  const used=process.cpuUsage(totalCPU);manifest.completedAt=Date.now();manifest.measurement={totalCpuMs:(used.user+used.system)/1000,totalWallMs:performance.now()-totalStart,policyOwnedCpuMs:ownedCPU,policyOwnedPhaseWallMs:ownedWall,excludedCpuMs:(used.user+used.system)/1000-ownedCPU};save();
}
