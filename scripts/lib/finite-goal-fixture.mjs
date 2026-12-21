// Trusted-host fault fixture. OS reports here are SYNTHETIC, never native results.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v;
const digest=x=>hash(JSON.stringify(canonical(x)));
const inventory=(revision,good)=>Object.fromEntries([0,1].map(i=>['s'+i,Buffer.from(JSON.stringify({schema:'config.v1',revision,value:good===null||good===i?42:-1,unit:'ms'})).toString('base64')]));
const schedule=(id,at)=>Array.from({length:2},(_,i)=>{const start=at+6000*i,target={id:`${id}-g${i}`,windowStart:start+3000,windowEnd:start+4000,deadlineAt:start+5000};return {query:{id:`${id}-q${i}`,phase:'eval',purpose:'observation-only',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000,evidencePlan:{context:'c',target}},goal:{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:`${id}-q${i}`}}};});
export async function finiteGoalFixture(api,root){
 let now=190000;
 const programs=JSON.parse(fs.readFileSync('benchmarks/proactive/evidence-upgrade/phase3-batch42/fixtures-source/deployment-rollback/programs.json'));
 const roles={baseline:programs[0],candidate:programs[1]};
 const runs=['baseline','candidate'].map((role,i)=>({id:role+'-trial',role,pairs:schedule(role,200000+30000*i),initial:inventory(0,null),expected:[0,1].map(j=>({query:inventory(2*j+1,j%2),goal:inventory(2*j+2,1-j%2)}))}));
 const stages=[{id:'source',kind:'source',role:'shared',subject:programs[0].source.sha256},...['baseline','candidate'].map(role=>({id:role+'-fit',kind:'fit',role,subject:roles[role].digest})),...runs.map(r=>({id:r.id,kind:'run',role:r.role,subject:r.id})),{id:'audit',kind:'audit',role:'shared',subject:'finite-fixture'},{id:'coordinator',kind:'coordinator',role:'shared',subject:'finite-fixture'}].map(s=>({...s,request:{version:'process-tree-request.v1',executable:process.execPath,args:['fixture-only',s.id],cwd:process.cwd(),budget:{cpuMs:30000,wallMs:300000},pollMs:10}}));
 const plan={version:'file-finite-goal-suite.v1',id:'finite-fixture',phase:'admission',registeredAt:now,validUntil:800000,classification:'synthetic host-clock and OS-cost fault fixture; no native performance claim',programs:roles,runs,costStages:stages,
  sharedCostAllocation:'equal-split',minimumNetGain:0,budgetPerRole:{cpuMs:30000,wallMs:300000,credits:200,queries:20,actions:30,modelTokens:0}};
 const provider=new api.FileFiniteGoalEvidenceProvider({admission:root,promotion:root+'-promotion'},{now:()=>now});provider.registerPlan(plan);
 const release=path.join(root,'release');fs.mkdirSync(release);const c=new api.FileFiniteReleaseController({root:release,programs,initialPolicyId:'baseline',limits:{runs:8,queries:16,tariff:52.8,forecastAlpha:.04},now:()=>now,actionDraw:()=>2**47});
 for(const run of runs){now=run.pairs[0].query.windowStart;c.reserveRun({id:run.id,pairs:run.pairs,initial:run.initial,trial:{policyId:roles[run.role].policy.id,suiteId:plan.id}});
  await c.withRun(run.id,async d=>{const before=[],actions=[];for(let i=0;i<run.pairs.length;i++){const {query:q,goal:g}=run.pairs[i];
   for(const [stage,t]of [q,g].entries()){now=t.windowStart;const pre=await d.plan(t);before.push(structuredClone(pre));now=t.windowEnd;for(const [s,v]of Object.entries(run.expected[i][stage?'goal':'query']))fs.writeFileSync(path.join(d.root,'input',s+'.txt'),Buffer.from(v,'base64'));
    if(!stage){await d.acquireInformation(t.id);d.closeUnexecuted(t.id,'observation only');}else{actions.push(structuredClone(await d.prepareAction(t.id)));await d.execute(t.id,i%2?'ordinary':'prospective');d.settle(t.id);}
   }
  }fs.writeFileSync(path.join(d.root,'before.json'),JSON.stringify(before));fs.writeFileSync(path.join(d.root,'actions.json'),JSON.stringify(actions));});
 }
 const source=JSON.parse(fs.readFileSync(path.join(programs[0].source.root,'state.json')));
 const filesFor=s=>s.kind==='source'?{state:hash(fs.readFileSync(path.join(programs[0].source.root,'state.json')))}:s.kind==='fit'?{program:roles[s.role].digest}:s.kind==='run'?Object.fromEntries(['state.json','before.json','actions.json'].map(f=>[f,hash(fs.readFileSync(path.join(release,'run-'+digest(s.subject),f)))])):{runs:Object.fromEntries(runs.map(r=>[r.id,hash(fs.readFileSync(path.join(release,'run-'+digest(r.id),'state.json')))]))};
 fs.mkdirSync(path.join(root,'costs'));
 stages.forEach((s,i)=>{const at=s.kind==='coordinator'?0:s.kind==='source'?0:s.kind==='fit'?160000+10000*i:s.kind==='run'?runs.find(r=>r.id===s.subject).pairs[0].query.windowStart-100:250000;
  const end=s.kind==='coordinator'?252000:s.kind==='source'?117000:s.kind==='fit'?at+10000:s.kind==='run'?at+11000:251000;
  const request=JSON.stringify(s.request),m={clock:'QueryPerformanceCounter',scope:'windows-job-tree-through-zero-active',suspendedBeforeAssignment:true,breakawayAllowed:false,user100ns:1000000,kernel100ns:0,frequency:1000,rootExitCode:0,totalProcesses:1,activeProcesses:0,rootPid:100+i,peakActiveProcesses:1,startTicks:String(at),endTicks:String(end),cpuMs:100,wallMs:end-at,termination:'none'};
  if(s.kind==='coordinator'){m.user100ns=7000000;m.cpuMs=700;m.totalProcesses=13;}
  const dir=path.join(root,'costs',s.id);fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'request.json'),request);
  fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify({version:'process-tree-report.v1',runId:'fixture-'+s.id,requestSha256:hash(request),request:s.request,status:'observed',hostStartedAt:at,hostFinishedAt:end,rootPid:m.rootPid,measurement:m}));
  const outputs=s.kind==='coordinator'?{stages:Object.fromEntries(stages.filter(x=>x.kind!=='coordinator').map(x=>[x.id,hash(fs.readFileSync(path.join(root,'costs',x.id,'report.json')))]))}:filesFor(s);
  fs.writeFileSync(path.join(dir,'completion.json'),JSON.stringify({version:'file-finite-cost-completion.v1',stageId:s.id,pid:m.rootPid,at:end-1,subject:s.subject,outputs}));
 });now=260000;
 return {provider,plan,c,programs:roles,root,source,setNow:v=>now=v,runRoot:id=>path.join(release,'run-'+digest(id))};
}
