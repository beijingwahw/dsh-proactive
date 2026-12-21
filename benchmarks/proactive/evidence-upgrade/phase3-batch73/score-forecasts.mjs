import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const root = path.dirname(fileURLToPath(import.meta.url));
const read = file => JSON.parse(fs.readFileSync(path.join(root, file)));
const { scoreNatural } = await import(pathToFileURL(path.resolve('scripts/score-native-file-history.mjs')).href);
const protocol = read('protocol.json');
const catalog = read('inputs/release-catalog.json');

function scoreForecasts(records, data, panel, model) {
  let brier = 0, logLoss = 0;
  for (const [i, record] of records.entries()) {
    if (i < panel.train) continue;
    const current = data.rows[i + 1], previous = data.rows[i];
    const bits = current.blobs.map((id, k) =>
      Number(!Buffer.from(data.blobs[id], 'base64').equals(Buffer.from(data.blobs[previous.blobs[k]], 'base64'))));
    const receipt = record.prior;
    assert.equal(receipt.nodeId, current.id);
    assert.equal(receipt.at, record.task.windowStart);
    assert.ok(receipt.at < record.task.windowEnd);
    const joint = receipt.context.windowForecast.joint;
    assert.equal(joint.version, model);
    // The pooled receipt stores its four counts. Under its declared half-prior
    // these specify the entire predictive law without access to an outcome.
    const cells = model === 'lagged-pair.v1' ? joint.probabilities
      : joint.counts.map(n => (n + 0.5) / (joint.windowIds.length + 2));
    assert.equal(cells.length, 4);
    assert.ok(cells.every(p => p > 0 && p < 1));
    assert.ok(Math.abs(cells.reduce((x,y) => x+y) - 1) < 1e-12);
    logLoss -= Math.log(cells[2 * bits[0] + bits[1]]);
    for (const [j, scope] of protocol.scopes.entries()) {
      brier += (receipt.predictions[scope] - bits[j]) ** 2 / protocol.scopes.length;
    }
  }
  const n = records.length - panel.train;
  return { n, meanBrier: brier / n, meanJointLogLossNats: logLoss / n };
}

const panels = [];
for (const panel of protocol.panels) {
  const tapeFile = panel.id + '-tape.json';
  const tapeBytes = fs.readFileSync(path.join(root, 'runs', tapeFile));
  assert.equal(createHash('sha256').update(tapeBytes).digest('hex'), protocol.actionTapeSha256[tapeFile]);
  const tape = JSON.parse(tapeBytes);
  const data = read('inputs/' + panel.id + '.json');
  const scores = {};
  const fullRecords = {};
  for (const model of protocol.models) {
    const runs = protocol.arms.map(([mode, information]) => {
      const filename = [panel.id, mode, information, model].join('-') + '.json.gz';
      return JSON.parse(gunzipSync(fs.readFileSync(path.join(root, 'runs', filename))));
    });
    fullRecords[model] = runs[protocol.arms.findIndex(arm => arm.join('/') === 'full/value')].records;
    const replay = scoreNatural(protocol, data, tape, runs, model, catalog);
    assert.deepEqual(replay, read('runs/' + panel.id + '-' + model + '-score.json'));
    scores[model] = {};
    for (const [j, arm] of protocol.arms.entries()) {
      const name = arm.join('/');
      const forecast = scoreForecasts(runs[j].records, data, panel, model);
      const {net, fixedBytesTimelyManifestExpectedNet, goals, queries, jointLogLossNats} = replay.summaries[name];
      assert.ok(Math.abs(jointLogLossNats - forecast.meanJointLogLossNats) < 0.000001);
      scores[model][name] = {...forecast, net, integratedNet: fixedBytesTimelyManifestExpectedNet, goals, queries};
    }
  }
  const full = scores['lagged-pair.v1']['full/value'];
  const pooled = scores['joint-pair.v1']['full/value'];
  const shuffled = scores['lagged-pair.v1']['shuffled/value'];
  const valueGate = read('policy-comparison.json').panels.find(p => p.panel === panel.id);
  const forecastGate = full.meanJointLogLossNats < pooled.meanJointLogLossNats &&
    full.meanJointLogLossNats < shuffled.meanJointLogLossNats;
  const changedActions = [];
  let changedQueries = 0, changedNet = 0;
  for (let i = panel.train; i < data.rows.length - 1; i++) {
    const conditional = fullRecords['lagged-pair.v1'][i], marginal = fullRecords['joint-pair.v1'][i];
    assert.equal(conditional.task.id, marginal.task.id);
    if (conditional.query.chosenModel !== marginal.query.chosenModel) changedQueries++;
    if (conditional.reportedNet !== marginal.reportedNet) changedNet++;
    if (conditional.action.chosenModel === marginal.action.chosenModel) continue;
    const labels = data.rows[i + 1].blobs.map((blob,j) => blob !== data.rows[i].blobs[j]);
    changedActions.push({task:conditional.task.id, labels, conditional:conditional.action.chosenModel,
      pooled:marginal.action.chosenModel, conditionalNet:conditional.reportedNet, pooledNet:marginal.reportedNet});
  }
  panels.push({panel: panel.id, scores, contrasts: valueGate.contrasts,
    pairedDecisionDifferences:{changedQueries, changedActions, changedNet}, forecastGate,
    valueGate: valueGate.strongGate, passed: forecastGate && valueGate.strongGate});
}
const result = {scope: 'retrospective mandatory-dispatch file task', panels,
  passesBothPanels: panels.every(p => p.passed), productionValue: null, promotion: 'withheld'};
const output = JSON.stringify(result, null, 2) + '\n';
const dest = path.join(root, 'forecast-and-value.json');
if (fs.existsSync(dest)) assert.deepEqual(JSON.parse(fs.readFileSync(dest)), result);
else fs.writeFileSync(dest, output, {flag: 'wx'});
for (const p of panels) console.log(p.panel, JSON.stringify({forecastGate:p.forecastGate,valueGate:p.valueGate}));
