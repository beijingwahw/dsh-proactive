// Standalone numerical/result scorer. Imports no runtime provider or cost journal.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';import {pathToFileURL} from 'node:url';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
import {scoreProcessTree} from './lib/process-tree-cost.mjs';
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v;
const hash=x=>crypto.createHash('sha256').update(x).digest('hex'),digest=x=>hash(JSON.stringify(canonical(x)));
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7,`${a} != ${b}`);
export function scoreFiniteSeries(root,{bytes=file=>fs.readFileSync(file),allowReconciledCollectors=false}={}){
 const read=file=>JSON.parse(bytes(file).toString()),first=read(path.join(root,'plan.json'));
 assert.ok(['file-finite-goal-suite.v2','file-finite-goal-suite.v3'].includes(first.version));const ledger=read(path.join(first.series.root,'costs.json'));
 assert.equal(ledger.version,'file-finite-cost-series.v1');assert.equal(ledger.releaseRoot,first.series.releaseRoot);
 assert.deepEqual(ledger.limits,first.series.limits);const rows=[],allClaims=new Set(),decisions=new Set();
 const cumulative={cpuMs:0,wallMs:0,credits:0,queries:0,actions:0,modelTokens:0};
 for(const [i,entry]of ledger.entries.entries()){
  assert.equal(entry.sequence,i);assert.equal(entry.predecessorId,i?ledger.entries[i-1].id:null);
  const p=read(path.join(entry.root,'plan.json'));assert.equal(digest(p),entry.planDigest);assert.equal(p.id,entry.id);assert.equal(p.series.releaseRoot,first.series.releaseRoot);assert.deepEqual(p.programs,first.programs);
  assert.deepEqual(read(path.join(entry.root,'registration.json')).plan,p);
  if(entry.status!=='settled'){assert.equal(entry.status,'reserved');assert.equal(i,ledger.entries.length-1);rows.push({id:entry.id,status:'unidentifiable',reserved:entry.reserved});break;}
  const totals={baseline:{benefit:0,tariff:0,cpuMs:0,wallMs:0,queries:0,actions:0},candidate:{benefit:0,tariff:0,cpuMs:0,wallMs:0,queries:0,actions:0}},runs=[],claims=[];
  for(const r of p.runs){const dir=path.join(p.series.releaseRoot,'run-'+digest(r.id)),state=read(path.join(dir,'state.json')),a=auditFileFiniteControlState(state);
   assert.equal(state.config.finiteBinding.suiteId,p.id);assert.equal(state.config.finiteBinding.policyId,p.programs[r.role].policy.id);
   for(const [k,record]of state.records.entries()){
    assert.deepEqual(record.observation.files,r.expected[Math.floor(k/2)][k%2?'goal':'query']);
    // The query/prior/action may intentionally share one receipt within a task.
    for(const id of new Set([record.priorDecision?.id??record.decision.id,record.decision.id,record.information.decision.id])){assert.ok(!decisions.has(id));decisions.add(id);}
   }
   const t=totals[r.role];t.benefit+=10*a.goals;t.tariff+=a.tariffCost-.6*a.pairs;t.queries+=a.queries;t.actions+=a.pairs;runs.push({role:r.role,goals:a.goals,pairs:a.pairs,queries:a.queries,brier:a.originalGoalBrier});
  }
  let cpu=0,wall=0,budget=true,collectorFailed=false;const reportHashes={};
  let reserveTariff=p.runs.reduce((n,r)=>n+p.programs[r.role].template.finiteEvidence.tariffBudget-.6*p.programs[r.role].pairsPerRun,0),reserveQueries=p.runs.reduce((n,r)=>n+p.programs[r.role].template.informationBudget,0),reserveActions=p.runs.reduce((n,r)=>n+p.programs[r.role].pairsPerRun,0);
  for(const s of p.costStages){const dir=path.join(entry.root,'costs',s.id),raw=bytes(path.join(dir,'request.json')).toString(),report=read(path.join(dir,'report.json')),done=read(path.join(dir,'completion.json')),cost=scoreProcessTree(report,raw);
   assert.deepEqual(JSON.parse(raw),s.request);assert.ok(cost.identifiable);if(!cost.success){assert.ok(allowReconciledCollectors&&p.version==='file-finite-goal-suite.v3'&&s.kind==='coordinator');collectorFailed=true;}budget&&=cost.withinBudget;
   const keys=['job:'+report.runId,'lifetime:'+JSON.stringify([report.rootPid,report.measurement.startTicks,report.measurement.endTicks])];
   for(const k of keys){assert.ok(!allClaims.has(k));allClaims.add(k);}claims.push(keys[0]);
   let cm=cost.cpuMs,wm=cost.wallMs,tariff=0,queries=0,actions=0;
   if(s.kind==='coordinator'){assert.deepEqual(done.outputs,{stages:reportHashes});assert.ok(cm>=cpu&&wm>=wall);cm-=cpu;wm-=wall;}else{cpu+=cm;wall+=wm;reportHashes[s.id]=hash(bytes(path.join(dir,'report.json')));}
   if(s.kind==='source'){assert.equal(i,0);const program=Object.values(p.programs).find(x=>x.source.sha256===s.subject);const state=read(path.join(program.source.root,'state.json'));assert.equal(hash(bytes(path.join(program.source.root,'state.json'))),s.subject);const a=auditFileFiniteControlState(state);tariff=a.tariffCost-.6*a.pairs;queries=a.queries;actions=a.pairs;reserveTariff+=tariff;reserveQueries+=queries;reserveActions+=actions;}
   if(s.kind==='fit')assert.equal(i,0);
   const roles=s.role==='shared'?['baseline','candidate']:[s.role];for(const role of roles){const t=totals[role];t.cpuMs+=cm/roles.length;t.wallMs+=wm/roles.length;t.tariff+=tariff/roles.length;t.queries+=queries/roles.length;t.actions+=actions/roles.length;}
  }
  claims.push(...p.costStages.map(s=>{const r=read(path.join(entry.root,'costs',s.id,'report.json'));return 'lifetime:'+JSON.stringify([r.rootPid,r.measurement.startTicks,r.measurement.endTicks]);}));
  for(const s of p.costStages)if(s.kind==='source'||s.kind==='fit'){const k=s.kind+':'+s.subject;assert.ok(!allClaims.has(k));allClaims.add(k);claims.push(k);}
  assert.deepEqual(entry.receipt.claims,claims);
  const cap=p.costStages.find(s=>s.kind==='coordinator').request.budget,reserved={cpuMs:cap.cpuMs,wallMs:cap.wallMs,credits:reserveTariff+.001*cap.cpuMs+.0001*cap.wallMs,queries:reserveQueries,actions:reserveActions,modelTokens:0};
  for(const k of Object.keys(reserved)){near(entry.reserved[k],reserved[k]);assert.ok(cumulative[k]+reserved[k]<=ledger.limits[k]+1e-9,'original reservation exceeded global budget');}
  const actual={cpuMs:0,wallMs:0,credits:0,queries:0,actions:0,modelTokens:0},net={};
  for(const role of ['baseline','candidate']){const t=totals[role],cost=t.tariff+.001*t.cpuMs+.0001*t.wallMs;net[role]=t.benefit-cost;actual.cpuMs+=t.cpuMs;actual.wallMs+=t.wallMs;actual.credits+=cost;actual.queries+=t.queries;actual.actions+=t.actions;const b=p.budgetPerRole;budget&&=t.cpuMs<=b.cpuMs&&t.wallMs<=b.wallMs&&cost<=b.credits&&t.queries<=b.queries&&t.actions<=b.actions;}
  for(const k of Object.keys(actual)){near(entry.actual[k],actual[k]);cumulative[k]+=actual[k];budget&&=cumulative[k]<=ledger.limits[k]+1e-9&&actual[k]<=entry.reserved[k]+1e-9;}
  const v=entry.receipt.verdict;near(v.comparison.candidate,net.candidate);near(v.comparison.baseline,net.baseline);near(v.comparison.difference,net.candidate-net.baseline);assert.equal(v.budgetVerified,budget);assert.equal(v.status,!collectorFailed&&budget&&net.candidate-net.baseline>p.minimumNetGain?'accepted':'rejected');
  rows.push({id:p.id,status:v.status,runs,totals,net,difference:net.candidate-net.baseline,actual,...(collectorFailed?{collectorFailed:true}:{})});
 }
 return {version:'finite-series-independent-score.v1',classification:first.classification,rows,cumulative,unit:'work-credit',sourceCostsOwnedOnce:true,fullSystemCostsMeasured:false,continualLearningAdvantage:null,populationConfidenceInterval:null};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const [root,out]=process.argv.slice(2);assert.ok(root&&out&&!fs.existsSync(out));const result=scoreFiniteSeries(root);fs.writeFileSync(out,JSON.stringify(result,null,2),{flag:'wx'});console.log(JSON.stringify({suites:result.rows.length,cumulative:result.cumulative,differences:result.rows.map(x=>x.difference)}));}
