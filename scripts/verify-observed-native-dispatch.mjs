import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {scoreOptional} from './score-optional-native-dispatch.mjs';

const root = fileURLToPath(new URL('../benchmarks/proactive/evidence-upgrade/', import.meta.url));
const study = path.join(root, 'phase3-batch74');
function load(dir, name) {
  const bytes = fs.readFileSync(path.join(dir, name));
  return JSON.parse(name.endsWith('.gz') ? gunzipSync(bytes) : bytes);
}
const round = n => Number(n.toFixed(6));
function accounting(rows) {
  const totals = {tasks: rows.length, reads: 0, executions: 0, verifiedHits: 0, misses: 0, unsuccessfulExecutions: 0};
  for (const r of rows) {
    totals.reads += Number(r.query !== null);
    totals.executions += Number(r.actual !== null);
    totals.verifiedHits += r.success;
    totals.misses += Number(r.labels.some(Boolean) && !r.success);
    totals.unsuccessfulExecutions += Number(r.actual !== null && !r.success);
  }
  const costs = {reasoning: .2 * rows.length, waiting: .1 * rows.length, verification: .4 * rows.length,
    inspection: .4 * totals.reads, action: totals.executions, failure: .5 * totals.unsuccessfulExecutions};
  const cost = round(Object.values(costs).reduce((a,b) => a+b));
  return {...totals, costs: Object.fromEntries(Object.entries(costs).map(([k,v]) => [k,round(v)])),
    cost, lostOpportunity: 2 * totals.misses, net: round(10 * totals.verifiedHits - cost - 2 * totals.misses)};
}
function compareRows(a, b) {
  const counts = {differentRead:0, differentDispatch:0, differentOutcome:0, differentNet:0};
  const examples = [];
  for (const [i, r] of a.entries()) {
    const other = b[i];
    assert.equal(r.id, other.id);
    assert.deepEqual(r.labels, other.labels);
    counts.differentRead += Number(r.query !== other.query);
    counts.differentDispatch += Number(r.actual !== other.actual);
    counts.differentOutcome += Number(r.success !== other.success);
    counts.differentNet += Number(r.actualNet !== other.actualNet);
    if (r.actualNet !== other.actualNet) examples.push({task:r.id, changed:r.labels,
      active:{read:r.query, dispatch:r.actual, net:r.actualNet}, comparator:{read:other.query, dispatch:other.actual, net:other.actualNet}});
  }
  return {...counts, examples};
}
// Post-hoc fixed comparator for these panels. Buy the first file, dispatch it
// if it changed, otherwise dispatch the second. It needs no past outcomes.
function explainFallback(rows, scopes) {
  let fixedNetTenths = 0;
  const avoidedQuiet = [], missedChanged = [];
  for (const row of rows) {
    if (row.query === null) return null;
    const queried = scopes.indexOf(row.query);
    assert.ok(queried >= 0);
    const fallback = row.labels[0] ? 0 : 1;
    const hit = row.labels[fallback];
    fixedNetTenths += hit ? 79 : -26;
    if (row.actual === null) {
      assert.equal(row.labels[queried], false);
      (hit ? missedChanged : avoidedQuiet).push(row.id);
    } else {
      assert.equal(row.actual, scopes[row.labels[queried] ? queried : 1 - queried]);
      assert.equal(row.success, Number(hit));
    }
  }
  const difference = (15 * avoidedQuiet.length - 110 * missedChanged.length) / 10;
  assert.equal(round(rows.reduce((sum,row)=>sum+row.actualNet,0)),round(fixedNetTenths/10 + difference));
  return {fixedNet:fixedNetTenths/10, difference, avoidedQuiet, missedChanged};
}
const result = {unit:'work credits per 42 holdout tasks', panels:{}};
for (const split of ['development', 'transfer']) {
  const folder = path.join(study,split);
  const protocol = load(folder, 'protocol.json');
  const inputs = split === 'development' ? path.join(root,'phase3-batch72','inputs') : path.join(folder,'inputs');
  const catalog = load(inputs,'release-catalog.json.gz');
  for (const panel of protocol.panels) {
    const period = panel.id.split('-').at(-1);
    const data = load(inputs, panel.id + '.json.gz');
    const runsDir = path.join(folder,'runs');
    const tape = load(runsDir,panel.id + '-tape.json');
    const reference = load(folder,panel.id + '-tape.json');
    assert.deepEqual(tape, reference);
    const runs = protocol.arms.map(([mode,information,dispatch]) => {
      const suffix = dispatch === 'observed-value' || (information === 'none' && dispatch === 'execute') ? '-' + dispatch : '';
      return load(runsDir, [panel.id,mode,information].join('-') + suffix + '-joint-pair.v1.json.gz');
    });
    const score = () => scoreOptional(protocol,data,tape,runs,catalog,reference);
    const scored = score();
    assert.deepEqual(scored, load(folder,period+'-score.json'));
    const active = scored.summaries[scored.selection.active];
    const accountingByArm = {}, comparison = {};
    for (const [arm, summary] of Object.entries(scored.summaries)) {
      accountingByArm[arm] = accounting(summary.rows);
      assert.equal(accountingByArm[arm].net, summary.net);
      if (arm !== scored.selection.active) comparison[arm] = compareRows(active.rows, summary.rows);
    }
    const run = runs[protocol.arms.findIndex(arm => arm.join('/') === scored.selection.active)];
    const observed = run.records.filter(r => r.task.phase === 'eval' && r.queryArtifact !== null);
    if (observed.length) {
      const row = observed[0];
      // One unsupported action is enough to invalidate the recorded binary decision law.
      const zero = protocol.scopes.find(s => row.action.behaviorProbabilities[s] === 0);
      assert.ok(zero);
      row.action.behaviorProbabilities[zero] = 1 / 2**48;
      assert.throws(score, {code:'ERR_ASSERTION'});
      row.action.behaviorProbabilities[zero] = 0;
      const method = row.action.context.actionSampling;
      row.action.context.actionSampling = 'epsilon-uniform-48.v1';
      assert.throws(score, {code:'ERR_ASSERTION'});
      row.action.context.actionSampling = method;
      for(const decision of [row.prior,row.query,row.action]){
        const version=decision.policyVersion;
        decision.policyVersion='different-executed-policy';
        assert.throws(score, {code:'ERR_ASSERTION'});
        decision.policyVersion=version;
      }
      const gains=row.query.context.predictedGain;
      const key=row.query.chosenModel;
      const original=gains[key];
      gains[key]=original+1e-12;
      assert.throws(score, {code:'ERR_ASSERTION'});
      gains[key]=original;
    }
    result.panels[panel.id] = {split, active:scored.selection.active, accountingByArm, comparison,
      postHocFixedFallback:explainFallback(active.rows,protocol.scopes),
      gains:scored.comparison, fixed:scored.trainingSelectedFixed, integratedNet:active.integratedNet,
      crossScopeBrier:active.uninspectedForecast, priorBrier:active.priorBrier,
      unsupportedNeverRead:scored.noQuerySupport.supportGaps, effectiveSampleSize:scored.noQuerySupport.effectiveSampleSize,
      gatePassed:scored.gatePassed, inspectedHoldout:observed.length};
  }
}
const out = path.join(study,'study-results.json');
if (process.argv.includes('--record')) fs.writeFileSync(out, JSON.stringify(result,null,2)+'\n', {flag:'wx'});
else assert.deepEqual(result, JSON.parse(fs.readFileSync(out)));
for (const [panel, r] of Object.entries(result.panels)) {
  const net = r.accountingByArm[r.active].net;
  console.log(JSON.stringify({panel,net,vsNever:r.gains['full/none/observed-value'],vsFixed:r.fixed.realizedDifference,
    vsFrozen:r.gains['frozen/value/observed-value'],gate:r.gatePassed}));
}
if (!process.argv.includes('--record')) await import('./check-native-history-probe.mjs');
