import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import pluginEntry, { runWithExecutionContext } from '../dist/index.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-prospective-plugin-'));
const snapshotPath = path.join(root, 'data', 'proactive-state.json');
const config = (overrides = {}) => ({
  enableProgress: false,
  experienceStorePath: path.join(root, 'memory.json'),
  dataDir: path.join(root, 'data'),
  models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1' }],
  llm: { fetchImpl: async () => { throw new Error('Network disabled in prospective plugin verifier'); } },
  nodeRunner: async () => ({ success: true, output: 'fixture' }),
  sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 60, signalSources: [] },
  encryption: { enabled: false },
  sync: { localNodeId: 'fixture-node', peers: [] },
  consensus: { enabled: false },
  hotReload: { enabled: false },
  tenants: [],
  ...overrides,
  autonomy: { enabled: false, ...(overrides.autonomy ?? {}) },
});
const start = async (overrides = {}) => {
  const context = new Context();
  context.provide('tools', { register: () => () => undefined });
  const fiber = context.plugin(pluginEntry, config(overrides));
  await fiber.await();
  return { context, fiber };
};
const observation = (id, type = 'trigger', tenantId) => ({
  id,
  source: 'plugin-fixture',
  type,
  payload: { ready: true },
  receivedAt: Date.now(),
  ...(tenantId === undefined ? {} : { tenantId }),
});
const proposal = (objective = 'run authorized fixture query', conditionType = 'trigger') => ({
  objective,
  action: { kind: 'query_experience', parameters: { task_type: 'fixture' } },
  condition: { kind: 'observation', source: 'plugin-fixture', type: conditionType, payloadEquals: { ready: true } },
  occurrence: 'ONCE',
  observation: observation(`formation-${objective}`, 'formation'),
});
const tenantProposal = (tenantId, objective, conditionType = 'trigger') => ({
  ...proposal(objective, conditionType),
  tenantId,
  condition: { kind: 'observation', source: 'plugin-fixture', tenantId, type: conditionType, payloadEquals: { ready: true } },
  observation: observation(`formation-${objective}`, 'formation', tenantId),
});
let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.stack : String(error)}`);
  }
}
function authority(tools, capabilities, options = {}) {
  const contexts = tools.gateway.contexts;
  const scope = options.scope ?? 'system';
  const handle = contexts.issue({
    scope,
    principal: { kind: scope === 'tenant' ? 'agent' : 'host-session', id: `prospective-plugin-verifier-${options.tenantId ?? 'system'}` },
    ...(scope === 'tenant' ? { tenantId: options.tenantId } : {}),
    capabilities,
    budget: { tokens: 10_000, cost: 100, wallClockMs: 30_000 },
    expiresAt: Date.now() + 30_000,
    audience: 'tool-execute',
    purpose: 'prospective-verification',
  });
  return { contexts, handle };
}

let active;
let context;
try {
  active = await start();
  context = active.context;
  const tools = context.get('schedulerTools');
  const service = context.get('scheduler');
  const { contexts, handle } = authority(tools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'prospective:issue']);
  const invoke = (args, target = handle) => runWithExecutionContext(target, () => tools.invoke('prospective_memory', args));

  await check('real plugin exposes prospective runtime service', () => {
    assert.equal(typeof service.prospectiveMemory.form, 'function');
    assert.equal(typeof service.prospectiveMemory.enact, 'function');
    assert.equal(service.prospectiveMemory.commitIssued, undefined);
  });
  await check('tool rejects missing execution context', async () => {
    await assert.rejects(() => tools.invoke('prospective_memory', { action: 'list' }));
  });
  await check('tool rejects unauthorized formation', async () => {
    const denied = authority(tools, ['tool:invoke:prospective_memory']);
    try {
      await assert.rejects(() => invoke({ action: 'form', proposal: proposal() }, denied.handle));
    } finally {
      denied.contexts.revoke(denied.handle, 'verifier-complete');
    }
  });
  let intentionId;
  await check('authorized formation creates pending intention', async () => {
    const formed = await invoke({ action: 'form', proposal: proposal() });
    intentionId = formed.id;
    assert.equal(formed.status, 'pending');
  });
  await check('tool rejects unauthorized revision', async () => {
    const deniedRevision = authority(tools, ['tool:invoke:prospective_memory']);
    try {
      await assert.rejects(() => invoke({
        action: 'revise', intention_id: intentionId,
        revision: { expectedRevision: 0, action: { kind: 'query_experience', parameters: { task_type: 'unauthorized' } } },
        support: observation('unauthorized-revision', 'resolution'),
      }, deniedRevision.handle));
    } finally {
      deniedRevision.contexts.revoke(deniedRevision.handle, 'verifier-complete');
    }
  });
  await check('authorized revision persists a stable intention and revised action', async () => {
    const revised = await invoke({
      action: 'revise', intention_id: intentionId,
      revision: { expectedRevision: 0, action: { kind: 'query_experience', parameters: { task_type: 'revised-fixture' } }, reason: 'plugin-verifier' },
      support: observation('authorized-revision', 'resolution'),
    });
    assert.equal(revised.id, intentionId);
    assert.equal(revised.status, 'pending');
    assert.equal(revised.audit.at(-1).kind, 'revised');
    assert.equal(revised.action.parameters.task_type, 'revised-fixture');
    const internal = runWithExecutionContext(handle, () => service.prospectiveMemory.get(intentionId));
    assert.equal(internal?.revision, 1);
    const persisted = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')).prospectiveMemory.intentions.find((entry) => entry.id === intentionId);
    assert.equal(persisted.revision, 1);
    assert.equal(persisted.audit.at(-1).kind, 'revised');
  });
  await check('real service assessment emits act without retiring', async () => {
    const formed = await invoke({ action: 'form', proposal: proposal('assessment only', 'assessment') });
    const projected = await invoke({ action: 'assess', observation: observation('assess-cue', 'assessment') });
    const assessments = Array.isArray(projected) ? projected : projected.data;
    assert.ok(assessments.some((entry) => entry.kind === 'act'));
    assert.equal(await invoke({ action: 'status', intention_id: formed.id }), 'pending');
    await invoke({ action: 'cancel', intention_id: formed.id, support: observation('assess-resolution', 'resolution') });
    assert.equal(await invoke({ action: 'status', intention_id: intentionId }), 'pending');
  });

  const denied = authority(tools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory']);
  await check('missing issuance capability leaves intention pending', async () => {
    const result = await invoke({ action: 'enact', observation: observation('denied-cue') }, denied.handle);
    assert.equal(result.kind, 'not-issued');
    assert.equal(await invoke({ action: 'status', intention_id: intentionId }), 'pending');
  });
  await check('missing issuance capability blocks every enact-all tool call', async () => {
    const first = await invoke({ action: 'form', proposal: proposal('denied batch first', 'denied-batch-cue') }, denied.handle);
    const second = await invoke({ action: 'form', proposal: proposal('denied batch second', 'denied-batch-cue') }, denied.handle);
    const before = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    const result = await invoke({ action: 'enact-all', observation: observation('denied-batch-cue', 'denied-batch-cue') }, denied.handle);
    assert.equal(result.kind, 'not-issued');
    assert.equal(result.notIssued.length, 2);
    assert.equal(await invoke({ action: 'status', intention_id: first.id }), 'pending');
    assert.equal(await invoke({ action: 'status', intention_id: second.id }), 'pending');
    const after = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    assert.equal(after, before);
  });
  await check('delegated capability invokes real tool then retires once', async () => {
    const before = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    const result = await invoke({ action: 'enact', observation: observation('issued-cue') });
    assert.equal(result.kind, 'issued');
    assert.match(result.receiptId, /^[0-9a-f]{64}$/);
    const after = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    assert.equal(after, before + 1);
    assert.equal(await invoke({ action: 'status', intention_id: intentionId }), 'issued');
  });
  await check('one-shot intention cannot issue twice', async () => {
    const before = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    const result = await invoke({ action: 'enact', observation: observation('after-cue') });
    assert.equal(result.kind, 'not-issued');
    const after = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    assert.equal(after, before);
  });
  await check('authorized enact-all issues every matching intention through the real gateway', async () => {
    const first = await invoke({ action: 'form', proposal: proposal('batch first', 'batch-cue') });
    const second = await invoke({ action: 'form', proposal: proposal('batch second', 'batch-cue') });
    const before = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    const result = await invoke({ action: 'enact-all', observation: observation('batch-cue', 'batch-cue') });
    assert.equal(result.kind, 'issued');
    assert.deepEqual(result.issued.map((entry) => entry.intention.id).sort(), [first.id, second.id].sort());
    const after = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    assert.equal(after, before + 2);
    assert.equal(await invoke({ action: 'status', intention_id: first.id }), 'issued');
    assert.equal(await invoke({ action: 'status', intention_id: second.id }), 'issued');
  });

  const tenantA = authority(tools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'prospective:issue'], { scope: 'tenant', tenantId: 'tenant-a' });
  const tenantB = authority(tools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'prospective:issue'], { scope: 'tenant', tenantId: 'tenant-b' });
  const invokeTenant = (args, target) => runWithExecutionContext(target, () => tools.invoke('prospective_memory', args));
  let tenantIntentionId;
  await check('tenant can form an intention bound to its own identity', async () => {
    const formed = await invokeTenant({ action: 'form', proposal: tenantProposal('tenant-a', 'tenant-a owned', 'tenant-a-cue') }, tenantA.handle);
    tenantIntentionId = formed.id;
    assert.equal(formed.tenantId, 'tenant-a');
    assert.equal(formed.status, 'pending');
  });
  await check('tenant cannot form an intention for another tenant', async () => {
    await assert.rejects(
      () => invokeTenant({ action: 'form', proposal: tenantProposal('tenant-a', 'tenant-b forgery', 'tenant-forgery') }, tenantB.handle),
      (error) => error?.code === 'TENANT_MISMATCH',
    );
  });
  await check('tenant list is scoped and excludes system and other-tenant intentions', async () => {
    const projected = await invokeTenant({ action: 'list' }, tenantA.handle);
    const listed = Array.isArray(projected) ? projected : projected.data;
    assert.ok(listed.some((entry) => entry.id === tenantIntentionId));
    assert.ok(listed.every((entry) => entry.tenantId === 'tenant-a'));
  });
  await check('tenant get and status cannot read another tenant intention', async () => {
    await assert.rejects(() => invokeTenant({ action: 'get', intention_id: tenantIntentionId }, tenantB.handle), (error) => error?.code === 'TENANT_MISMATCH');
    await assert.rejects(() => invokeTenant({ action: 'status', intention_id: tenantIntentionId }, tenantB.handle), (error) => error?.code === 'TENANT_MISMATCH');
  });
  await check('tenant cannot revise another tenant intention', async () => {
    await assert.rejects(() => invokeTenant({
      action: 'revise',
      intention_id: tenantIntentionId,
      revision: { expectedRevision: 0, action: { kind: 'query_experience', parameters: { task_type: 'forged' } } },
      support: observation('forged-revision', 'resolution', 'tenant-b'),
    }, tenantB.handle), (error) => error?.code === 'TENANT_MISMATCH');
  });
  await check('tenant cannot cancel or satisfy another tenant intention', async () => {
    await assert.rejects(() => invokeTenant({
      action: 'cancel', intention_id: tenantIntentionId, support: observation('forged-cancel', 'resolution', 'tenant-b'),
    }, tenantB.handle), (error) => error?.code === 'TENANT_MISMATCH');
    await assert.rejects(() => invokeTenant({
      action: 'satisfy', intention_id: tenantIntentionId, support: observation('forged-satisfy', 'resolution', 'tenant-b'),
    }, tenantB.handle), (error) => error?.code === 'TENANT_MISMATCH');
  });
  await check('tenant assessment does not expose or reserve another tenant proposal', async () => {
    const assessments = await invokeTenant({ action: 'assess', observation: observation('tenant-b-probe', 'tenant-a-cue', 'tenant-b') }, tenantB.handle);
    assert.ok(assessments.every((entry) => entry.intentionId !== tenantIntentionId));
  });
  await check('tenant enactment cannot issue a system intention', async () => {
    const systemIntention = await invoke({ action: 'form', proposal: proposal('system owned', 'system-cue') });
    const before = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    const result = await invokeTenant({ action: 'enact', observation: observation('tenant-b-system-cue', 'system-cue', 'tenant-b') }, tenantB.handle);
    assert.equal(result.kind, 'not-issued');
    assert.equal(await invoke({ action: 'status', intention_id: systemIntention.id }), 'pending');
    const after = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    assert.equal(after, before);
    await invoke({ action: 'cancel', intention_id: systemIntention.id, support: observation('system-cleanup', 'resolution') });
  });
  await check('tenant can enact its own intention through a tenant-preserving delegated context', async () => {
    const before = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    const result = await invokeTenant({ action: 'enact', observation: observation('tenant-a-issue', 'tenant-a-cue', 'tenant-a') }, tenantA.handle);
    assert.equal(result.kind, 'issued', JSON.stringify(result));
    const after = tools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
    assert.equal(after, before + 1);
    assert.equal(await invokeTenant({ action: 'status', intention_id: tenantIntentionId }, tenantA.handle), 'issued');
  });
  tenantA.contexts.revoke(tenantA.handle, 'verifier-complete');
  tenantB.contexts.revoke(tenantB.handle, 'verifier-complete');

  await check('service mutations atomically persist proactive bundle', async () => {
    const learner = authority(tools, ['service:mutate:worldModel', 'service:mutate:curiosity']);
    runWithExecutionContext(learner.handle, () => {
      service.worldModel.observeArrival('fixture.domain', 123456);
      service.curiosity.recordExploration('fixture.domain', true, 'persisted');
    });
    learner.contexts.revoke(learner.handle, 'verifier-complete');
    assert.equal(fs.existsSync(snapshotPath), true);
    const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
    assert.equal(snapshot.schemaVersion, 'dsh.proactive-state.v1');
    assert.equal(snapshot.curiosity.explorationCounts[0][0], 'fixture.domain');
  });

  const pending = await invoke({ action: 'form', proposal: proposal('survives restart') });
  contexts.revoke(handle, 'verifier-complete');
  contexts.revoke(denied.handle, 'verifier-complete');
  await active.fiber.dispose();
  active = undefined;

  active = await start();
  context = active.context;
  const restartedTools = context.get('schedulerTools');
  const restartedService = context.get('scheduler');
  const restartedAuthority = authority(restartedTools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'prospective:issue']);
  await check('real plugin restart restores intentions and learning state', () => {
    assert.equal(restartedService.prospectiveMemory.getStatus(intentionId), 'issued');
    const restoredIntention = runWithExecutionContext(restartedAuthority.handle, () => restartedService.prospectiveMemory.get(intentionId));
    assert.equal(restoredIntention?.revision, 2);
    assert.equal(restoredIntention?.action.parameters.task_type, 'revised-fixture');
    assert.equal(restartedService.prospectiveMemory.getStatus(pending.id), 'pending');
    assert.equal(restartedService.prospectiveMemory.stats().liveProposals, 0);
    assert.ok(restartedService.worldModel.getSummary().types.some((entry) => entry.type === 'fixture.domain'));
    assert.equal(restartedService.curiosity.getSummary().explorationCounts['fixture.domain'], 1);
  });
  await check('restored pending intention can issue through real gateway', async () => {
    try {
      const result = await runWithExecutionContext(restartedAuthority.handle, () => restartedTools.invoke('prospective_memory', {
        action: 'enact', observation: observation('restart-cue'),
      }));
      assert.equal(result.kind, 'issued');
      assert.equal(restartedService.prospectiveMemory.getStatus(pending.id), 'issued');
    } finally {
      restartedAuthority.contexts.revoke(restartedAuthority.handle, 'verifier-complete');
    }
  });
  await active.fiber.dispose();
  active = undefined;

  await check('ordinary and prospective paths share durable operation facts across real plugin restart', async () => {
    const dir = path.join(root, 'shared-operation'), effectPath = path.join(dir, 'effects.txt');
    fs.mkdirSync(dir, { recursive: true });
    const overrides = { experienceStorePath: path.join(dir, 'memory.json'), dataDir: path.join(dir, 'data') };
    let app = await start(overrides);
    const setup = () => {
      const registry = app.context.get('schedulerTools');
      const auth = authority(registry, ['tool:manage', 'tool:invoke:shared_effect', 'tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'prospective:issue']);
      runWithExecutionContext(auth.handle, () => registry.register({ name: 'shared_effect', description: 'verifier local file effect', parameters: {},
        handler: () => { fs.appendFileSync(effectPath, 'effect\n'); return { completed: true }; } }));
      return { registry, auth, call: (name, args, options) => runWithExecutionContext(auth.handle, () => registry.invoke(name, args, options)) };
    };
    const operation = { instanceId: 'fixture-document', occurrence: 'revision-1' };
    const form = occurrence => ({ ...proposal(`shared-${occurrence}`, `shared-${occurrence}`),
      action: { kind: 'shared_effect', parameters: {}, operation: { ...operation, occurrence } } });
    try {
      let session = setup();
      await session.call('shared_effect', {}, { operation });
      await session.call('prospective_memory', { action: 'form', proposal: form('revision-1') });
      await session.call('prospective_memory', { action: 'enact', observation: observation('shared-normal', 'shared-revision-1') });
      assert.equal(fs.readFileSync(effectPath, 'utf8'), 'effect\n');
      const disk = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'proactive-state.json'), 'utf8'));
      const records = disk.prospectiveMemory.operations.records.filter(r => r.identity.instanceId === operation.instanceId);
      assert.equal(records.length, 1); assert.equal(records[0].state, 'tool-completed'); assert.equal(records[0].attempts.length, 1);
      session.auth.contexts.revoke(session.auth.handle, 'restart'); await app.fiber.dispose();
      app = await start(overrides); session = setup();
      assert.equal((await session.call('shared_effect', {}, { operation })).completed, true);
      await session.call('prospective_memory', { action: 'form', proposal: form('revision-2') });
      const result = await session.call('prospective_memory', { action: 'enact', observation: observation('shared-prospective', 'shared-revision-2') });
      assert.equal(result.kind, 'issued');
      assert.equal((await session.call('shared_effect', {}, { operation: { ...operation, occurrence: 'revision-2' } })).completed, true);
      assert.equal(fs.readFileSync(effectPath, 'utf8'), 'effect\neffect\n');
      const restored = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'proactive-state.json'), 'utf8')).prospectiveMemory.operations.records
        .filter(r => r.identity.instanceId === operation.instanceId);
      assert.equal(restored.length, 2); assert.ok(restored.every(r => r.attempts.length === 1 && r.state === 'tool-completed'));
      session.auth.contexts.revoke(session.auth.handle, 'done');
    } finally { await app.fiber.dispose(); }
  });

  await check('plugin forwards the prospectiveMemory batch bound config', async () => {
    const customRoot = path.join(root, 'custom-batch-config');
    const custom = await start({
      experienceStorePath: path.join(customRoot, 'memory.json'),
      dataDir: path.join(customRoot, 'data'),
      autonomy: { prospectiveMemory: { maxEnactmentsPerObservation: 1 } },
    });
    try {
      const customTools = custom.context.get('schedulerTools');
      const customService = custom.context.get('scheduler');
      const customAuthority = authority(customTools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'prospective:issue']);
      const invokeCustom = (args) => runWithExecutionContext(customAuthority.handle, () => customTools.invoke('prospective_memory', args));
      try {
        const first = await invokeCustom({ action: 'form', proposal: proposal('custom batch first', 'custom-batch-cue') });
        const second = await invokeCustom({ action: 'form', proposal: proposal('custom batch second', 'custom-batch-cue') });
        const firstResult = await invokeCustom({ action: 'enact-all', observation: observation('custom-batch-cue-1', 'custom-batch-cue') });
        const secondResult = await invokeCustom({ action: 'enact-all', observation: observation('custom-batch-cue-2', 'custom-batch-cue') });
        assert.equal(firstResult.issued.length, 1);
        assert.equal(secondResult.issued.length, 1);
        assert.notEqual(firstResult.issued[0].intention.id, secondResult.issued[0].intention.id);
        assert.deepEqual(new Set([firstResult.issued[0].intention.id, secondResult.issued[0].intention.id]), new Set([first.id, second.id]));
        assert.equal(customService.prospectiveMemory.stats().liveProposals, 0);
      } finally {
        customAuthority.contexts.revoke(customAuthority.handle, 'verifier-complete');
      }
    } finally {
      await custom.fiber.dispose();
    }
  });

  await check('plugin auto-observes Sentinel signals without reserving and explicit enact still works', async () => {
    const autoRoot = path.join(root, 'auto-observe-config');
    const auto = await start({
      experienceStorePath: path.join(autoRoot, 'memory.json'),
      dataDir: path.join(autoRoot, 'data'),
      autonomy: { prospectiveMemory: { autoObserve: true, maxAutoObservationsPerBatch: 1 } },
    });
    try {
      const autoTools = auto.context.get('schedulerTools');
      const autoService = auto.context.get('scheduler');
      const autoAuthority = authority(autoTools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'service:mutate:sentinel', 'prospective:issue']);
      const invokeAuto = (args) => runWithExecutionContext(autoAuthority.handle, () => autoTools.invoke('prospective_memory', args));
      try {
        const formed = await invokeAuto({
          action: 'form',
          proposal: {
            objective: 'auto observed fixture',
            action: { kind: 'query_experience', parameters: { task_type: 'auto-fixture' } },
            condition: { kind: 'observation', source: 'auto-fixture', type: 'auto-cue', payloadEquals: { ready: true } },
            occurrence: 'ONCE',
            observation: { ...observation('auto-formation', 'formation'), source: 'auto-fixture' },
          },
        });
        const beforeEvidence = autoService.prospectiveMemory.stats().evidence;
        const signal = runWithExecutionContext(autoAuthority.handle, () => autoService.sentinel.ingest({
          id: 'auto-signal-1',
          type: 'auto-cue',
          description: 'automatic prospective cue',
          payload: { ready: true },
          source: 'auto-fixture',
        }));
        runWithExecutionContext(autoAuthority.handle, () => autoService.sentinel.flush('flush'));
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(autoService.prospectiveMemory.getStatus(formed.id), 'pending');
        assert.equal(autoService.prospectiveMemory.stats().liveProposals, 0);
        assert.ok(autoService.prospectiveMemory.stats().evidence > beforeEvidence);
        const enacted = await invokeAuto({
          action: 'enact',
          observation: {
            id: signal.id,
            source: signal.source,
            type: signal.type,
            payload: signal.payload,
            receivedAt: signal.receivedAt,
          },
        });
        assert.equal(enacted.kind, 'issued');
        assert.equal(enacted.intention.id, formed.id);
      } finally {
        autoAuthority.contexts.revoke(autoAuthority.handle, 'verifier-complete');
      }
    } finally {
      await auto.fiber.dispose();
    }
  });

  await check('automatic enactment executes only auto-authorized allowlisted intentions', async () => {
    const enactRoot = path.join(root, 'auto-enact-config');
    const enact = await start({
      experienceStorePath: path.join(enactRoot, 'memory.json'),
      dataDir: path.join(enactRoot, 'data'),
      autonomy: { prospectiveMemory: { autoObserve: true, autoEnact: true, autoEnactTools: ['query_experience'] } },
    });
    try {
      const enactTools = enact.context.get('schedulerTools');
      const enactService = enact.context.get('scheduler');
      const enactAuthority = authority(enactTools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'service:mutate:sentinel']);
      const invokeEnact = (args) => runWithExecutionContext(enactAuthority.handle, () => enactTools.invoke('prospective_memory', args));
      try {
        const manual = await invokeEnact({
          action: 'form',
          proposal: {
            objective: 'manual auto-enact fixture',
            action: { kind: 'query_experience', parameters: { task_type: 'manual-auto-fixture' } },
            condition: { kind: 'observation', source: 'auto-enact-fixture', type: 'cue', payloadEquals: { ready: true } },
            occurrence: 'ONCE',
            observation: { ...observation('manual-auto-formation', 'formation'), source: 'auto-enact-fixture' },
          },
        });
        const automatic = await invokeEnact({
          action: 'form',
          proposal: {
            objective: 'automatic auto-enact fixture',
            action: { kind: 'query_experience', parameters: { task_type: 'automatic-auto-fixture' }, automation: 'auto' },
            condition: { kind: 'observation', source: 'auto-enact-fixture', type: 'cue', payloadEquals: { ready: true } },
            occurrence: 'ONCE',
            observation: { ...observation('automatic-auto-formation', 'formation'), source: 'auto-enact-fixture' },
          },
        });
        const before = enactTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        runWithExecutionContext(enactAuthority.handle, () => enactService.sentinel.ingest({
          id: 'auto-enact-cue', type: 'cue', description: 'auto enact cue', payload: { ready: true }, source: 'auto-enact-fixture',
        }));
        runWithExecutionContext(enactAuthority.handle, () => enactService.sentinel.flush('flush'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(enactService.prospectiveMemory.getStatus(manual.id), 'pending');
        assert.equal(enactService.prospectiveMemory.getStatus(automatic.id), 'issued');
        const after = enactTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        assert.equal(after, before + 1);
      } finally {
        enactAuthority.contexts.revoke(enactAuthority.handle, 'verifier-complete');
      }
    } finally {
      await enact.fiber.dispose();
    }
  });

  await check('automatic enactment remains disabled by default', async () => {
    const defaultRoot = path.join(root, 'auto-enact-default-off');
    const defaultOff = await start({
      experienceStorePath: path.join(defaultRoot, 'memory.json'),
      dataDir: path.join(defaultRoot, 'data'),
      autonomy: { prospectiveMemory: { autoObserve: true, autoEnactTools: ['query_experience'] } },
    });
    try {
      const defaultTools = defaultOff.context.get('schedulerTools');
      const defaultService = defaultOff.context.get('scheduler');
      const defaultAuthority = authority(defaultTools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'service:mutate:sentinel']);
      const invokeDefault = (args) => runWithExecutionContext(defaultAuthority.handle, () => defaultTools.invoke('prospective_memory', args));
      try {
        const formed = await invokeDefault({
          action: 'form',
          proposal: {
            objective: 'default-off auto-enact fixture',
            action: { kind: 'query_experience', parameters: { task_type: 'default-off-auto-fixture' }, automation: 'auto' },
            condition: { kind: 'observation', source: 'auto-enact-default-fixture', type: 'cue', payloadEquals: { ready: true } },
            occurrence: 'ONCE',
            observation: { ...observation('default-off-auto-formation', 'formation'), source: 'auto-enact-default-fixture' },
          },
        });
        const before = defaultTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        runWithExecutionContext(defaultAuthority.handle, () => defaultService.sentinel.ingest({
          id: 'auto-enact-default-cue', type: 'cue', description: 'default off auto enact cue', payload: { ready: true }, source: 'auto-enact-default-fixture',
        }));
        runWithExecutionContext(defaultAuthority.handle, () => defaultService.sentinel.flush('flush'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(defaultService.prospectiveMemory.getStatus(formed.id), 'pending');
        const after = defaultTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        assert.equal(after, before);
      } finally {
        defaultAuthority.contexts.revoke(defaultAuthority.handle, 'verifier-complete');
      }
    } finally {
      await defaultOff.fiber.dispose();
    }
  });

  await check('automatic enactment issues only candidates admitted by the observation budget', async () => {
    const budgetRoot = path.join(root, 'auto-enact-candidate-budget');
    const budgeted = await start({
      experienceStorePath: path.join(budgetRoot, 'memory.json'),
      dataDir: path.join(budgetRoot, 'data'),
      autonomy: { prospectiveMemory: { autoObserve: true, autoEnact: true, autoEnactTools: ['query_experience'], autoObserveMaxCandidatesPerBatch: 1 } },
    });
    try {
      const budgetTools = budgeted.context.get('schedulerTools');
      const budgetService = budgeted.context.get('scheduler');
      const budgetAuthority = authority(budgetTools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'service:mutate:sentinel']);
      const invokeBudget = (args) => runWithExecutionContext(budgetAuthority.handle, () => budgetTools.invoke('prospective_memory', args));
      try {
        const first = await invokeBudget({
          action: 'form',
          proposal: {
            objective: 'budget auto-enact first',
            action: { kind: 'query_experience', parameters: { task_type: 'budget-auto-first' }, automation: 'auto' },
            condition: { kind: 'observation', source: 'auto-enact-budget-fixture', type: 'cue', payloadEquals: { ready: true } },
            occurrence: 'ONCE',
            observation: { ...observation('budget-auto-formation-first', 'formation'), source: 'auto-enact-budget-fixture' },
          },
        });
        const second = await invokeBudget({
          action: 'form',
          proposal: {
            objective: 'budget auto-enact second',
            action: { kind: 'query_experience', parameters: { task_type: 'budget-auto-second' }, automation: 'auto' },
            condition: { kind: 'observation', source: 'auto-enact-budget-fixture', type: 'cue', payloadEquals: { ready: true } },
            occurrence: 'ONCE',
            observation: { ...observation('budget-auto-formation-second', 'formation'), source: 'auto-enact-budget-fixture' },
          },
        });
        const before = budgetTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        runWithExecutionContext(budgetAuthority.handle, () => budgetService.sentinel.ingest({
          id: 'auto-enact-budget-cue', type: 'cue', description: 'budget auto enact cue', payload: { ready: true }, source: 'auto-enact-budget-fixture',
        }));
        runWithExecutionContext(budgetAuthority.handle, () => budgetService.sentinel.flush('flush'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        const statuses = [budgetService.prospectiveMemory.getStatus(first.id), budgetService.prospectiveMemory.getStatus(second.id)].sort();
        assert.deepEqual(statuses, ['issued', 'pending']);
        const after = budgetTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        assert.equal(after, before + 1);
      } finally {
        budgetAuthority.contexts.revoke(budgetAuthority.handle, 'verifier-complete');
      }
    } finally {
      await budgeted.fiber.dispose();
    }
  });

  await check('automatic enactment caps tool issuance attempts across one signal group', async () => {
    const capRoot = path.join(root, 'auto-enact-attempt-cap');
    const capped = await start({
      experienceStorePath: path.join(capRoot, 'memory.json'),
      dataDir: path.join(capRoot, 'data'),
      autonomy: {
        prospectiveMemory: {
          autoObserve: true,
          autoEnact: true,
          autoEnactTools: ['query_experience'],
          autoEnactMaxPerBatch: 1,
          maxEnactmentsPerObservation: 4,
        },
      },
    });
    try {
      const capTools = capped.context.get('schedulerTools');
      const capService = capped.context.get('scheduler');
      const capAuthority = authority(capTools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'service:mutate:sentinel']);
      const invokeCap = (args) => runWithExecutionContext(capAuthority.handle, () => capTools.invoke('prospective_memory', args));
      try {
        const formed = [];
        for (let index = 0; index < 2; index += 1) {
          formed.push(await invokeCap({
            action: 'form',
            proposal: {
              objective: `attempt-cap auto-enact ${index}`,
              action: { kind: 'query_experience', parameters: { task_type: `attempt-cap-${index}` }, automation: 'auto' },
              condition: { kind: 'observation', source: 'auto-enact-cap-fixture', type: 'cue', payloadEquals: { ready: true } },
              occurrence: 'ONCE',
              observation: { ...observation(`attempt-cap-formation-${index}`, 'formation'), source: 'auto-enact-cap-fixture' },
            },
          }));
        }
        const before = capTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        runWithExecutionContext(capAuthority.handle, () => capService.sentinel.ingest({
          id: 'auto-enact-cap-cue', type: 'cue', description: 'auto enact cap cue', payload: { ready: true }, source: 'auto-enact-cap-fixture',
        }));
        runWithExecutionContext(capAuthority.handle, () => capService.sentinel.flush('flush'));
        await new Promise((resolve) => setTimeout(resolve, 50));
        const statuses = formed.map((intention) => capService.prospectiveMemory.getStatus(intention.id)).sort();
        assert.deepEqual(statuses, ['issued', 'pending']);
        const after = capTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        assert.equal(after, before + 1);
      } finally {
        capAuthority.contexts.revoke(capAuthority.handle, 'verifier-complete');
      }
    } finally {
      await capped.fiber.dispose();
    }
  });

  await check('automatic enactment fails closed when the tool allowlist is empty', async () => {
    const deniedRoot = path.join(root, 'auto-enact-denied');
    const denied = await start({
      experienceStorePath: path.join(deniedRoot, 'memory.json'),
      dataDir: path.join(deniedRoot, 'data'),
      autonomy: { prospectiveMemory: { autoObserve: true, autoEnact: true, autoEnactTools: [] } },
    });
    try {
      const deniedTools = denied.context.get('schedulerTools');
      const deniedService = denied.context.get('scheduler');
      const deniedAuthority = authority(deniedTools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'service:mutate:sentinel']);
      const invokeDenied = (args) => runWithExecutionContext(deniedAuthority.handle, () => deniedTools.invoke('prospective_memory', args));
      try {
        const formed = await invokeDenied({
          action: 'form',
          proposal: {
            objective: 'denied auto-enact fixture',
            action: { kind: 'query_experience', parameters: { task_type: 'denied-auto-fixture' }, automation: 'auto' },
            condition: { kind: 'observation', source: 'auto-enact-denied-fixture', type: 'cue', payloadEquals: { ready: true } },
            occurrence: 'ONCE',
            observation: { ...observation('denied-auto-formation', 'formation'), source: 'auto-enact-denied-fixture' },
          },
        });
        const before = deniedTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        runWithExecutionContext(deniedAuthority.handle, () => deniedService.sentinel.ingest({
          id: 'auto-enact-denied-cue', type: 'cue', description: 'denied auto enact cue', payload: { ready: true }, source: 'auto-enact-denied-fixture',
        }));
        runWithExecutionContext(deniedAuthority.handle, () => deniedService.sentinel.flush('flush'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(deniedService.prospectiveMemory.getStatus(formed.id), 'pending');
        const after = deniedTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        assert.equal(after, before);
      } finally {
        deniedAuthority.contexts.revoke(deniedAuthority.handle, 'verifier-complete');
      }
    } finally {
      await denied.fiber.dispose();
    }
  });

  await check('automatic enactment respects the governor kill switch', async () => {
    const killRoot = path.join(root, 'auto-enact-kill-switch');
    const killed = await start({
      experienceStorePath: path.join(killRoot, 'memory.json'),
      dataDir: path.join(killRoot, 'data'),
      autonomy: { prospectiveMemory: { autoObserve: true, autoEnact: true, autoEnactTools: ['query_experience'] } },
    });
    try {
      const killTools = killed.context.get('schedulerTools');
      const killService = killed.context.get('scheduler');
      const killAuthority = authority(killTools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'service:mutate:sentinel', 'service:mutate:governor']);
      const invokeKill = (args) => runWithExecutionContext(killAuthority.handle, () => killTools.invoke('prospective_memory', args));
      let postKillAuthority;
      try {
        const formed = await invokeKill({
          action: 'form',
          proposal: {
            objective: 'kill-switch auto-enact fixture',
            action: { kind: 'query_experience', parameters: { task_type: 'kill-auto-fixture' }, automation: 'auto' },
            condition: { kind: 'observation', source: 'auto-enact-kill-fixture', type: 'cue', payloadEquals: { ready: true } },
            occurrence: 'ONCE',
            observation: { ...observation('kill-auto-formation', 'formation'), source: 'auto-enact-kill-fixture' },
          },
        });
        runWithExecutionContext(killAuthority.handle, () => killService.governor.engageKillSwitch());
        postKillAuthority = authority(killTools, ['tool:invoke:prospective_memory', 'service:mutate:prospectiveMemory', 'service:mutate:sentinel']);
        const before = killTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        runWithExecutionContext(postKillAuthority.handle, () => killService.sentinel.ingest({
          id: 'auto-enact-kill-cue', type: 'cue', description: 'kill auto enact cue', payload: { ready: true }, source: 'auto-enact-kill-fixture',
        }));
        runWithExecutionContext(postKillAuthority.handle, () => killService.sentinel.flush('flush'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(killService.prospectiveMemory.getStatus(formed.id), 'pending');
        const after = killTools.stats().tools.find((entry) => entry.name === 'query_experience')?.calls ?? 0;
        assert.equal(after, before);
      } finally {
        if (postKillAuthority) postKillAuthority.contexts.revoke(postKillAuthority.handle, 'verifier-complete');
        killAuthority.contexts.revoke(killAuthority.handle, 'verifier-complete');
      }
    } finally {
      await killed.fiber.dispose();
    }
  });

  const validSnapshot = fs.readFileSync(snapshotPath);
  await check('semantically corrupt snapshot prevents startup without rewriting evidence', async () => {
    const corruptSnapshot = JSON.parse(validSnapshot.toString('utf8'));
    const intention = corruptSnapshot.prospectiveMemory.intentions[0];
    assert.ok(intention);
    intention.status = 'not-a-status';
    const corruptBytes = Buffer.from(`${JSON.stringify(corruptSnapshot, null, 2)}\n`);
    fs.writeFileSync(snapshotPath, corruptBytes);
    const corrupt = new Context();
    corrupt.provide('tools', { register: () => () => undefined });
    const fiber = corrupt.plugin(pluginEntry, config());
    try {
      await assert.rejects(() => fiber.await());
      assert.deepEqual(fs.readFileSync(snapshotPath), corruptBytes);
    } finally {
      await fiber.dispose();
      await corrupt.fiber.dispose();
    }
  });

  await check('malformed snapshot prevents startup instead of partial restore', async () => {
    fs.writeFileSync(snapshotPath, '{"schemaVersion":"unsupported"}');
    const corrupt = new Context();
    corrupt.provide('tools', { register: () => () => undefined });
    const fiber = corrupt.plugin(pluginEntry, config());
    try {
      await assert.rejects(() => fiber.await());
    } finally {
      await fiber.dispose();
      await corrupt.fiber.dispose();
    }
  });
} finally {
  if (active) await active.fiber.dispose();
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(JSON.stringify({ passed, failed }));
if (failed > 0) process.exitCode = 1;
