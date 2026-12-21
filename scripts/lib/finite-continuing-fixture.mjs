// Synthetic clocks/OS reports; actual file tools and production release/evolver.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {finiteGoalFixture} from './finite-goal-fixture.mjs';
export const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v;
export const digest=x=>hash(JSON.stringify(canonical(x)));
export async function continuingFixture(api,root,options={}){
 const Adapter=class extends api.FileFiniteGoalEvidenceProvider{
  registerPlan(p){p.version='file-finite-goal-suite.v2';p.series={root:path.join(root,'series'),releaseRoot:path.join(root,'release'),limits:{cpuMs:100000,wallMs:1000000,credits:500,queries:100,actions:100,modelTokens:0,...options.limits}};super.registerPlan(p);}
 };
 const f=await finiteGoalFixture({...api,FileFiniteGoalEvidenceProvider:Adapter},root);
 f.ledger=()=>JSON.parse(fs.readFileSync(path.join(root,'series','costs.json')));
 f.next=async (id='promotion-one',opts={})=>{
  let now=opts.at??280000;f.setNow(now);
  const dir=path.join(root,id),plan=structuredClone(f.plan);plan.id=id;plan.phase='promotion';plan.registeredAt=now;plan.series.predecessorId=opts.predecessorId??f.plan.id;
  const first=now+10000;
  for(const [i,r]of plan.runs.entries()){
   const old=r.pairs[0].query.windowStart,shift=first+30000*i-old;r.id=id+'-'+r.role;
   for(const [j,pair]of r.pairs.entries()){
    pair.query.id=r.id+'-q'+j;pair.goal.id=r.id+'-g'+j;
    for(const t of [pair.query,pair.goal])for(const k of ['windowStart','windowEnd','deadlineAt'])t[k]+=shift;
    pair.query.evidencePlan.target={id:pair.goal.id,windowStart:pair.goal.windowStart,windowEnd:pair.goal.windowEnd,deadlineAt:pair.goal.deadlineAt};pair.goal.evidenceFrom.taskId=pair.query.id;
   }
  }
  plan.costStages=[...plan.runs.map(r=>({id:r.id,kind:'run',role:r.role,subject:r.id})),{id:id+'-audit',kind:'audit',role:'shared',subject:id},{id:id+'-coordinator',kind:'coordinator',role:'shared',subject:id}].map(s=>({...s,request:{version:'process-tree-request.v1',executable:process.execPath,args:['fixture-only',s.id],cwd:process.cwd(),budget:{cpuMs:30000,wallMs:300000},pollMs:10}}));
  if(opts.editPlan)opts.editPlan(plan);
  const provider=new api.FileFiniteGoalEvidenceProvider({admission:root,promotion:dir},{now:()=>now});provider.registerPlan(plan);
  const c=new api.FileFiniteReleaseController({root:plan.series.releaseRoot,programs:Object.values(f.programs),initialPolicyId:'baseline',limits:f.c.snapshot().limits,now:()=>now,actionDraw:()=>2**47});
  if(opts.collect!==false){for(const run of plan.runs){now=run.pairs[0].query.windowStart;c.reserveRun({id:run.id,pairs:run.pairs,initial:run.initial,trial:{policyId:f.programs[run.role].policy.id,suiteId:id}});
   await c.withRun(run.id,async d=>{const before=[],actions=[];for(let i=0;i<run.pairs.length;i++)for(const [stage,t]of [run.pairs[i].query,run.pairs[i].goal].entries()){
    now=t.windowStart;before.push(structuredClone(await d.plan(t)));now=t.windowEnd;
    for(const [s,v]of Object.entries(run.expected[i][stage?'goal':'query']))fs.writeFileSync(path.join(d.root,'input',s+'.txt'),Buffer.from(v,'base64'));
    if(!stage){await d.acquireInformation(t.id);d.closeUnexecuted(t.id,'observation only');}else{actions.push(structuredClone(await d.prepareAction(t.id)));await d.execute(t.id,i%2?'ordinary':'prospective');d.settle(t.id);}
   }fs.writeFileSync(path.join(d.root,'before.json'),JSON.stringify(before));fs.writeFileSync(path.join(d.root,'actions.json'),JSON.stringify(actions));});
  }
  const runRoot=id=>path.join(plan.series.releaseRoot,'run-'+digest(id));
  for(const [i,s]of plan.costStages.entries()){
   const at=s.kind==='coordinator'?plan.registeredAt+1:s.kind==='run'?plan.runs.find(r=>r.id===s.subject).pairs[0].query.windowStart-100:first+42000;
   const end=s.kind==='coordinator'?first+44000:s.kind==='run'?at+11000:at+1000,outer=s.kind==='coordinator';
   const request=JSON.stringify(s.request),m={clock:'QueryPerformanceCounter',scope:'windows-job-tree-through-zero-active',suspendedBeforeAssignment:true,breakawayAllowed:false,user100ns:outer?4000000:1000000,kernel100ns:0,frequency:1000,rootExitCode:0,totalProcesses:outer?7:1,activeProcesses:0,rootPid:200+i,peakActiveProcesses:1,startTicks:String(at),endTicks:String(end),cpuMs:outer?400:100,wallMs:end-at,termination:'none'};
   const stageDir=path.join(dir,'costs',s.id);fs.mkdirSync(stageDir,{recursive:true});fs.writeFileSync(path.join(stageDir,'request.json'),request);
   fs.writeFileSync(path.join(stageDir,'report.json'),JSON.stringify({version:'process-tree-report.v1',runId:id+'-'+s.id,requestSha256:hash(request),request:s.request,status:'observed',hostStartedAt:at,hostFinishedAt:end,rootPid:m.rootPid,measurement:m}));
   const outputs=s.kind==='coordinator'?{stages:Object.fromEntries(plan.costStages.filter(x=>x.kind!=='coordinator').map(x=>[x.id,hash(fs.readFileSync(path.join(dir,'costs',x.id,'report.json')))]))}:s.kind==='run'?Object.fromEntries(['state.json','before.json','actions.json'].map(file=>[file,hash(fs.readFileSync(path.join(runRoot(s.subject),file)))])):{runs:Object.fromEntries(plan.runs.map(r=>[r.id,hash(fs.readFileSync(path.join(runRoot(r.id),'state.json')))]))};
   fs.writeFileSync(path.join(stageDir,'completion.json'),JSON.stringify({version:'file-finite-cost-completion.v1',stageId:s.id,pid:m.rootPid,at:end-1,subject:s.subject,outputs}));
  }now=first+45000;
  }
  return {provider,plan,c,root:dir,now:()=>now,setNow:v=>now=v,verdict:()=>provider.evaluate(f.programs.candidate.policy,f.programs.baseline.policy,'promotion')};
 };
 return f;
}
