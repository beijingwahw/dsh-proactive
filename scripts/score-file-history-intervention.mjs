// Fixed byte trajectories and Windows job clocks are the ground truth.
// This scorer neither imports the worker/design nor reads an agent-reported reward.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { auditFileFiniteControlState } from '../src/runtime/finite-evidence-audit/file-finite-control-audit.mjs';
import { scoreProcessTree } from '../src/runtime/finite-evidence-audit/process-tree-cost.mjs';

const root = path.resolve(process.argv[2]), at = (...parts) => path.join(root, ...parts);
const read = f => JSON.parse(fs.readFileSync(f)), hash = f => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const p = read(at('protocol.json')), repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temporal = p.version === 'file-temporal-comparison.v1';
const regime = p.version === 'file-regime-switch-comparison.v1';
const transition = regime || p.version === 'file-transition-family-comparison.v1';
const modes = ['full/value', 'full/none', 'frozen/value', 'reset/value', 'static/value', 'shuffled/value'];
const controls = transition?[...modes.map(m=>'joint/'+m),'reference/full/value','last-pair/full/value']:
  temporal ? [...modes.map(m => 'filtered/' + m), 'stationary/full/value','last-pair/full/value'] : modes;
const histories = regime?['persistent','alternating']:transition?['blocks','interleaved']:temporal ? ['direct','inverse'] : ['direct', 'uncorrelated', 'inverse'];
const futures = regime?['steady','changed']:transition?['hold','flip','doublets']:temporal ? ['isolated-noise','reversal','return','alternating'] : ['direct','inverse'];
assert.ok(transition || temporal || p.version === 'file-history-intervention.v1');
if(transition){
  const world=p.config.finiteEvidence.world,t=world.transition;
  assert.deepEqual(t.families,['f0','f0','f1','f1']);
  const fixed=[[.875,.125,0,0],[.125,.875,0,0],[0,0,.125,.875],[0,0,.875,.125]];
  if(regime){
    assert.equal(world.version,'file-finite-evidence-world.v5');
    assert.deepEqual(t.matrix,[[49,7,1,7],[7,49,7,1],[7,1,7,49],[1,7,49,7]].map(row=>row.map(x=>x/64)));
    assert.deepEqual(t.referenceMatrix,fixed);
    assert.ok([0,1].includes(p.regimeExperiment.lastTrainingRelation));
    assert.ok([2,3,4].includes(p.regimeExperiment.switchIndex));
    assert.equal(p.regimeExperiment.trackingThreshold,.6);
  }else{
    assert.deepEqual(t.matrix,fixed);
    assert.deepEqual(t.referenceMatrix,[[.875,.125,0,0],[.125,.875,0,0],[0,0,.875,.125],[0,0,.125,.875]]);
  }
  assert.deepEqual(world.models.map(m=>m.prior),[25/64,15/64,15/64,9/64]);
  assert.deepEqual(world.models[0].contexts,world.models[2].contexts);
  assert.deepEqual(world.models[1].contexts,world.models[3].contexts);
  assert.equal(p.stimuli.length,16);assert.ok(p.stimuli.every(n=>n===0||n===1));
  if(regime)assert.equal(p.stimuli.slice(0,8).filter(Boolean).length,4);
  else for(const i of [0,1,4,5])assert.equal(p.stimuli[i]+p.stimuli[i+2],1);
  assert.equal(p.stimuli.slice(8).filter(Boolean).length,4);
}
if (temporal) {
  assert.deepEqual(p.config.finiteEvidence.world.temporal, { redrawProbability: .25, estimator: 'filtered' });
  for (const h of histories) {
    const bits = p.stimuli[h]; assert.equal(bits.length,16); assert.ok(bits.every(x => x === 0 || x === 1));
    for (const half of [bits.slice(0,8),bits.slice(8)]) assert.equal(half.filter(Boolean).length,4);
  }
}
assert.deepEqual(p.budgetPerPhase, { cpuMs: 30000, wallMs: 60000 });
assert.equal(p.modelTokens, 0);
assert.equal(hash(at('engine.mjs')), p.engineHash);
assert.equal(hash(at('actor.mjs')), p.sources['scripts/lib/file-history-actor.mjs']);
for (const [f, h] of Object.entries(p.sources)) assert.equal(hash(path.join(repo, f)), h, f);
const arm = c => (temporal||transition ? c.estimator + '/' : '') + c.mode + '/' + c.queryControl;
const replicas=regime?[0,1]:[undefined];
const keys=p.cases.map(c=>JSON.stringify([c.history,c.future,arm(c),c.mirror]));
if(!p.pilot)assert.deepEqual(keys.sort(),histories.flatMap(h=>futures.flatMap(f=>controls.flatMap(c=>
  replicas.map(m=>JSON.stringify([h,f,c,m]))))).sort());
const bytes = (revision, scope) => Object.fromEntries(['s0', 's1'].map((s, i) => [s, Buffer.from(JSON.stringify({
  schema: 'config.v1', revision, value: scope === i ? 42 : -1, unit: 'ms'
})).toString('base64')]));
function expected(i, c) {
  if(regime){
    const old=Number(c.history==='alternating'),cut=p.regimeExperiment.switchIndex;
    const j=i-8, steps=j+1;
    const changedSteps=c.future==='changed'?Math.max(steps-cut,0):0;
    const flips=i<8?old*(7-i):old*(steps-changedSteps)+(1-old)*changedSteps;
    const relation=(flips%2)^p.regimeExperiment.lastTrainingRelation;
    const signal=p.stimuli[i]^(i<8?0:c.mirror);
    return [signal,signal^relation];
  }
  if(transition){
    const j=i-8,q=p.stimuli[i];
    const inverse=j<0?(c.history==='blocks'?i>=4:i%2===1):
      c.future==='hold'?true:c.future==='flip'?j%2===1:Math.floor(j/2)%2===1;
    return [q,inverse?1-q:q];
  }
  if (temporal) {
    const signal = p.stimuli[c.history][i], j = i-8;
    const changed = j < 0 ? i===3 : c.future==='isolated-noise' ? j===3 : c.future==='reversal' ? true :
      c.future==='return' ? j>=2 && j<=4 : j%2===0;
    const direct = (c.history==='direct') !== changed;
    return [signal,direct?signal:1-signal];
  }
  const trainQuery = '01010011', evalQuery = '10010110';
  const signal = Number(i < 8 ? trainQuery[i] : evalQuery[i - 8]);
  const target = i < 8 ? Number(({ direct: '01010101', inverse: '10100101', uncorrelated: '00110101' })[c.history][i])
    : c.future === 'direct' ? signal : 1 - signal;
  return [signal, target];
}
const sum = xs => xs.reduce((a, b) => a + b, 0);
const runs = [];
for (const c of p.cases) {
  const dir = at(c.id), state = read(path.join(dir, 'state.json')), conf = state.config;
  assert.equal(conf.mode, c.mode);
  const world = p.config.finiteEvidence.world;
  assert.deepEqual(conf.finiteEvidence, { ...p.config.finiteEvidence, queryControl: c.queryControl,
    world: transition?{...world,transition:{...world.transition,estimator:c.estimator}}:
      temporal ? {...world, temporal:{redrawProbability:.25,estimator:c.estimator}} : world });
  for (const [k, v] of Object.entries(p.config)) if (k !== 'finiteEvidence') assert.deepEqual(conf[k], v, k);
  const audit = auditFileFiniteControlState(state);
  assert.equal(audit.pairs, 16);
  const rows = [], phases = {};
  let priorBytes = bytes(0, 1);
  for (const phase of ['train', 'eval']) {
    const prefix = at(c.id + '.' + phase), reqFile = prefix + '.request.json', req = read(reqFile);
    assert.deepEqual(read(prefix + '.claim.json'), { protocol: hash(at('protocol.json')), request: hash(reqFile) });
    assert.deepEqual(req.budget, p.budgetPerPhase);
    assert.equal(req.cwd, p.registeredRepo);
    const hostRoot=p.executionSource==='registered-host.v1'?path.win32.join(p.registeredRoot,'registered'):p.registeredRepo;
    assert.deepEqual(req.args, [path.win32.join(hostRoot, 'scripts/run-file-history-intervention.mjs'), '--phase', p.registeredRoot, c.id, phase]);
    const report = read(prefix + '.report.json'), os = scoreProcessTree(report, fs.readFileSync(reqFile, 'utf8'));
    assert.ok(os.identifiable && os.withinBudget && os.success);
    assert.ok(report.measurement.totalProcesses >= 2);
    const journal = fs.readFileSync(prefix + '.jsonl', 'utf8').trimEnd().split('\n').map(l => JSON.parse(l));
    assert.equal(journal.length, 25); assert.equal(journal[24].kind, 'complete'); assert.equal(journal[24].node, p.node.version);
    const completion = read(prefix + '.done.json');
    assert.ok(Number.isSafeInteger(completion.pathReads) && completion.pathReads > 0);
    assert.deepEqual(completion, { environmentPid: report.rootPid, ...journal[24] });
    assert.notEqual(completion.pid, completion.environmentPid);
    const phaseRows = [];
    for (let j = 0; j < 8; j++) {
      const i = (phase === 'train' ? 0 : 8) + j;
      const q = state.records[2 * i], g = state.records[2 * i + 1], [signal, target] = expected(i, c);
      const observed = bytes(2 * i + 1, signal), final = bytes(2 * i + 2, target);
      assert.equal(g.task.phase, phase); assert.deepEqual(q.baseline, priorBytes); assert.deepEqual(q.observation.files, observed);
      assert.deepEqual(g.baseline, observed); assert.deepEqual(g.observation.files, final);
      assert.deepEqual(journal[j * 3], { kind: 'query-frozen', task: q.task.id, decision: q.information.decision });
      assert.deepEqual(journal[j * 3 + 1], { kind: 'action-frozen', task: g.task.id, prior: g.priorDecision, decision: g.decision });
      assert.deepEqual(journal[j * 3 + 2], { kind: 'settled', task: g.task.id, operation: g.operationId });
      assert.equal(g.priorDecision.context.actionRandomization.numerator, p.entropy[g.task.id].prior);
      assert.equal(g.decision.context.actionRandomization.numerator, p.entropy[g.task.id].action);
      if (phase === 'eval' && c.mode === 'shuffled') assert.equal(g.decision.context.finiteFeedback.numerator, p.entropy[g.task.id].feedback);
      const info = q.information.observation;
      if (info) assert.deepEqual(read(path.join(dir, 'artifacts', q.information.operationId + '.json')), info);
      assert.equal(fs.readFileSync(path.join(dir, 'artifacts', g.operationId + '.json'), 'utf8'), g.observation.artifact);
      const chosen = g.decision.chosenModel, goal = chosen === 's' + target;
      assert.equal(audit.details[i].goal, goal);
      const cost = 2.4 + .4 * Number(!!info) + .5 * Number(!goal);
      assert.ok(Math.abs(cost - audit.details[i].tariffCost) < 1e-10);
      const row = { task: g.task.id, query: info?.scope ?? null, chosen, goal, probability: g.decision.behaviorProbabilities[chosen],
        prediction: g.decision.predictions[chosen], weights: q.decision.context.finiteEvidence.plan.weights,
        ...(regime?{regimeBelief:q.decision.context.finiteEvidence.plan.regimeBelief}:
          transition?{familyBelief:q.decision.context.finiteEvidence.plan.familyBelief}:{}),
        ...(temporal||transition ? { retrievedEventId:q.decision.context.finiteEvidence.plan.retrievedEventId??null,
          forecastStatus:q.decision.context.finiteEvidence.status } : {}),
        brier: (g.decision.predictions[chosen] - Number(goal)) ** 2, tariffNet: 10 * Number(goal) - cost };
      phaseRows.push(row); rows.push(row); priorBytes = final;
    }
    const tariffNet = sum(phaseRows.map(x => x.tariffNet));
    phases[phase] = { goals: phaseRows.filter(r => r.goal).length, queries: phaseRows.filter(r => r.query).length,
      tariffNet, net: tariffNet - os.cost, brier: sum(phaseRows.map(r => r.brier)) / 8,
      process: { cpuMs: os.cpuMs, wallMs: os.wallMs, cost: os.cost } };
  }
  for (const s of ['s0', 's1']) assert.equal(fs.readFileSync(path.join(dir, 'input', s + '.txt')).toString('base64'), priorBytes[s]);
  const evaluation=rows.slice(8);
  let tracking;
  if(regime){
    const cut=p.regimeExperiment.switchIndex,threshold=p.regimeExperiment.trackingThreshold;
    const old=c.history==='alternating'?'f1':'f0',alternative=old==='f1'?'f0':'f1';
    const eligible=evaluation[cut-1].regimeBelief[old]>=threshold;
    const subsequent=evaluation.slice(cut);
    const first=subsequent.findIndex(r=>r.regimeBelief[alternative]>=threshold);
    tracking={cut,threshold,eligible,firstOppositeOffset:eligible&&first>=0?first:null,
      crossingsObserved:subsequent.filter(r=>r.regimeBelief[alternative]>=threshold).length,
      regimeBrier:sum(evaluation.map((r,j)=>(r.regimeBelief.f1-Number((old==='f1')!==(j>=cut&&c.future==='changed')))**2))/8};
  }
  runs.push({ ...c, ...phases, lifetimeNet: phases.train.net + phases.eval.net, evaluation,...(tracking?{tracking}:{}) });
}
const summary = {};
if (!p.pilot) for (const control of controls) {
  const filtered = runs.filter(r => arm(r) === control);
  const groups = temporal||transition ? Object.fromEntries(futures.map(f=>[f,r=>r.future===f])) : { aligned: r => r.history === r.future, unrelated: r => r.history === 'uncorrelated',
    reversed: r => r.history !== 'uncorrelated' && r.history !== r.future };
  summary[control] = {};
  for (const [key, select] of Object.entries(groups)) {
    const group = filtered.filter(select); assert.equal(group.length, regime?4:2);
    summary[control][key] = { tasks: 8*group.length, goals: sum(group.map(r => r.eval.goals)), firstGoals: sum(group.map(r => +r.evaluation[0].goal)),
      queries: sum(group.map(r => r.eval.queries)), brier: sum(group.map(r => r.eval.brier)) / group.length,
      evalNet: sum(group.map(r => r.eval.net)), lifetimeNet: sum(group.map(r => r.lifetimeNet)) };
  }
}
if(regime)for(const h of histories)for(const f of futures){
  const pair=runs.filter(r=>r.history===h&&r.future===f&&r.mode==='static');
  assert.deepEqual(pair[0].evaluation.map(r=>r.chosen),pair[1].evaluation.map(r=>r.chosen));
  for(let i=0;i<8;i++)assert.notEqual(pair[0].evaluation[i].goal,pair[1].evaluation[i].goal);
}
const score = { version: regime?'file-regime-switch-score.v1':transition?'file-transition-family-score.v1':temporal?'file-temporal-comparison-score.v1':'file-history-intervention-score.v1', protocol: hash(at('protocol.json')), pilot: p.pilot,
  summary, runs, unit: 'work-credit', scope: 'synthetic mechanism, fixed tasks, shared random draws; measured train and eval jobs',
  excludedCosts: ['supervisor outside Windows job', 'independent evaluator'], populationConfidence: null, policyPromoted: false };
if (process.argv[3]) fs.writeFileSync(path.resolve(process.argv[3]), JSON.stringify(score, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ pilot: p.pilot, runs: runs.length, summary }));
