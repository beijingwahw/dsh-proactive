import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// The fixed holdout swaps the valid file. Now the baseline already succeeds
// and paying for the query adds cost under the same admission threshold.
export async function checkRejectedFilePromotion({api, root, domain, baseline, candidate, directories, suite, check, files, continuation}) {
  const directory = path.join(root, 'reject-holdout');
  const verifier = new api.FileGoalEvidenceProvider({...directories, promotion: directory});
  const persistPath = path.join(root, 'reject-evolver.json');
  const live = domain(path.join(root, 'reject-live'));
  live.activateInformationPolicy({id: baseline.id, information: 'none', expectedPreviousId: live.currentInformationPolicy().id});
  const ports = api.bindFilePolicyDeployment(live, [
    {policy: baseline, information: 'none'}, {policy: candidate, information: 'always'}
  ]);
  const writes = [];
  let readable = true;
  const options = {...ports, goalEvidence: verifier, requireOutcomeProvenance: true, persistPath,
    onDeploy(policy) { writes.push(policy.id); ports.onDeploy(policy); },
    deploymentState() { return readable ? ports.deploymentState() : {id: '', confirmed: false}; }
  };
  const start = () => new api.PolicyEvolver(options, baseline);
  const checkpoint = () => JSON.parse(fs.readFileSync(persistPath));
  const openCheckpoint = (state, actual) => {
    fs.writeFileSync(persistPath, JSON.stringify(state));
    ports.onDeploy(actual);
    writes.length = 0;
    return start();
  };
  const original = start();
  await original.deployPolicy(candidate);
  const active = checkpoint();
  let probe;
  if (continuation) {
    const {initial, budget} = continuation;
    const revision = value => Buffer.from(JSON.stringify({schema:'config.v1',revision:2,value,unit:'ms'})).toString('base64');
    const valid = revision(73), invalid = revision(1001);
    probe = {registeredAt:Date.now(), initial, budget, tasks:[
      {files:{s0:valid,s1:invalid}, order:['live','restored','withheld']},
      {files:{s0:invalid,s1:valid}, order:['withheld','restored','live']},
    ]};
    fs.mkdirSync(path.join(root,'continuations'));
    fs.writeFileSync(path.join(root,'continuations','plan.json'),JSON.stringify(probe),{flag:'wx'});
    fs.copyFileSync(path.join(root,'reject-live','state.json'),path.join(root,'continuations','source.json'));
  }
  const verdict = await suite('promotion', {directory, verifier, files, id: 'reject'});
  assert.equal(verdict.status, 'rejected');
  assert.equal(verdict.budgetVerified, true);
  assert.equal(verdict.comparison.minimum, 5);
  assert.ok(verdict.comparison.candidate > 0 && verdict.comparison.difference < 0);
  const saved = [];
  const rename = fs.renameSync;
  fs.renameSync = (source, dest) => {
    rename(source, dest);
    if (dest === persistPath) saved.push(checkpoint());
  };
  try { assert.equal(original.promoteWithGoalEvidence().status, 'rolled-back'); }
  finally { fs.renameSync = rename; }
  const rejected = saved.find(s => s.goalAudits.at(-1)?.verdict.status === 'rejected');
  const pending = saved.find(s => s.canary.status === 'rollback-failed');
  if (process.argv.includes('--evidence-output')) {
    fs.writeFileSync(path.join(root, 'rejection-checkpoints.json'), JSON.stringify({active, saved}));
  }
  const baseReadback = {id: baseline.id, confirmed: true};
  assert.deepEqual(ports.deploymentState(), baseReadback);
  assert.ok(rejected && pending);
  if (probe) {
    await continueFromRejection({api, root, domain, baseline, candidate, verifier, active, rejected, probe, ...continuation});
  }

  await check('a durable promotion rejection already records the rollback target and revocation', () => {
    assert.deepEqual(rejected.goalAudits.at(-1).verdict, verdict);
    assert.equal(rejected.canary.status, 'rollback-failed');
    assert.equal(rejected.canary.rollbackTargetId, baseline.id);
    assert.deepEqual(rejected.revokedCertificates, [candidate.id]);
  });
  await check('restart migrates an audit-only v3 rejection without activating the rejected program', async () => {
    // v3 wrote the audit with the active state, then separately wrote rollback intent.
    const legacy = {...active, goalAudits: rejected.goalAudits};
    const restored = openCheckpoint(legacy, candidate);
    assert.deepEqual(writes, []);
    assert.equal(restored.getStatus().canary.status, 'rollback-failed');
    assert.deepEqual(checkpoint().revokedCertificates, [candidate.id]);
    await assert.rejects(restored.deployPolicy(candidate));
    const again = start();
    assert.equal(again.retryFailedRollback().status, 'rolled-back');
    assert.deepEqual(writes, [baseline.id]);
    assert.deepEqual(ports.deploymentState(), baseReadback);
    assert.equal(live.currentInformationPolicy().information, 'none');
    assert.deepEqual(again.goalEvidenceHistory(), rejected.goalAudits);
    assert.equal(checkpoint().certificateLedger.filter(d => d.verdict === 'revoked').length, 1);
  });
  await check('a confirmed compensation survives restart without a second actuator write', () => {
    const restored = openCheckpoint(pending, baseline);
    assert.equal(restored.retryFailedRollback().status, 'rolled-back');
    assert.deepEqual(writes, []);
    assert.deepEqual(ports.deploymentState(), baseReadback);
    assert.equal(checkpoint().currentPolicy.id, baseline.id);
    assert.equal(start().getCurrentPolicy().id, baseline.id);
    assert.deepEqual(writes, []);
  });
  await check('an unreadable actuator keeps compensation pending and can later be reconciled', () => {
    const restored = openCheckpoint(pending, candidate);
    readable = false;
    try {
      assert.equal(restored.retryFailedRollback().status, 'rollback-failed');
      assert.deepEqual(writes, []);
      assert.equal(live.currentInformationPolicy().id, candidate.id);
    } finally { readable = true; }
    assert.equal(restored.retryFailedRollback().status, 'rolled-back');
    assert.deepEqual(writes, [baseline.id]);
    assert.deepEqual(ports.deploymentState(), baseReadback);
  });
  await check('a failed final checkpoint can settle in the same process without repeating the effect', () => {
    const restored = openCheckpoint(pending, candidate);
    fs.renameSync = (source, dest) => {
      if (dest === persistPath && JSON.parse(fs.readFileSync(source)).canary.status === 'rolled-back') {
        throw Error('injected final checkpoint failure');
      }
      rename(source, dest);
    };
    try { assert.throws(() => restored.retryFailedRollback(), /injected final checkpoint failure/); }
    finally { fs.renameSync = rename; }
    assert.deepEqual(ports.deploymentState(), baseReadback);
    assert.equal(checkpoint().canary.status, 'rollback-failed');
    assert.equal(restored.getStatus().canary.status, 'rollback-failed');
    assert.equal(restored.retryFailedRollback().status, 'rolled-back');
    assert.deepEqual(writes, [baseline.id]);
    assert.equal(checkpoint().canary.status, 'rolled-back');
  });
  await check('an issued compensation needs a replay guarantee or a confirmed target', () => {
    const issued = saved.find(s => s.canary.rollbackWriteIssued === true);
    assert.ok(issued);
    options.deploymentSetIdempotent = false;
    try {
      const restored = openCheckpoint(issued, candidate);
      assert.equal(restored.retryFailedRollback().status, 'rollback-failed');
      assert.deepEqual(writes, []);
      assert.equal(ports.deploymentState().id, candidate.id);
      ports.onDeploy(baseline); // Late acknowledgement of the outstanding write.
      assert.equal(restored.retryFailedRollback().status, 'rolled-back');
      assert.deepEqual(writes, []);
      assert.deepEqual(ports.deploymentState(), baseReadback);
    } finally { options.deploymentSetIdempotent = true; }
    const withReplay = openCheckpoint(issued, candidate);
    assert.equal(withReplay.retryFailedRollback().status, 'rolled-back');
    assert.deepEqual(writes, [baseline.id]);
    assert.deepEqual(ports.deploymentState(), baseReadback);
  });
  await check('a callback throwing after confirmed compensation preserves the file effect', () => {
    const deploy = options.onDeploy;
    options.onDeploy = policy => { deploy(policy); throw Error('lost acknowledgement'); };
    try {
      const restored = openCheckpoint(pending, candidate);
      assert.equal(restored.retryFailedRollback().status, 'rolled-back');
      assert.deepEqual(writes, [baseline.id]);
      assert.deepEqual(ports.deploymentState(), baseReadback);
      assert.equal(checkpoint().currentPolicy.id, baseline.id);
    } finally { options.onDeploy = deploy; }
  });
  await check('a mismatched terminal rejection cannot redirect a confirmed rollback', () => {
    const changed = structuredClone(saved.at(-1));
    changed.canary.rollbackTargetId = candidate.id;
    assert.throws(() => openCheckpoint(changed, baseline));
    assert.deepEqual(writes, []);
    assert.deepEqual(ports.deploymentState(), baseReadback);
  });
  await check('a revoked candidate cannot return through a stale active checkpoint', () => {
    const stale = {...active, revokedCertificates: [candidate.id]};
    assert.throws(() => openCheckpoint(stale, baseline));
    assert.deepEqual(writes, []);
    assert.deepEqual(ports.deploymentState(), baseReadback);
  });
  await check('expired admission cannot reactivate a candidate or strand a durable rejection', async () => {
    const now = Date.now;
    const end = JSON.parse(fs.readFileSync(path.join(directory, 'plan.json'))).validUntil;
    Date.now = () => end + 1;
    try {
      assert.throws(() => openCheckpoint(active, candidate), /no longer verifies/);
      assert.deepEqual(writes, []);
      const restored = openCheckpoint(pending, candidate);
      assert.deepEqual(writes, []);
      assert.equal(restored.retryFailedRollback().status, 'rolled-back');
      assert.deepEqual(ports.deploymentState(), baseReadback);
      assert.deepEqual(writes, [baseline.id]);
      assert.deepEqual(checkpoint().goalAudits, pending.goalAudits);
      const settled = start();
      assert.equal(settled.getCurrentPolicy().id, baseline.id);
      await assert.rejects(settled.deployPolicy(candidate), /revoked/);
      assert.deepEqual(writes, [baseline.id]);
    } finally { Date.now = now; }
  });
}

// All three paths begin with the same executable state. Only the restored
// path sees the v3 rejection row. The live path executes the verdict in place.
async function continueFromRejection({api, root, domain, baseline, candidate, verifier, active, rejected, probe, runTask, TaskResourceMeter}) {
  const directory = path.join(root, 'continuations');
  for (const [index, task] of probe.tasks.entries()) {
    const observed = {};
    for (const arm of task.order) {
      const dir = path.join(directory, String(index), arm);
      fs.mkdirSync(dir, {recursive:true});
      fs.copyFileSync(path.join(directory, 'source.json'), path.join(dir, 'state.json'));
      const persistPath = path.join(dir, 'evolver.json');
      const checkpoint = arm === 'restored' ? {...active, goalAudits:rejected.goalAudits} : active;
      fs.writeFileSync(persistPath, JSON.stringify(checkpoint));
      const meter = new TaskResourceMeter(probe.budget);
      const program = await meter.phase('recover', () => {
        const d = domain(dir);
        const ports = api.bindFilePolicyDeployment(d, [
          {policy:baseline, information:'none'}, {policy:candidate, information:'always'},
        ]);
        const e = new api.PolicyEvolver({persistPath, ...ports, goalEvidence:verifier, requireOutcomeProvenance:true}, baseline);
        if (arm === 'live') assert.equal(e.promoteWithGoalEvidence().status, 'rolled-back');
        if (arm === 'restored') assert.equal(e.retryFailedRollback().status, 'rolled-back');
        const expected = arm === 'withheld' ? candidate.id : baseline.id;
        assert.deepEqual(ports.deploymentState(), {id:expected, confirmed:true});
        assert.equal(e.getCurrentPolicy().id, expected);
        return d;
      });
      const {record,resources} = await runTask(dir, program, 'next-window', task.files, meter);
      assert.ok(resources.withinBudget);
      const artifact = JSON.parse(record.observation.artifact);
      assert.deepEqual(artifact, JSON.parse(fs.readFileSync(path.join(dir, 'artifacts', record.operationId + '.json'))));
      observed[arm] = {
        prior: record.priorDecision.predictions, query: record.information.decision.chosenModel,
        predictions: record.decision.predictions, probabilities: record.decision.behaviorProbabilities,
        action: record.decision.chosenModel, digest: artifact.digest,
      };
    }
    assert.deepEqual(observed.restored, observed.live);
    assert.equal(observed.restored.query, 'none');
    assert.equal(observed.withheld.query, 'inspect:s0');
  }
}
