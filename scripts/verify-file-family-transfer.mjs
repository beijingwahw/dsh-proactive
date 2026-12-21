import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {compileFileFiniteProgram, validateFileFiniteProgram, FileFiniteReleaseController} from '../dist/index.mjs';
import {createBaselinePolicy} from '../src/policy/policy-types.ts';
import {finiteDigest} from '../src/runtime/file-finite-binding.ts';
import {auditFileFiniteControlState} from '../src/runtime/finite-evidence-audit/file-finite-control-audit.mjs';

const [raw, destination, reportFile] = process.argv.slice(2);
const protocol = JSON.parse(fs.readFileSync(path.join(raw, 'protocol.json')));
const source = protocol.cases.find(c => c.history === 'blocks' && c.future === 'hold'
  && c.estimator === 'joint' && c.mode === 'full' && c.queryControl === 'value');
const input = {sourceRoot: path.resolve(raw, source.id), policy: createBaselinePolicy('new-sequence', 1),
  mode: 'full', createdAt: 110000, validUntil: 194000, newPriors: [.25, .25, .25, .25],
  perRun: {pairs: 1, queries: 1, tariff: 4, forecastAlpha: .05}};
const compile = localWeights => compileFileFiniteProgram({...input, transfer: {rule: 'independent-trajectory.v1', localWeights}});
const continued = compileFileFiniteProgram(input);
const cases = [];
for (const conditionals of [[.25, .75, .75, .25], [.75, .25, .25, .75]]) {
  const program = compile(conditionals), terminal = continued.fit.weights;
  const masses = [terminal[0] + terminal[1], terminal[2] + terminal[3]];
  const expected = conditionals.map((weight, i) => masses[Math.floor(i / 2)] * weight);
  const world = program.template.finiteEvidence.world;
  assert.deepEqual(world.models.map(m => m.prior), expected, 'a new physical sequence must start from its own conditional law');
  assert.deepEqual(program.fit.weights, terminal);
  assert.deepEqual(continued.template.finiteEvidence.world.models.map(m => m.prior), terminal);
  assert.equal(program.fit.rule, 'transfer-law-new-trajectory.v1');
  validateFileFiniteProgram(program);
  const {digest, ...altered} = structuredClone(program);
  [altered.fit.transfer.localWeights[0], altered.fit.transfer.localWeights[1]] = [altered.fit.transfer.localWeights[1], altered.fit.transfer.localWeights[0]];
  assert.throws(() => validateFileFiniteProgram({...altered, digest: finiteDigest(altered)}), /refit contradicts/);

  const root = path.resolve(destination, 'run' + cases.length);
  fs.mkdirSync(root, {recursive: true});
  assert.ok(!fs.existsSync(path.join(root, 'release.json')));
  let now = 120000;
  const options = {root, programs: [program], initialPolicyId: input.policy.id,
    limits: {runs: 1, queries: 1, tariff: 4, forecastAlpha: .05}, now: () => now, actionDraw: () => 2 ** 47};
  const release = new FileFiniteReleaseController(options);
  const context = Object.keys(world.models[0].contexts)[0];
  const target = {id: 'fresh-g', windowStart: 124000, windowEnd: 125000, deadlineAt: 126000};
  const query = {id: 'fresh-q', phase: 'eval', purpose: 'observation-only', windowStart: 121000, windowEnd: 122000,
    deadlineAt: 123000, evidencePlan: {context, target}};
  const goal = {...target, phase: 'eval', informationAccess: 'unavailable', evidenceFrom: {context, taskId: query.id}};
  const manifest = (revision, scope, selected) => Buffer.from(JSON.stringify({schema: 'config.v1', revision, value: scope === selected ? 42 : -1, unit: 'ms'}));
  release.reserveRun({id: 'fresh', pairs: [{query, goal}], initial: Object.fromEntries(world.scopes.map(s => [s, manifest(0,s,'s0').toString('base64')]))});
  const snapshot = await release.withRun('fresh', async d => {
    now = query.windowStart;
    const receipt = await d.plan(query);
    assert.deepEqual(receipt.decision.context.finiteEvidence.plan.weights, expected);
    const write = (revision, selected) => {for (const scope of world.scopes) fs.writeFileSync(path.join(d.root, 'input', scope + '.txt'), manifest(revision, scope, selected));};
    now = query.windowEnd; write(1, 's0'); await d.acquireInformation(query.id); d.closeUnexecuted(query.id, 'observation only');
    now = goal.windowStart; await d.plan(goal); now = goal.windowEnd;
    const original = await d.prepareAction(goal.id);
    write(2, cases.length ? 's1' : 's0');
    await d.execute(goal.id, cases.length ? 'prospective' : 'ordinary');
    assert.deepEqual(d.settle(goal.id).decision, original.decision);
    return d.snapshot();
  });
  const audited = auditFileFiniteControlState(snapshot);
  assert.equal(audited.pairs, 1);
  await new FileFiniteReleaseController(options).withRun('fresh', d => assert.deepEqual(d.snapshot(), snapshot));
  cases.push({conditionals, masses, expected, sourceFit: terminal, goals: audited.goals});
}
assert.throws(() => compile([.5, .25, .5, .75]), /within each family/);
const reference = protocol.cases.find(c => c.estimator === 'reference' && c.mode === 'full' && c.queryControl === 'value'
  && fs.existsSync(path.join(raw,c.id + '.eval.done.json')));
assert.throws(() => compileFileFiniteProgram({...input, sourceRoot: path.resolve(raw, reference.id),
  transfer: {rule:'independent-trajectory.v1',localWeights:[.5,.5,.5,.5]}}), /joint transition/);
const report = {node: process.version, source: source.id, cases, passed: true};
fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n', {flag:'wx'});
console.log(JSON.stringify(report));
