import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { read, readArm, round, sha, study as previous } from './lib/fit-paired-read-schedule.mjs';
import { auditReleaseWeeks } from './lib/audit-release-week-index.mjs';
import { rowLabels, scoreTrajectory } from './score-optional-native-dispatch.mjs';

const folder = path.join(previous, '../phase3-batch78');
const protocol = read(path.join(folder, 'protocol.json'));
const random = 'paired-random.v1', first = 'paired-first.v1', second = 'paired-second.v1';
const target = 'paired-age-a1-first.v1';
assert.equal(protocol.analysis.target, target);
assert.equal(protocol.analysis.comparator, first);
assert.equal(protocol.analysis.alphaPerPanel, 0.025);
assert.deepEqual(protocol.analysis.pairReward, [-8.8, 16.2]);
assert.equal(protocol.sourceProtocolSha256, sha(path.join(previous, 'protocol.json')));
const catalog = read(path.join(previous, 'inputs/release-catalog.json.gz'));

// The estimand is a total over these particular pairs, conditional on the fixed
// action tape and the action-independent, fully observed window history.
function estimate(pairs) {
  const [low, high] = protocol.analysis.pairReward;
  const midpoint = (low + high) / 2;
  const width = high - low;
  const unidentified = reason => ({ status: 'unidentified', reason, estimate: null, interval: null });
  if (!pairs.length) return unidentified('empty study');
  let sum = 0, different = 0;
  const weights = { target: [], comparator: [] };
  for (const p of pairs) {
    if (!Array.isArray(p.law) || p.law.length !== 2 || !p.law.every(Number.isFinite))
      return unidentified('missing original pair probabilities');
    if (!(p.law[p.targetSlot] > 0 && p.law[0] > 0)) return unidentified('target outside support');
    if (!p.law.every(x => x === 0.5)) return unidentified('assignment differs from registered fair design');
    if (![0, 1].includes(p.slot) || !Number.isFinite(p.net) || p.net < low || p.net > high)
      return unidentified('missing or out-of-bounds pair outcome');
    const weight = slot => Number(p.slot === slot) / p.law[slot];
    weights.target.push(weight(p.targetSlot));
    weights.comparator.push(weight(0));
    sum += (weight(p.targetSlot) - weight(0)) * (p.net - midpoint);
    different += Number(p.targetSlot !== 0);
  }
  if (different && Object.values(weights).some(w => w.every(x => x===0)))
    return unidentified('no observed assignment matching one of the policies');
  // Each discordant contribution lies in [-width, width]. Concordant ones
  // cancel exactly. Intersect Hoeffding's interval with the feasible total.
  const radius = width * Math.sqrt(2 * different * Math.log(2 / protocol.analysis.alphaPerPanel));
  const diagnostics = Object.fromEntries(Object.entries(weights).map(([k, w]) => {
    const total = w.reduce((a, x) => a + x, 0), squared = w.reduce((a, x) => a + x*x, 0);
    return [k, { effectiveSampleSize: squared ? total**2 / squared : 0, sum: total,
      maxObservedWeight: Math.max(...w), sameActionCount: w.filter(x => x > 0).length }];
  }));
  return { status: 'estimated', estimate: round(sum), discordant: different, weights: diagnostics,
    interval: [round(Math.max(-width*different, sum-radius)), round(Math.min(width*different, sum+radius))] };
}

// Calibration check using BOTH directly executed schedules, after computing
// the logged-data estimate. Enumerate the fair design in integer tenths.
function checkDesign(pairs, firstRows, secondRows, directContrast, observedEstimate) {
  let mass = new Map([[0, 1]]);
  const midpointTenths = 37;
  for (const [i, pair] of pairs.entries()) {
    if (pair.targetSlot === 0) continue;
    const netTenths = rows => Math.round(10*(rows[2*i].actualNet+rows[2*i+1].actualNet));
    const increments = [-2*(netTenths(firstRows)-midpointTenths), 2*(netTenths(secondRows)-midpointTenths)];
    const next = new Map();
    for (const [sum, n] of mass) for (const increment of increments)
      next.set(sum+increment, (next.get(sum+increment)??0)+n);
    mass = next;
  }
  const n = [...mass.values()].reduce((a,b) => a+b,0);
  assert.equal(n, 2**pairs.filter(p => p.targetSlot===1).length);
  assert.ok(Number.isSafeInteger(n));
  assert.ok(mass.has(Math.round(observedEstimate*10)));
  const entries = [...mass].sort((a,b) => a[0]-b[0]);
  const exactMean = entries.reduce((total,[sum,count]) => total+sum*count,0)/(10*n);
  assert.equal(exactMean, directContrast);
  function quantile(q) {
    let cumulative = 0;
    for (const [sum,count] of entries) {
      cumulative += count;
      if (cumulative >= q*n) return sum/10;
    }
  }
  return { assignmentsOnDiscordantPairs:n, mean:exactMean, percentile05:quantile(.05), percentile95:quantile(.95),
    probabilityEstimatePositive:entries.reduce((p,[sum,count]) => p+(sum>0?count/n:0),0) };
}

function evaluate(panel) {
  const input = path.join(previous, 'inputs', panel.id + '.json.gz');
  assert.equal(sha(input), protocol.sourceInputs[panel.id]);
  const data = read(input);
  auditReleaseWeeks(panel, data, catalog);
  const labels = rowLabels(data);
  const tape = read(path.join(folder, panel.id + '-tape.json'));
  const old = read(path.join(previous, panel.id + '-tape.json'));
  assert.deepEqual(tape, read(path.join(folder, 'runs', panel.id + '-tape.json')));
  assert.deepEqual(Object.keys(tape).sort(), labels.map(row => row.id).sort());
  for (const [i, row] of labels.entries()) {
    const {pair, ...action} = tape[row.id];
    assert.deepEqual(action, old[row.id]);
    if (i >= panel.train && (i-panel.train)%2 === 0) assert.ok(Number.isSafeInteger(pair) && pair >= 0 && pair < 2**48);
    else assert.equal(pair, undefined);
  }
  const scores = new Map(), trajectories = new Map(), arms = {};
  for (const arm of protocol.arms) {
    const run = readArm(folder, panel, arm);
    const s = scoreTrajectory(protocol, panel, labels, tape, run, ...arm);
    assert.equal(s.trainQueries, 0);
    assert.equal(s.queries, protocol.informationBudget);
    const key = arm[0] + '/' + arm[3];
    scores.set(key, s);
    trajectories.set(key, run);
    if (arm[0]==='full' && arm[3]===random) {
      const query = run.records[panel.train].query;
      const saved = query.behaviorProbabilities;
      query.behaviorProbabilities = null;
      try {
        assert.throws(() => scoreTrajectory(protocol,panel,labels,tape,run,...arm), {code:'ERR_ASSERTION'});
      } finally {
        query.behaviorProbabilities = saved;
      }
    }
    arms[key] = { goals: s.goals, reads: s.queries, net: s.net, actionIntegratedNet: s.integratedNet,
      priorBrier: s.priorBrier, atActionBrier: s.actionBrier, cpuMs: s.cpuMs, wallMs: s.wallMs };
  }
  const runs = rule => trajectories.get('full/' + rule).records;
  const scored = rule => scores.get('full/' + rule);
  const pairs = [];
  for (let j = 0; j < scored(random).rows.length; j += 2) {
    const k = panel.train+j, pair = scored(random).rows.slice(j, j+2);
    const start = runs(random)[k], end = runs(random)[k+1];
    const query = start.query, inspect = query.context.pairedRead.randomRead;
    assert.equal(pair.filter(row => row.query !== null).length, 1);
    const slot = Number(pair[0].query === null);
    const targetSlot = Number(labels[k-1].labels[0]); // quiet root buys now
    const direct = scored(slot === 0 ? first : second).rows;
    const age = scored(target).rows;
    assert.equal(Number(age[j].query === null), targetSlot);
    for (const rule of [first, second, target]) {
      for (const i of [k, k+1]) {
        assert.deepEqual(runs(random)[i].prior.predictions, runs(rule)[i].prior.predictions);
        assert.deepEqual(runs(random)[i].prior.context.windowForecast.joint.counts,
          runs(rule)[i].prior.context.windowForecast.joint.counts);
      }
    }
    for (const [i, r] of pair.entries()) {
      for (const field of ['id','query','actual','success','labels','actualNet'])
        assert.deepEqual(r[field], direct[j+i][field]);
    }
    assert.equal(end.query.behaviorProbabilities[end.query.chosenModel], 1);
    pairs.push({ tasks: pair.map(r => r.id), contextId: start.prior.id,
      decisionId: query.id, continuationDecisionId: end.query.id, priorLabelDecisionId: runs(random)[k-1].action.id,
      contextCounts: start.prior.context.windowForecast.joint.counts, priorRootChanged: labels[k-1].labels[0],
      slot, targetSlot, law: [query.behaviorProbabilities[inspect], query.behaviorProbabilities.none],
      net: round(pair[0].actualNet+pair[1].actualNet) });
  }
  const ope = estimate(pairs);
  assert.equal(ope.status, 'estimated');
  // Mutation and zero-effect controls exercise the actual estimator.
  assert.equal(estimate([{...pairs[0],law:null}]).estimate, null);
  assert.equal(estimate([{...pairs[0],law:[1,0],targetSlot:1}]).estimate, null);
  assert.equal(estimate([{...pairs[0],net:null}]).estimate, null);
  assert.equal(estimate([{...pairs[0],slot:0,targetSlot:1}]).estimate, null);
  assert.deepEqual(estimate(pairs.map(p => ({...p,targetSlot:0}))).interval, [0,0]);
  const directContrast = round(scored(target).net-scored(first).net);
  const full = runs(random).slice(panel.train);
  const learningContrasts = {};
  for (const mode of ['static','frozen','reset','shuffled']) {
    const other = trajectories.get(mode+'/'+random).records.slice(panel.train);
    const counts = { changedPrior:0, changedQuery:0, changedDispatch:0, changedNet:0, netDifference:0 };
    for (const [i, row] of full.entries()) {
      const comparison = other[i];
      counts.changedPrior += Number(protocol.scopes.some(s => row.prior.predictions[s] !== comparison.prior.predictions[s]));
      counts.changedQuery += Number(row.query.chosenModel !== comparison.query.chosenModel);
      counts.changedDispatch += Number(row.action.context.dispatch.selected !== comparison.action.context.dispatch.selected);
      const difference = round(scored(random).rows[i].actualNet-scores.get(mode+'/'+random).rows[i].actualNet);
      counts.changedNet += Number(difference!==0);
      counts.netDifference = round(counts.netDifference + difference);
    }
    learningContrasts[mode] = counts;
  }
  const designCheck = checkDesign(pairs, scored(first).rows, scored(second).rows, directContrast, ope.estimate);
  return { arms, pairs, ope, directContrast, designCheck, learningContrasts, neverReadValueFromTimingLaw: null,
    neverReadSupport: 'neither assignment can skip both reads', promotionEligible: false };
}
const result = { schema: 'native-randomized-timing-score.v1', protocolSha256: sha(path.join(folder,'protocol.json')),
  panels: Object.fromEntries(protocol.panels.map(panel => [panel.id, evaluate(panel)])) };
function noReadComparison() {
  const dir = path.join(folder,'no-read');
  const supplement = read(path.join(dir,'protocol.json'));
  assert.equal(supplement.primaryProtocolSha256, result.protocolSha256);
  for (const field of ['panels','scopes','metric','frozenBuildSha256','sourceInputs','informationBudget'])
    assert.deepEqual(supplement[field], protocol[field]);
  assert.deepEqual(supplement.arms, ['static','full'].map(mode => [mode,'none','observed-value']));
  const panels = {};
  for (const panel of protocol.panels) {
    const labels = rowLabels(read(path.join(previous,'inputs',panel.id+'.json.gz')));
    const tape = read(path.join(dir,panel.id+'-tape.json')), primaryTape = read(path.join(folder,panel.id+'-tape.json'));
    assert.deepEqual(tape, read(path.join(previous,panel.id+'-tape.json')));
    assert.deepEqual(tape, read(path.join(dir,'runs',panel.id+'-tape.json')));
    const modes = {};
    for (const arm of supplement.arms) {
      const run = readArm(dir,panel,arm);
      const baseline = scoreTrajectory(supplement,panel,labels,tape,run,...arm);
      const activeArm = [arm[0],'value','observed-value',random];
      const active = scoreTrajectory(protocol,panel,labels,primaryTape,readArm(folder,panel,activeArm),...activeArm);
      assert.equal(baseline.queries, 0);
      let changedDispatch = 0, gains = 0, losses = 0;
      for (const [i, observed] of active.rows.entries()) {
        const counter = baseline.rows[i];
        assert.equal(observed.id,counter.id);
        assert.deepEqual(observed.labels,counter.labels);
        assert.equal(observed.priorBrier,counter.priorBrier);
        if (observed.query===null) {
          assert.equal(observed.actual,counter.actual);
          assert.equal(observed.actualNet,counter.actualNet);
        }
        changedDispatch += Number(observed.actual!==counter.actual);
        gains += Number(observed.success>counter.success);
        losses += Number(observed.success<counter.success);
      }
      modes[arm[0]] = { noRead:{net:baseline.net,goals:baseline.goals,cpuMs:baseline.cpuMs,wallMs:baseline.wallMs},
        paid:{net:active.net,goals:active.goals,reads:active.queries,cost:round(.4*active.queries)},
        changedDispatch,gainedGoals:gains,lostGoals:losses,netDifference:round(active.net-baseline.net),
        actionIntegratedDifference:round(active.integratedNet-baseline.integratedNet) };
    }
    panels[panel.id] = modes;
  }
  return {schema:'direct-no-read-score.v1',protocolSha256:sha(path.join(dir,'protocol.json')),panels};
}
const file = path.join(folder, 'study-results.json');
if (process.argv.includes('--record')) fs.writeFileSync(file, JSON.stringify(result,null,2)+'\n', {flag:'wx'});
else {
  assert.deepEqual(result, read(file));
  const supplementFile = path.join(folder,'no-read','results.json'), supplemental = noReadComparison();
  if (process.argv.includes('--record-supplement')) fs.writeFileSync(supplementFile,JSON.stringify(supplemental,null,2)+'\n',{flag:'wx'});
  else assert.deepEqual(supplemental, read(supplementFile));
  execFileSync(process.execPath, [fileURLToPath(new URL('./check-randomized-read-pairs.mjs',import.meta.url))],
    {stdio:'inherit',windowsHide:true});
}
console.log(JSON.stringify(Object.fromEntries(Object.entries(result.panels).map(([key,p]) =>
  [key, {ope:p.ope, directContrast:p.directContrast, random:p.arms['full/'+random]}])), null, 2));
