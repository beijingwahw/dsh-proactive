// Verify the archived groups and recompute paired contrasts. To verify
// original event receipts, re-run study-file-evidence-stream.mjs.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {streamPanel} from './file-evidence-stream-panel.mjs';
const directory=new URL('../benchmarks/proactive/evidence-upgrade/evidence-stream-v1/',import.meta.url);
const study=JSON.parse(readFileSync(new URL('summary.json',directory)));
const panel=readFileSync(new URL('panel.json',directory));
const {design,contrasts,totals,runs}=study;
const rows=streamPanel();
assert.deepEqual(rows,JSON.parse(panel).rows);
assert.equal(createHash('sha256').update(panel).digest('hex'),design.panelSha256);
assert.equal(design.panelSha256,'277e5a00128598f47c9751573ead54afc6425fbb0bf63eb43a6e4989db2fda25');
assert.equal(design.identifiableCausalEffect,false);
assert.equal(design.independentRows,false);
assert.deepEqual(runs.map(r=>r.id),rows.map(r=>r.id));
const policies=['stream','passive','fixed','fixedPassive','myopic','blind','full','successor','frozen','reset','shuffled','static'];
const active=['stream','fixed','myopic','successor'];
const round=x=>Number(x.toFixed(6));
const sum=xs=>round(xs.reduce((a,b)=>a+b,0));
const fee=(g,n,q=0)=>round(10*g-1.7*n-.5*(n-g)-.4*q);
const add=(entries,key)=>sum(entries.map(x=>x[key]));
function account(groups){
  for(const {goals,reads} of groups){
    assert.ok(Number.isInteger(goals)&&goals>=0&&goals<=3);
    assert.ok(reads===0||reads===1);
  }
  const goals=add(groups,'goals'),reads=add(groups,'reads');
  return {goals,reads,net:fee(goals,groups.length*3,reads)};
}
assert.deepEqual(Object.keys(totals),policies);
for(const {scores} of runs){
  assert.deepEqual(Object.keys(scores),policies);
  for(const [k,v] of Object.entries(scores)){
    assert.equal(v.groups.length,12);
    assert.equal(v.trainGoals,scores.full.trainGoals);
    assert.ok(Number.isInteger(v.trainGoals)&&v.trainGoals>=0&&v.trainGoals<=32);
    assert.equal(v.trainNet,fee(v.trainGoals,32));
    assert.equal(v.total,round(v.trainNet+v.net));
    assert.ok(Number.isFinite(v.brier)&&v.brier>=0&&v.brier<=1);
    if(!active.includes(k))assert.equal(v.reads,0);
    assert.deepEqual(account(v.groups),{goals:v.goals,reads:v.reads,net:v.net});
  }
  for(const [a,b] of [['stream','fixed'],['passive','fixedPassive']]){
    assert.deepEqual(scores[a].groups[0],scores[b].groups[0]);
  }
}
for(const policy of policies){
  const results=runs.map(r=>r.scores[policy]);
  const check=Object.fromEntries(['trainGoals','trainNet','goals','reads','net','total'].map(k=>[k,add(results,k)]));
  const periods=[0,4,8].map(t=>account(results.flatMap(s=>s.groups.slice(t,t+4))));
  assert.deepEqual({...check,periods},totals[policy]);
}
const differences=(a,b)=>runs.map(({scores})=>round(scores[a].net-scores[b].net));
const deltas={primary:differences('stream','full'),acquisition:differences('stream','passive'),
  continuedLearning:differences('stream','fixed'),passiveLearning:differences('passive','fixedPassive'),
  activeControl:differences('stream','successor')};
assert.deepEqual(Object.fromEntries(Object.entries(deltas).map(([k,x])=>[k,sum(x)])),contrasts);
const audit=JSON.parse(readFileSync(new URL('read-diagnostic.json',directory)));
assert.equal(audit.design,'post-hoc-omit-single-read-and-resume-next-group');
assert.equal(audit.independentEffects,false);
assert.equal(audit.additive,false);
const slots=new Set();
for(const run of runs)for(const [g,summary] of run.scores.stream.groups.entries()){
  if(summary.reads)slots.add(run.id+'/'+g);
}
assert.equal(audit.reads,slots.size);
assert.equal(audit.entries.length,totals.stream.reads);
for(const entry of audit.entries){
  const {id,task,query,action,duplicate,group,throughEnd,quote}=entry;
  const offset=(task-1)%3;
  assert.ok(Number.isInteger(task)&&task>=1&&task<=36&&offset<2);
  assert.ok(slots.delete(id+'/'+Math.floor((task-1)/3)));
  assert.ok(['a','b'].includes(action)&&['inspect:a','inspect:b'].includes(query));
  assert.equal(duplicate,query==='inspect:'+action);
  assert.ok(Number.isFinite(quote)&&quote>=0);
  assert.equal(group.reads,1);
  assert.ok(group.changes<=2-offset&&throughEnd.changes>=group.changes&&throughEnd.changes<=36-task);
  for(const x of [group,throughEnd]){
    assert.ok([x.goals,x.changes,x.reads].every(Number.isInteger));
    assert.ok(Math.abs(x.goals)<=x.changes);
    assert.equal(x.net,round(10.5*x.goals-.4*x.reads));
    if(duplicate)assert.deepEqual(x,{changes:0,goals:0,reads:1,net:-.4});
  }
}
assert.equal(slots.size,0);
assert.equal(audit.duplicates,audit.entries.filter(x=>x.duplicate).length);
for(const key of ['group','throughEnd']){
  const x=audit.entries.map(r=>r[key]);
  assert.deepEqual(audit[key],{changed:x.filter(r=>r.changes).length,improved:x.filter(r=>r.net>0).length,
    lost:x.filter(r=>r.net<0).length,unchanged:x.filter(r=>!r.net).length});
}
console.log(JSON.stringify({status:'PASS',contrasts,deltas,readEffects:audit.throughEnd,automaticPromotion:false},null,2));
