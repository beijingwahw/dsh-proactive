import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const [raw, scoreFile, output] = process.argv.slice(2);
const read = file => JSON.parse(fs.readFileSync(file));
const protocolFile = path.join(raw, 'protocol.json');
const protocol = read(protocolFile), score = read(scoreFile);
assert.equal(protocol.version,'file-transition-family-comparison.v1');
assert.equal(protocol.pilot,false);
assert.equal(score.protocol, createHash('sha256').update(fs.readFileSync(protocolFile)).digest('hex'));
assert.equal(score.runs.length, 48);
const condition = r => r.history + '/' + r.future;
const arm = r => [r.estimator, r.mode, r.queryControl].join('/');
const timelines = new Map(), details = [], staticSensitivity = [];
const sum = numbers => numbers.reduce((a,b) => a+b, 0);
const sorted = values => [...values].sort();
function active(files) {
  const positive = Object.entries(files).filter(([,s]) => JSON.parse(Buffer.from(s,'base64').toString()).value === 42);
  assert.equal(positive.length, 1); return positive[0][0];
}
for (const run of score.runs) {
  const state = read(path.join(raw,run.id,'state.json')), sequence = [];
  for (let i = 0; i < 16; i++) {
    const query = state.records[i*2], goal = state.records[i*2+1];
    sequence.push({query:query.observation.files,goal:goal.observation.files, publicTasks:[query.task,goal.task]});
    if (i >= 8) {
      const row = run.evaluation[i-8];
      assert.equal(row.goal, row.chosen === active(goal.observation.files));
      assert.deepEqual(row.familyBelief,query.decision.context.finiteEvidence.plan.familyBelief);
    }
  }
  if (timelines.has(condition(run))) assert.deepEqual(timelines.get(condition(run)),sequence);
  else timelines.set(condition(run),sequence);
}
assert.equal(timelines.size,6);
for (const future of ['hold','flip','doublets']) {
  const block = timelines.get('blocks/'+future), interleaved = timelines.get('interleaved/'+future);
  assert.deepEqual(block.map(p => p.query),interleaved.map(p => p.query));
  assert.deepEqual(block.map(p => p.publicTasks),interleaved.map(p => p.publicTasks));
  assert.deepEqual(block.slice(7),interleaved.slice(7));
  const labels = list => list.slice(0,8).map(p => active(p.goal));
  const relations = list => list.slice(0,8).map(p => Number(active(p.query)!==active(p.goal))).join('');
  assert.deepEqual(sorted(labels(block)),sorted(labels(interleaved)));
  assert.deepEqual([relations(block),relations(interleaved)],['00001111','01010101']);
  for (const history of ['blocks','interleaved']) {
    const runs = score.runs.filter(r => r.history===history && r.future===future);
    const full = runs.find(r => arm(r)==='joint/full/value');
    const deltas = runs.filter(r=>r.id!==full.id).map(base=>({baseline:arm(base),
      goals:full.eval.goals-base.eval.goals, net:full.eval.net-base.eval.net,
      lifetimeNet:full.lifetimeNet-base.lifetimeNet}));
    details.push({history,future,firstLawProbability:full.evaluation[0].familyBelief,
      lastDecisionLawProbability:full.evaluation.at(-1).familyBelief,goals:full.eval.goals,
      queries:full.eval.queries, net:full.eval.net, deltas});
    // The registered static policy never queries and its action tape is
    // independent of the files. Enumerate its complete stimulus design.
    const fixed = runs.find(r=>arm(r)==='joint/static/value');
    assert.ok(fixed.evaluation.every(row=>row.query===null));
    const evaluation = timelines.get(condition(full)).slice(8);
    assert.deepEqual(evaluation.map(p=>Number(active(p.query)==='s1')),protocol.stimuli.slice(8));
    const flip = evaluation.map(p=>Number(active(p.query)!==active(p.goal)));
    const targetZero = evaluation.filter(p=>active(p.goal)==='s0').length;
    const counts = [];
    for(let mask=0;mask<256;mask++){
      const bits=Array.from({length:8},(_,i)=>(mask>>i)&1);
      if(sum(bits)===4)counts.push(sum(bits.map((q,i)=>Number(fixed.evaluation[i].chosen==='s'+(q^flip[i])))));
    }
    assert.equal(counts.length,70);
    assert.equal(sum(counts)/counts.length,4);
    staticSensitivity.push({history,future,realizedGoals:fixed.eval.goals,targetZero,staticActions:fixed.evaluation.map(r=>r.chosen),
      designMeanGoals:4,designTapes:counts.length,range:[Math.min(...counts),Math.max(...counts)]});
  }
}
const totals = Object.fromEntries(Object.keys(score.summary).map(key=>{
  const runs = score.runs.filter(r=>arm(r)===key);
  return [key,{tasks:8*runs.length,goals:sum(runs.map(r=>r.eval.goals)),queries:sum(runs.map(r=>r.eval.queries)),
    brier:sum(runs.map(r=>r.eval.brier))/runs.length,evalNet:sum(runs.map(r=>r.eval.net)),lifetimeNet:sum(runs.map(r=>r.lifetimeNet))}];
}));
const report = {protocol:score.protocol,taskDomain:'synthetic file manifestations',unit:score.unit,
  design:'Paired schedules, training counts and final files; identical held-out files and original public tasks across histories.',
  totals,details,staticSensitivity,populationConfidence:null};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(totals));
