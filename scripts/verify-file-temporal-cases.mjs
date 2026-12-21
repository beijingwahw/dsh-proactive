import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
const [location,scorePath,destination]=process.argv.slice(2),root=path.resolve(location);
const p=JSON.parse(fs.readFileSync(path.join(root,'protocol.json'))),score=JSON.parse(fs.readFileSync(scorePath));
assert.equal(score.protocol,createHash('sha256').update(fs.readFileSync(path.join(root,'protocol.json'))).digest('hex'));
assert.equal(p.cases.length,64);assert.equal(score.runs.length,64);
const streams=new Map(),publicConfigs=new Map(),recovery=[],statuses={},contrasts={},observedTransitions={};
function same(map,key,value){if(map.has(key))assert.deepEqual(value,map.get(key));else map.set(key,value);}
const schedule=p.config.finiteEvidence.pairs;
for(const [i,{query,goal}] of schedule.entries()){
 const phase=i<8?'train':'eval',start=10000+i*6000,target={id:goal.id,windowStart:start+3000,windowEnd:start+4000,deadlineAt:start+5000};
 for(const t of [query,goal])assert.match(t.id,/^[a-f0-9]{24}$/);
 assert.match(query.evidencePlan.context,/^[a-f0-9]{24}$/);
 assert.deepEqual(query,{id:query.id,phase,purpose:'observation-only',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000,
  evidencePlan:{context:schedule[0].query.evidencePlan.context,target}});
 assert.deepEqual(goal,{...target,phase,informationAccess:'unavailable',evidenceFrom:{context:query.evidencePlan.context,taskId:query.id}});
}
for(const r of score.runs){
 const cfg=JSON.parse(fs.readFileSync(path.join(root,r.id,'state.json'))),label=[r.estimator,r.mode,r.queryControl].join('/');
 same(publicConfigs,label,cfg.config);
 same(streams,r.history+'/'+r.future,cfg.records.map(x=>[x.baseline,x.observation.files]));
 assert.deepEqual(cfg.config.finiteEvidence.pairs,schedule);
 assert.equal(cfg.config.finiteEvidence.world.temporal.redrawProbability,.25);
 const s=JSON.stringify(cfg.config);
 for(const hidden of ['stimuli','isolated-noise','alternating','reversal','"history"','"future"'])assert.ok(!s.includes(hidden));
 statuses[label]??={};for(const row of r.evaluation)statuses[label][row.forecastStatus]=(statuses[label][row.forecastStatus]??0)+1;
 if(r.mode==='full'&&r.queryControl==='none'){
  const baseline=score.runs.find(x=>x.history===r.history&&x.future===r.future&&x.mode==='static');
  const choices=run=>run.evaluation.map(x=>[x.query,x.chosen,x.prediction,x.probability,x.goal]);
  assert.deepEqual(choices(r),choices(baseline));
 }
 if(r.estimator==='last-pair')for(const [i,row] of r.evaluation.entries()){
  const events=cfg.finiteEvidence.model.events.slice(0,i+8).filter(e=>e.query.label!==null&&e.goal.outcome!==null);
  assert.equal(row.retrievedEventId,events.at(-1)?.id??null);
 }
 if(r.mode==='full'&&r.queryControl==='value'){
  const labels=cfg.finiteEvidence.model.events.slice(8).map(e=>{
   if(e.query.label===null||e.goal.outcome===null)return null;
   const queryScopeZeroValid=(e.query.scope==='s0')===e.query.label;
   const goalScopeZeroValid=(e.goal.scope==='s0')===e.goal.outcome;
   return Number(queryScopeZeroValid!==goalScopeZeroValid);
  });
  const counters=(observedTransitions[label]??={})[r.future]??={same:0,different:0,unobserved:0};
  for(let i=1;i<labels.length;i++){
   if(labels[i-1]===null||labels[i]===null)counters.unobserved++;
   else if(labels[i-1]===labels[i])counters.same++;else counters.different++;
  }
  const boundaries=r.future==='reversal'?[[0,8]]:r.future==='return'?[[2,5],[5,8]]:[];
  for(const [start,end]of boundaries){
   const segment=r.evaluation.slice(start,end),first=segment.findIndex(x=>x.goal);
   recovery.push({history:r.history,future:r.future,estimator:r.estimator,startTask:start+1,endTask:end,
    firstVerifiedOffset:first<0?null:first+1,goals:segment.map(x=>Number(x.goal)),queries:segment.filter(x=>x.query).length});
  }
 }
}
assert.equal(streams.size,8);assert.equal(publicConfigs.size,8);
const active=score.summary['filtered/full/value'];
for(const [control,groups]of Object.entries(score.summary)){
 if(control==='filtered/full/value')continue;
 contrasts[control]=Object.fromEntries(Object.entries(groups).map(([pattern,x])=>[pattern,{
  goals:active[pattern].goals-x.goals,evalNet:active[pattern].evalNet-x.evalNet,lifetimeNet:active[pattern].lifetimeNet-x.lifetimeNet,
  brier:active[pattern].brier-x.brier
 }]));
}
const report={protocol:score.protocol,worlds:streams.size,arms:publicConfigs.size,evaluationTasks:512,
 perCell:'two fixed opposite initial directions, 8 tasks each',sameObservableSchedule:true,rawTrajectoriesMatched:true,
 noQueryMatchesStaticTasks:64,filteredMinusOther:contrasts,recovery,forecastStatuses:statuses,observedTransitions,
 transitionStatistic:'consecutive observed pair relations; no imputation across a missing inspection',populationAdvantageIdentified:false};
fs.writeFileSync(destination,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({streams:streams.size,policies:publicConfigs.size,recoverySegments:recovery.length}));
