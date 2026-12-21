import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Run from the project checkout. This directory can be moved with the archive.
const projectModule = file => import(pathToFileURL(path.resolve('scripts',file)));
const {read,readArm,sha,round} = await projectModule('lib/fit-paired-read-schedule.mjs');
const {auditReleaseWeeks} = await projectModule('lib/audit-release-week-index.mjs');
const {scoreTrajectory,rowLabels} = await projectModule('score-optional-native-dispatch.mjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const file = name => path.join(here,name);
const protocol = read(file('protocol.json')), catalog = read(file('inputs/release-catalog.json.gz'));
assert.equal(sha(file('protocol.json')),'1e71548f1bd6553c0c7a83873547efe8fd962916c2532de62a7d38e5d1e5179b');
const random = 'paired-random.v1', first = 'paired-first.v1', second = 'paired-second.v1', age = 'paired-age-a1-first.v1';
const strict = delta => delta.net>0 && delta.actionIntegrated>0;
const results = {};
for (const panel of protocol.panels) {
  const data = read(file('inputs/'+panel.id+'.json.gz'));
  auditReleaseWeeks(panel,data,catalog);
  const labels = rowLabels(data), tape = read(file(panel.id+'-tape.json'));
  assert.equal(sha(file(panel.id+'-tape.json')),protocol.tapes[panel.id]);
  assert.deepEqual(tape,read(file('runs/'+panel.id+'-tape.json')));
  assert.deepEqual(Object.keys(tape).sort(),labels.map(x => x.id).sort());
  const scores = {}, arms = {}, runs = {};
  for (const arm of protocol.arms) {
    const [mode,kind,,rule] = arm, key = mode+'/'+(rule??kind);
    const run = readArm(here,panel,arm);
    const s = scoreTrajectory(protocol,panel,labels,tape,run,...arm);
    assert.equal(s.trainQueries,0);
    assert.equal(s.queries,kind==='none'?0:21);
    assert.equal(s.tasks,42);
    scores[key] = s; runs[key] = run;
    const attempted = s.rows.filter(w => w.actual!==null).length;
    const unsuccessful = attempted-s.goals, missed = s.rows.filter(w => w.labels.some(Boolean) && !w.success).length;
    assert.equal(s.net,round(10*s.goals-.7*s.tasks-.4*s.queries-attempted-.5*unsuccessful-2*missed));
    arms[key] = {net:s.net,actionIntegrated:s.integratedNet,goals:s.goals,reads:s.queries,
      attempted,unsuccessful,missed,priorBrier:s.priorBrier,atActionBrier:s.actionBrier,cpuMs:s.cpuMs,wallMs:s.wallMs};
  }
  function contrast(a,b) {
    const left = scores[a], right = scores[b];
    const agreement = {samePrior:0,sameJointCounts:0,changedQuery:0,changedDispatch:0,changedReward:0,gainedGoals:0,lostGoals:0};
    for (const [i,r] of left.rows.entries()) {
      const other = right.rows[i], start = panel.train+i;
      assert.equal(r.id,other.id);
      assert.deepEqual(r.labels,other.labels);
      const priorA = runs[a].records[start].prior, priorB = runs[b].records[start].prior;
      agreement.samePrior += Number(protocol.scopes.every(s => priorA.predictions[s]===priorB.predictions[s]));
      agreement.sameJointCounts += Number(priorA.context.windowForecast.joint.counts.every((n,k) => n===priorB.context.windowForecast.joint.counts[k]));
      agreement.changedQuery += Number(r.query!==other.query);
      agreement.changedDispatch += Number(r.actual!==other.actual);
      agreement.changedReward += Number(round(r.actualNet-other.actualNet)!==0);
      agreement.gainedGoals += Number(r.success>other.success);
      agreement.lostGoals += Number(r.success<other.success);
    }
    return {net:round(left.net-right.net),actionIntegrated:round(left.integratedNet-right.integratedNet),...agreement};
  }
  const evidence = contrast('static/'+random,'static/none');
  const fullPaid = contrast('full/'+random,'full/none');
  assert.equal(fullPaid.sameJointCounts,42);
  const learning = Object.fromEntries(['frozen/'+random,'reset/'+random,'shuffled/'+random,'static/'+random,
    'static/'+first,'static/'+second].map(k => [k,contrast('full/'+random,k)]));
  const timing = Object.fromEntries([first,second].map(k => [k,contrast('full/'+age,'full/'+k)]));
  const pairs = [];
  for (let i=0;i<42;i+=2) {
    const j = panel.train+i;
    const rows = scores['full/'+random].rows.slice(i,i+2);
    const receipt = runs['full/'+random].records[j].query;
    assert.ok(rows.filter(r=>r.query!==null).length===1);
    const chosen = rows[0].query===null?second:first;
    for (const k of [0,1]) {
      const direct = scores['full/'+chosen].rows[i+k];
      for (const field of ['query','actual','success','actualNet','expectedNet'])
        assert.deepEqual(rows[k][field],direct[field]);
    }
    pairs.push({tasks:rows.map(w=>w.id),firstDecision:receipt.id,contextId:receipt.context.parentDecisionId,
      firstRead:receipt.context.pairedRead.randomRead,probabilityOfWaiting:receipt.behaviorProbabilities.none,chosen,
      net:round(rows[0].actualNet+rows[1].actualNet)});
  }
  results[panel.id] = {arms,evidence,fullPaid,learning,timing,pairs,
    passed:{evidence:strict(evidence),learning:Object.values(learning).every(strict),timing:Object.values(timing).every(strict)}};
}
const allPanels = Object.values(results);
const result = {schema:'untouched-native-timing-score.v1',protocolSha256:sha(file('protocol.json')),inputs:Object.fromEntries(
  ['release-catalog',...protocol.panels.map(p=>p.id)].map(k=>[k,sha(file('inputs/'+k+'.json.gz'))])),
  results,passed:Object.fromEntries(['evidence','learning','timing'].map(k=>[k,allPanels.every(p=>p.passed[k])]))};
if (process.argv.includes('--record')) fs.writeFileSync(file('results.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
else assert.deepEqual(result,read(file('results.json')));
for (const [panel,r] of Object.entries(results)) console.log(JSON.stringify({panel,evidence:r.evidence,fullVsStatic:r.learning['static/'+random],passed:r.passed}));
