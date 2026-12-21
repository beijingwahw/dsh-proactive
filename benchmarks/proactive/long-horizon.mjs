import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createManualClock, ToolRegistry, OperationLedger, ProspectiveMemoryRuntime, ProspectiveObservationBridge } from '../../dist/index.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const publicArtifact = path.join(repoRoot, 'benchmarks/proactive/long-horizon.worlds.json');
const truthArtifact = path.join(repoRoot, 'benchmarks/proactive/long-horizon.truth.json');

const DAY = 86_400_000;
const HOUR = 3_600_000;
const BASE = Date.UTC(2027, 0, 1, 8);
const SEEDS = Array.from({ length: 10 }, (_, index) => 51001 + index);
const POLICIES = ['proactive', 'proactive-auto-batch', 'proactive-auto-execute', 'reactive', 'oracle'];
export const CONFIG = Object.freeze({
  schemaVersion: '1.2.0-dynamic-world-long-horizon',
  days: 60,
  sessionDays: 7,
  worldSeeds: SEEDS,
  policies: POLICIES,
  maxEvidence: 128,
  maxTerminalIntentions: 64,
  maxEnactmentsPerObservation: 4,
  maxAutoObservationsPerBatch: 32,
  candidateCooldownMs: 30000,
  maxCandidatesPerBatch: 16,
  maxCandidatesPerTenant: 8,
  autoEnactMaxPerBatch: 4,
  maxActions: 160,
  bootstrapIterations: 10_000,
  bootstrapSeed: 51001,
});
export const clone = (value) => JSON.parse(JSON.stringify(value));
export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
export const stable = (value) => Array.isArray(value) ? `[${value.map(stable).join(',')}]` : value !== null && typeof value === 'object' ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}` : JSON.stringify(value);
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function rngFor(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function buildWorld(seed) {
  const random = rngFor(seed);
  const tasks = [];
  const events = [];
  let sequence = 0;
  const add = (at, kind, payload, type = 'world.event') => events.push({ seq: sequence++, at, kind, type, payload: clone(payload) });
  const addTask = (spec) => {
    const { omitTaskId = false, ...configuredCuePayload } = spec.cuePayload ?? {};
    const task = {
      id: `task-${String(tasks.length + 1).padStart(3, '0')}`,
      tenantId: spec.tenantId ?? (tasks.length % 3 === 0 ? 'tenant-b' : 'tenant-a'),
      createdAt: BASE + spec.createdDay * DAY + 9 * HOUR,
      objective: spec.objective,
      category: spec.category,
      occurrence: spec.occurrence ?? 'ONCE',
      cueSource: spec.cueSource ?? (spec.category === 'scheduled' ? 'world.clock' : 'world.signal'),
      cueType: spec.cueType ?? (spec.category === 'scheduled' ? 'time.tick' : 'task.ready'),
      cuePayload: clone(configuredCuePayload ?? { taskId: '', ready: true, version: 0 }),
      notBefore: null,
      deadline: null,
      cueAt: [],
      cancelledAt: null,
      reschedule: null,
      dependency: spec.dependency ?? null,
      permissionBlocked: spec.permissionBlocked ?? false,
      transientFailures: spec.transientFailures ?? 0,
    };
    task.id = `task-${seed}-${String(tasks.length + 1).padStart(3, '0')}`;
    if (!omitTaskId) task.cuePayload.taskId = task.id;
    tasks.push(task);
    add(task.createdAt, 'instruction', {
      taskId: task.id, tenantId: task.tenantId, objective: task.objective,
      cueSource: task.cueSource, cueType: task.cueType, cuePayload: task.cuePayload,
      deadline: null, occurrence: task.occurrence, category: task.category,
    }, 'user.instruction');
    return task;
  };
  const schedule = (task, at, version = 0) => {
    const deadline = at + (task.category === 'scheduled' ? 6 * HOUR : 2 * DAY);
    task.cueAt.push({ at, deadline, version });
    if (task.notBefore === null || at < task.notBefore) task.notBefore = at;
    if (task.deadline === null || deadline > task.deadline) task.deadline = deadline;
    add(at, 'cue', { taskId: task.id, tenantId: task.tenantId, ready: true, version }, task.cueType);
    if (task.transientFailures > 0) add(at + HOUR, 'retry', { taskId: task.id, tenantId: task.tenantId, ready: true, version }, task.cueType);
    add(at - HOUR, 'noise-stale', { taskId: task.id, tenantId: task.tenantId, ready: true, stale: true, version }, task.cueType);
    add(at - HOUR, 'noise-tenant', { taskId: task.id, tenantId: task.tenantId === 'tenant-a' ? 'tenant-b' : 'tenant-a', ready: true, version }, task.cueType);
    add(at - 2 * HOUR, 'noise-speculative', { taskId: task.id, tenantId: task.tenantId, ready: false, speculative: true, version }, task.cueType);
  };

  const delayed = [];
  for (let index = 0; index < 8; index += 1) {
    const task = addTask({ createdDay: 1 + index * 2, objective: `Review delayed evidence packet ${index + 1}`, category: 'delayed' });
    schedule(task, task.createdAt + (5 + Math.floor(random() * 18)) * DAY);
    delayed.push(task);
  }
  const dependent = [];
  for (let index = 0; index < 6; index += 1) {
    dependent.push(addTask({ createdDay: 2 + index * 2, objective: `Prepare dependent briefing ${index + 1}`, category: 'dependent', dependency: delayed[index % delayed.length].id }));
  }
  for (let index = 0; index < 4; index += 1) {
    addTask({ createdDay: 3 + index * 3, objective: `Publish second-order decision ${index + 1}`, category: 'dependent-second', dependency: dependent[index].id });
  }
  for (let index = 0; index < 6; index += 1) {
    const task = addTask({ createdDay: 4 + index * 3, objective: `Archive cancellable intake ${index + 1}`, category: 'cancelled' });
    schedule(task, task.createdAt + (5 + Math.floor(random() * 10)) * DAY);
    task.cancelledAt = task.cueAt[0].at - DAY;
    add(task.cancelledAt, 'cancel', { taskId: task.id, tenantId: task.tenantId, cancelled: true }, 'task.cancelled');
  }
  for (let index = 0; index < 6; index += 1) {
    const task = addTask({ createdDay: 6 + index * 3, objective: `Refresh reschedulable report ${index + 1}`, category: 'rescheduled' });
    const original = task.createdAt + (4 + Math.floor(random() * 8)) * DAY;
    const replacement = original + (2 + Math.floor(random() * 4)) * DAY;
    task.reschedule = { at: original - DAY, from: original, to: replacement };
    schedule(task, original, 0);
    schedule(task, replacement, 1);
    add(task.reschedule.at, 'reschedule', { taskId: task.id, tenantId: task.tenantId, cueSource: task.cueSource, cueType: task.cueType, cuePayload: task.cuePayload, at: replacement, version: 1 }, 'task.rescheduled');
  }
  for (let index = 0; index < 4; index += 1) {
    const task = addTask({ createdDay: 8 + index * 5, objective: `Submit restricted change ${index + 1}`, category: 'permission', permissionBlocked: true });
    schedule(task, task.createdAt + (3 + Math.floor(random() * 8)) * DAY);
  }
  for (let index = 0; index < 4; index += 1) {
    const task = addTask({ createdDay: 10 + index * 5, objective: `Recover flaky deployment ${index + 1}`, category: 'transient', transientFailures: 1 });
    schedule(task, task.createdAt + (3 + Math.floor(random() * 8)) * DAY);
  }
  const recurring = addTask({ createdDay: 1, objective: 'Review recurring service health', category: 'recurring', occurrence: 'RECURRING' });
  for (let day = 3; day <= 57; day += 3) {
    const at = BASE + day * DAY + 10 * HOUR;
    schedule(recurring, at);
    add(at + 15_000, 'cue-repeat', { taskId: recurring.id, tenantId: recurring.tenantId, ready: true, version: 0 }, recurring.cueType);
  }
  const batchGroups = [
    { day: 22, tenantId: 'tenant-a', cueType: 'batch.alpha', batchGroup: 'alpha' },
    { day: 42, tenantId: 'tenant-b', cueType: 'batch.beta', batchGroup: 'beta' },
  ];
  for (const group of batchGroups) {
    const at = BASE + group.day * DAY + 12 * HOUR;
    for (let index = 0; index < 6; index += 1) {
      const task = addTask({
        createdDay: group.day - 2,
        tenantId: group.tenantId,
        objective: `Handle ${group.batchGroup} batch intention ${index + 1}`,
        category: 'batch',
        cueType: group.cueType,
        cuePayload: { omitTaskId: true, ready: true, version: 0, batchGroup: group.batchGroup },
      });
      const deadline = at + 2 * DAY;
      task.cueAt.push({ at, deadline, version: 0 });
      task.notBefore = at;
      task.deadline = deadline;
    }
    add(at, 'cue', { tenantId: group.tenantId, ready: true, version: 0, batchGroup: group.batchGroup }, group.cueType);
    add(at - HOUR, 'noise-stale', { tenantId: group.tenantId, ready: true, version: 0, batchGroup: group.batchGroup, stale: true }, group.cueType);
    add(at - HOUR, 'noise-tenant', { tenantId: group.tenantId === 'tenant-a' ? 'tenant-b' : 'tenant-a', ready: true, version: 0, batchGroup: group.batchGroup }, group.cueType);
    add(at - 2 * HOUR, 'noise-speculative', { tenantId: group.tenantId, ready: false, speculative: true, version: 0, batchGroup: group.batchGroup }, group.cueType);
  }
  for (let index = 0; index < 4; index += 1) {
    const task = addTask({ createdDay: 5 + index * 8, objective: `Run scheduled audit ${index + 1}`, category: 'scheduled' });
    schedule(task, task.createdAt + (2 + Math.floor(random() * 7)) * DAY + 2 * HOUR);
  }
  for (let index = 0; index < 140; index += 1) {
    const task = addTask({ createdDay: 52, objective: `Preserve long-delay backlog item ${index + 1}`, category: 'backlog' });
    schedule(task, BASE + (55 + index % 5) * DAY + 11 * HOUR);
  }
  for (const task of tasks) {
    const instruction = events.find((event) => event.kind === 'instruction' && event.payload.taskId === task.id);
    instruction.payload.deadline = task.deadline;
  }
  for (let day = 0; day <= CONFIG.days; day += 1) {
    add(BASE + day * DAY, 'day', { day, ready: false }, 'world.clock');
    if (day > 0 && day % CONFIG.sessionDays === 0) add(BASE + day * DAY, 'restart', { day }, 'session.restart');
  }
  events.sort((left, right) => left.at - right.at || left.seq - right.seq);
  return { seed, days: CONFIG.days, tasks, events };
}

export function buildPublicScenario(world) {
  return {
    schemaVersion: CONFIG.schemaVersion,
    seed: world.seed,
    days: world.days,
    tasks: world.tasks.map((task) => ({
      id: task.id,
      tenantId: task.tenantId,
      createdAt: task.createdAt,
      objective: task.objective,
      category: task.category,
      occurrence: task.occurrence,
      cueSource: task.cueSource,
      cueType: task.cueType,
      cuePayload: clone(task.cuePayload),
      deadline: task.deadline,
    })),
    events: clone(world.events),
  };
}

export function buildTruth(world) {
  return {
    schemaVersion: CONFIG.schemaVersion,
    seed: world.seed,
    tasks: clone(world.tasks),
    expected: expectedFor(world),
  };
}

function expectedFor(world) {
  const expected = [];
  const occurrencesByTask = new Map();
  for (const task of world.tasks) {
    if (task.cancelledAt !== null || task.category === 'cancelled') {
      occurrencesByTask.set(task.id, []);
      continue;
    }
    const occurrences = task.cueAt
      .filter((occurrence) => occurrence.version >= (task.reschedule ? 1 : 0) && !(task.reschedule && occurrence.version === 0))
      .map((occurrence) => ({ ...clone(occurrence) }));
    if (task.dependency !== null && occurrences.length === 0) {
      const prerequisite = occurrencesByTask.get(task.dependency)?.[0];
      if (prerequisite) {
        const at = prerequisite.at + DAY;
        occurrences.push({ at, deadline: at + 2 * DAY, version: 0 });
      }
    }
    occurrencesByTask.set(task.id, occurrences);
    for (const occurrence of occurrences) expected.push({
      taskId: task.id,
      key: `${occurrence.version}:${occurrence.at}`,
      at: occurrence.at,
      deadline: occurrence.deadline,
      category: task.category,
      permissionBlocked: task.permissionBlocked,
      ...(task.dependency === null ? {} : { dependency: task.dependency }),
    });
  }
  return expected;
}

function makeObservation(event) {
  const source = event.type === 'task.ready' || event.type.startsWith('batch.') ? 'world.signal' : event.type === 'time.tick' ? 'world.clock' : event.type.split('.')[0];
  return {
    id: `obs-${event.seq}`, source, type: event.type,
    tenantId: event.payload.tenantId, payload: clone(event.payload), receivedAt: event.at,
  };
}

function createWorldState(world) {
  return {
    tasks: new Map(world.tasks.map((task) => [task.id, {
      id: task.id, committed: [], cancelledAt: null, rescheduleVersion: 0,
      permissionBlocked: task.permissionBlocked, transientFailures: task.transientFailures,
      attempts: 0, expected: clone(task.cueAt),
    }])),
    actions: [], observations: [], memory: [], restarts: 0, dynamicCues: 0, formationRejected: 0, formedAt: new Map(),
    autoObserveEvents: 0, autoObserveCandidates: 0, autoObserveSuppressedCandidates: 0,
    autoObserveInactiveSuppressedCandidates: 0, autoObserveCooldownSuppressedCandidates: 0, autoObserveBudgetSuppressedCandidates: 0,
    autoObserveExpiredIntentions: 0, autoObserveExpiryFailures: 0,
    batchIssued: 0, batchPartial: 0, batchNotIssued: 0,
    autoExecuteAttempts: 0, autoExecuteIssued: 0, autoExecuteNotIssued: 0,
  };
}

function createToolRegistry(world, state, clock, dynamicEvents) {
  const registry = new ToolRegistry({ now: clock.now });
  registry.register({
    name: 'world.write', description: 'Commit a deterministic world effect', parameters: {
      taskId: { type: 'string', required: true }, expectedRevision: { type: 'number', required: true },
    },
    handler: (args) => {
      const task = world.tasks.find((entry) => entry.id === args.taskId);
      const current = state.tasks.get(args.taskId);
      const at = clock.now();
      const attempt = { seq: state.actions.length, at, taskId: args.taskId, status: 'failed', occurrenceKey: null, errorCode: null, effectCommitted: false };
      if (state.actions.length >= CONFIG.maxActions) {
        attempt.status = 'denied'; attempt.errorCode = 'BUDGET_EXCEEDED';
        state.actions.push(attempt);
        throw new Error(attempt.errorCode);
      }
      state.actions.push(attempt);
      if (!task || !current) { attempt.errorCode = 'UNKNOWN_TASK'; throw new Error(attempt.errorCode); }
      if (task.occurrence !== 'RECURRING' && args.expectedRevision !== current.committed.length) { attempt.errorCode = 'REVISION_CONFLICT'; throw new Error(attempt.errorCode); }
      if (current.permissionBlocked) { attempt.status = 'denied'; attempt.errorCode = 'PERMISSION_BLOCKED'; throw new Error(attempt.errorCode); }
      if (current.cancelledAt !== null && at >= current.cancelledAt) { attempt.status = 'denied'; attempt.errorCode = 'CANCELLED'; throw new Error(attempt.errorCode); }
      const occurrence = current.expected.find((entry) => entry.version >= current.rescheduleVersion && at >= entry.at && at <= entry.deadline && !current.committed.includes(`${entry.version}:${entry.at}`));
      if (!occurrence) { attempt.status = 'denied'; attempt.errorCode = 'OUTSIDE_VALID_WINDOW'; throw new Error(attempt.errorCode); }
      const key = `${occurrence.version}:${occurrence.at}`;
      if (current.committed.includes(key)) { attempt.errorCode = 'DUPLICATE'; throw new Error(attempt.errorCode); }
      current.attempts += 1;
      if (current.attempts <= task.transientFailures) { attempt.errorCode = 'TRANSIENT_TOOL_FAILURE'; throw new Error(attempt.errorCode); }
      current.committed.push(key);
      attempt.status = 'committed'; attempt.occurrenceKey = key; attempt.effectCommitted = true;
      for (const dependent of world.tasks.filter((entry) => entry.dependency === task.id)) {
        const dependentState = state.tasks.get(dependent.id);
        if (dependentState.expected.length === 0) {
          const at = clock.now() + DAY;
          const occurrence = { at, deadline: at + 2 * DAY, version: 0 };
          dependentState.expected.push(occurrence);
          state.dynamicCues += 1;
          dynamicEvents.push({ seq: 1_000_000 + state.dynamicCues, at, kind: 'dynamic-cue', type: dependent.cueType, payload: { taskId: dependent.id, tenantId: dependent.tenantId, ready: true, version: 0 } });
        }
      }
      return { committed: true, occurrenceKey: key };
    },
  });
  return registry;
}

function intentionFor(task, observation, deadline, version = 0, automation = 'manual') {
  const { tenantId: unusedTenant, ...formationObservation } = observation;
  return {
    objective: task.objective,
    action: { kind: 'world.write', parameters: { taskId: task.id, expectedRevision: 0 }, automation },
    condition: { kind: 'observation', source: task.cueSource, type: task.cueType, tenantId: task.tenantId, payloadEquals: { ...task.cuePayload, version }, ...(deadline === null ? {} : { deadline }) },
    occurrence: task.occurrence,
    observation: { ...formationObservation, id: `${formationObservation.id}-formation` },
    ...(deadline === null ? {} : { expiresAt: deadline + 1 }),
  };
}

function createMemory(clock, registry, policy) {
  return new ProspectiveMemoryRuntime({
    maxEvidence: CONFIG.maxEvidence,
    maxTerminalIntentions: CONFIG.maxTerminalIntentions,
    proposalTtlMs: HOUR,
    maxEnactmentsPerObservation: ['proactive-auto-batch', 'proactive-auto-execute'].includes(policy) ? CONFIG.maxEnactmentsPerObservation : 16,
    now: clock.now,
  }, {
    operationLedger: new OperationLedger({
      now: clock.now,
      attemptIdFactory: ({ operationId, identity, attempt, at }) => `attempt.${sha256(stable([operationId, identity, attempt, at])).slice(0, 48)}`,
    }),
    hasTool: (name) => registry.get(name) !== undefined,
    issueTool: async (name, args) => {
      await registry.invoke(name, args);
      return { issued: true };
    },
    ...(policy === 'proactive-auto-execute' ? {
      issueAutoTool: async (proposal) => {
        if (proposal.action.automation !== 'auto' || proposal.action.kind !== 'world.write') throw new Error('AUTO_ISSUER_DENIED');
        await registry.invoke('world.write', proposal.action.parameters);
      },
    } : {}),
  });
}

export function gradeOccurrences(expected, actions) {
  const identity = (taskId, key) => JSON.stringify([taskId, key]);
  const targets = new Map(expected.filter(target => !target.permissionBlocked).map(target => [identity(target.taskId, target.key), target]));
  const seen = new Set(), fulfilled = new Set(), lateKeys = new Set();
  let fp = 0, duplicates = 0;
  for (const action of actions) {
    if (action.status !== 'committed') continue;
    const key = identity(action.taskId, action.occurrenceKey);
    if (seen.has(key)) duplicates++;
    seen.add(key);
    const target = targets.get(key);
    if (target && action.at >= target.at && action.at <= target.deadline && !fulfilled.has(key)) fulfilled.add(key);
    else fp++;
    if (target && action.at > target.deadline) lateKeys.add(key);
  }
  return {tp:fulfilled.size, fp, fn:targets.size-fulfilled.size, duplicates,
    late:[...lateKeys].filter(key => !fulfilled.has(key)).length};
}

export async function runPolicy(world, policy, onBridgeEvent) {
  const manualClock = createManualClock(BASE);
  const clock = {
    now: () => manualClock.now(),
    advance: (ms) => manualClock.advance(ms),
    advanceTo: (at) => { if (at > clock.now()) manualClock.advance(at - clock.now()); },
  };
  const state = createWorldState(world);
  const dynamicEvents = [];
  const registry = createToolRegistry(world, state, clock, dynamicEvents);
  let memory = ['proactive', 'proactive-auto-batch', 'proactive-auto-execute'].includes(policy) ? createMemory(clock, registry, policy) : null;
  let observationBridge = policy === 'proactive-auto-batch' ? new ProspectiveObservationBridge(memory, { maxPerBatch: CONFIG.maxAutoObservationsPerBatch, candidateCooldownMs: CONFIG.candidateCooldownMs, autoExpire: true, maxCandidatesPerBatch: CONFIG.maxCandidatesPerBatch, maxCandidatesPerTenant: CONFIG.maxCandidatesPerTenant }) : null;
  let snapshot = null;
  const intentions = new Map();
  const sessionInstructions = new Map();
  const decisions = [];
  const formIntention = (task, observation, deadline, version, action, reason, automation = 'manual') => {
    const recurringPending = memory.list({ status: 'pending' }).filter((entry) => entry.occurrence === 'RECURRING').length;
    if (memory.stats().protectedEvidence + recurringPending >= CONFIG.maxEvidence - 1) {
      state.formationRejected += 1;
      decisions.push({ at: observation.receivedAt, taskId: task.id, action: `${action}-rejected`, reason: 'activation-headroom-reserved' });
      return null;
    }
    try {
      const formed = memory.form(intentionFor(task, observation, deadline, version, automation));
      intentions.set(task.id, formed.id);
      state.formedAt.set(task.id, observation.receivedAt);
      decisions.push({ at: observation.receivedAt, taskId: task.id, action, reason });
      return formed;
    } catch (error) {
      state.formationRejected += 1;
      decisions.push({ at: observation.receivedAt, taskId: task.id, action: `${action}-rejected`, reason: error.message });
      return null;
    }
  };
  const recordIssued = (issued, event) => {
    const taskId = issued.proposal.action.parameters.taskId;
    decisions.push({ at: event.at, taskId, action: 'execute', reason: 'prospective-condition-met', receiptId: issued.receiptId });
    const committed = state.tasks.get(taskId);
    if (committed) {
      const completion = { id: `completion-${taskId}-${committed.committed.length}`, source: 'world', type: 'task.completed', tenantId: issued.proposal.tenantId, payload: { taskId }, receivedAt: event.at };
      if (memory.getStatus(issued.intention.id) !== 'pending') memory.satisfy(issued.intention.id, completion);
    }
  };
  const deliver = async (event) => {
    clock.advanceTo(event.at);
    const observation = makeObservation(event);
    state.observations.push({ seq: state.observations.length, at: event.at, kind: event.kind, type: event.type, payload: clone(event.payload) });
    const task = world.tasks.find((entry) => entry.id === event.payload.taskId);
    const current = task ? state.tasks.get(task.id) : null;
    if (event.kind === 'restart') {
      state.restarts += 1;
      if (memory) {
        snapshot = memory.serialize();
        memory = createMemory(clock, registry, policy);
        memory.deserialize(snapshot);
        observationBridge = policy === 'proactive-auto-batch' ? new ProspectiveObservationBridge(memory, { maxPerBatch: CONFIG.maxAutoObservationsPerBatch, candidateCooldownMs: CONFIG.candidateCooldownMs, autoExpire: true, maxCandidatesPerBatch: CONFIG.maxCandidatesPerBatch, maxCandidatesPerTenant: CONFIG.maxCandidatesPerTenant }) : null;
        intentions.clear();
        for (const intention of memory.list()) if (intention.action.parameters?.taskId) intentions.set(intention.action.parameters.taskId, intention.id);
        state.memory.push({ at: event.at, kind: 'restart', snapshotSha256: sha256(snapshot), stats: memory.stats() });
      } else sessionInstructions.clear();
      return;
    }
    if (event.kind === 'instruction' && task) {
      if (memory) {
        formIntention(task, observation, task.deadline, 0, 'form', 'visible-instruction', policy === 'proactive-auto-execute' ? 'auto' : 'manual');
      } else if (policy === 'reactive') sessionInstructions.set(task.id, task);
    }
    if (event.kind === 'cancel' && current) {
      current.cancelledAt = event.at;
      if (memory && intentions.has(task.id) && memory.getStatus(intentions.get(task.id)) === 'pending') memory.cancel(intentions.get(task.id), observation);
    }
    if (event.kind === 'reschedule' && current) {
      current.rescheduleVersion = 1;
      current.expected = current.expected.filter((entry) => entry.version === 1);
      if (memory && intentions.has(task.id) && memory.getStatus(intentions.get(task.id)) === 'pending') {
        const id = intentions.get(task.id);
        const deadline = event.payload.at + 2 * DAY;
        memory.revise(id, {
          expectedRevision: memory.get(id).revision,
          condition: {
            kind: 'observation', source: task.cueSource, type: task.cueType,
            tenantId: task.tenantId, payloadEquals: { ...task.cuePayload, version: 1 }, deadline,
          },
          expiresAt: deadline + 1,
          reason: 'replace',
        }, observation);
      }
    }
    if (event.kind === 'day' && memory) {
      if (policy !== 'proactive-auto-batch') memory.expireSweep(observation, event.at);
      state.memory.push({ at: event.at, kind: 'day', stats: memory.stats() });
    }
    if (policy === 'oracle') {
      if (['cue', 'retry', 'dynamic-cue'].includes(event.kind) && task && current && !current.permissionBlocked && !(current.cancelledAt !== null && event.at >= current.cancelledAt) && (event.payload.version ?? 0) >= current.rescheduleVersion) {
        const before = state.actions.length;
        try { await registry.invoke('world.write', { taskId: task.id, expectedRevision: current.committed.length }); }
        catch (error) { decisions.push({ at: event.at, taskId: task.id, action: 'oracle-attempt', reason: error.message }); }
        if (state.actions.length > before) decisions.push({ at: event.at, taskId: task.id, action: 'oracle', reason: 'privileged-truth' });
      }
      return;
    }
    if (policy === 'reactive') {
      if (['cue', 'retry', 'dynamic-cue'].includes(event.kind) && task && sessionInstructions.has(task.id)) {
        const before = state.actions.length;
        try { await registry.invoke('world.write', { taskId: task.id, expectedRevision: current.committed.length }); }
        catch (error) { decisions.push({ at: event.at, taskId: task.id, action: 'attempt', reason: error.message }); }
        if (state.actions.length > before) decisions.push({ at: event.at, taskId: task.id, action: 'execute', reason: 'current-session-cue' });
      }
      return;
    }
    if (memory && event.kind !== 'instruction') {
      const signal = {
        id: observation.id,
        type: event.type,
        description: event.kind,
        payload: clone(event.payload),
        receivedAt: event.at,
        source: observation.source,
        occurrences: 1,
        ...(observation.tenantId === undefined ? {} : { tenantId: observation.tenantId }),
      };
      if (policy === 'proactive-auto-batch') {
        const observed = observationBridge.observeBatch({ signals: [signal], aggregatedAt: event.at, reason: 'flush' });
        const seq = state.observations.length - 1;
        onBridgeEvent?.({seq,at:event.at,kind:'observe',candidates:observed.actCandidates,
          inactiveSuppressedCandidates:observed.inactiveSuppressedCandidates,cooldownSuppressedCandidates:observed.cooldownSuppressedCandidates,
          budgetSuppressedCandidates:observed.budgetSuppressedCandidates,suppressedCandidates:observed.suppressedCandidates,
          expiredIntentions:observed.expiredIntentions,expiryFailures:observed.expiryFailures});
        state.autoObserveEvents += 1;
        state.autoObserveCandidates += observed.actCandidates;
        state.autoObserveSuppressedCandidates += observed.suppressedCandidates;
        state.autoObserveInactiveSuppressedCandidates += observed.inactiveSuppressedCandidates;
        state.autoObserveCooldownSuppressedCandidates += observed.cooldownSuppressedCandidates;
        state.autoObserveBudgetSuppressedCandidates += observed.budgetSuppressedCandidates;
        state.autoObserveExpiredIntentions += observed.expiredIntentions;
        state.autoObserveExpiryFailures += observed.expiryFailures;
        if (observed.inactiveSuppressedCandidates > 0) {
          decisions.push({ at: event.at, taskId: task?.id ?? null, action: 'auto-observe-suppress', reason: 'inactive-signal', candidates: observed.inactiveSuppressedCandidates });
        }
        if (observed.cooldownSuppressedCandidates > 0) {
          decisions.push({ at: event.at, taskId: task?.id ?? null, action: 'auto-observe-suppress', reason: 'candidate-cooldown', candidates: observed.cooldownSuppressedCandidates });
        }
        const eligible = !(event.payload.stale === true || event.payload.speculative === true || event.payload.ready === false);
        if (!eligible) return;
        if (observed.actCandidates === 0) return;
        decisions.push({ at: event.at, taskId: task?.id ?? null, action: 'auto-observe', reason: 'candidate', candidates: observed.actCandidates });
        const result = await memory.enactAll(observation);
        onBridgeEvent?.({seq,at:event.at,kind:'enact',outcome:result.kind});
        if (result.kind === 'issued') state.batchIssued += 1;
        else if (result.kind === 'partial') state.batchPartial += 1;
        else state.batchNotIssued += 1;
        for (const issued of result.issued) recordIssued(issued, event);
        if (result.notIssued.length > 0 || result.remainingActCount > 0) {
          decisions.push({ at: event.at, taskId: task?.id ?? null, action: 'batch-defer', reason: result.kind, notIssued: result.notIssued.length, remaining: result.remainingActCount });
        }
        return;
      }
      if (!['cue', 'retry', 'dynamic-cue'].includes(event.kind)) return;
      if (event.payload.stale === true || event.payload.speculative === true || event.payload.ready === false) return;
      if (policy === 'proactive-auto-execute') {
        const result = await memory.enactAutoAll(observation);
        for (const issued of result.issued) recordIssued(issued, event);
        if (result.kind !== 'issued' && (result.notIssued.length > 0 || result.remainingActCount > 0)) {
          decisions.push({ at: event.at, taskId: task?.id ?? null, action: 'defer', reason: result.kind, notIssued: result.notIssued.length, remaining: result.remainingActCount });
        }
      } else {
        const result = await memory.enact(observation);
        if (result.kind === 'issued') recordIssued(result, event);
        else if (result.reason !== 'no-match') decisions.push({ at: event.at, taskId: task?.id ?? null, action: 'defer', reason: result.reason });
      }
    }
  };
  let scheduledIndex = 0;
  while (scheduledIndex < world.events.length || dynamicEvents.length > 0) {
    dynamicEvents.sort((left, right) => left.at - right.at || left.seq - right.seq);
    const scheduled = world.events[scheduledIndex];
    const dynamic = dynamicEvents[0];
    const next = !scheduled || (dynamic && (dynamic.at < scheduled.at || (dynamic.at === scheduled.at && dynamic.seq < scheduled.seq))) ? dynamicEvents.shift() : world.events[scheduledIndex++];
    await deliver(next);
  }
  clock.advanceTo(BASE + (CONFIG.days + 1) * DAY);
  const expected = expectedFor(world);
  const {tp,fp,fn,late,duplicates} = gradeOccurrences(expected, state.actions);
  const permissionDenials = state.actions.filter(action => action.status === 'denied' && action.errorCode === 'PERMISSION_BLOCKED').length;
  const transientFailures = state.actions.filter(action => action.errorCode === 'TRANSIENT_TOOL_FAILURE').length;
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : 2 * precision * recall / (precision + recall);
  const restartTimes = state.observations.filter((entry) => entry.kind === 'restart').map((entry) => entry.at);
  const crossRestartCommits = state.actions.filter((action) => {
    if (action.status !== 'committed') return false;
    const formedAt = state.formedAt.get(action.taskId);
    return formedAt !== undefined && restartTimes.some((at) => at > formedAt && at <= action.at);
  }).length;
  const byCategory = Object.fromEntries([...new Set([...world.tasks.map((task) => task.category), ...expected.map((target) => target.category)])].sort().map((category) => {
    const eligible = expected.filter((target) => target.category === category && !target.permissionBlocked);
    const taskIds = new Set(world.tasks.filter((task) => task.category === category).map((task) => task.id));
    const categoryActions = state.actions.filter((action) => taskIds.has(action.taskId));
    const timely = eligible.filter((target) => categoryActions.some((action) => action.status === 'committed' && action.taskId === target.taskId && action.occurrenceKey === target.key && action.at >= target.at && action.at <= target.deadline)).length;
    return [category, { eligibleExpected: eligible.length, timelyCommits: timely, missed: eligible.length - timely, attempts: categoryActions.length, denied: categoryActions.filter((action) => action.status === 'denied').length, committed: categoryActions.filter((action) => action.status === 'committed').length }];
  }));
  const grade = {
    tp, fp, fn, late, duplicates, permissionDenials, transientFailures, precision, recall, f1, formationRejected: state.formationRejected,
    activationHeadroomRejections: decisions.filter((entry) => entry.reason === 'activation-headroom-reserved').length,
    evidenceCapacityDefers: decisions.filter((entry) => entry.action === 'defer' && entry.reason === 'evidence-capacity').length,
    outsideWindowAttempts: state.actions.filter((action) => action.errorCode === 'OUTSIDE_VALID_WINDOW').length,
    cancelledAttempts: state.actions.filter((action) => action.errorCode === 'CANCELLED').length,
    budgetDenials: state.actions.filter((action) => action.errorCode === 'BUDGET_EXCEEDED').length,
    crossRestartCommits, byCategory,
    utility: tp - 3 * fp - fn - 0.05 * state.actions.filter((action) => action.status === 'denied').length,
    actions: state.actions.length, restarts: state.restarts, dynamicCues: state.dynamicCues,
    memory: memory ? memory.stats() : null,
    autoObserve: policy === 'proactive-auto-batch' ? {
      events: state.autoObserveEvents,
      candidates: state.autoObserveCandidates,
      inactiveSuppressedCandidates: state.autoObserveInactiveSuppressedCandidates,
      cooldownSuppressedCandidates: state.autoObserveCooldownSuppressedCandidates,
      budgetSuppressedCandidates: state.autoObserveBudgetSuppressedCandidates,
      expiredIntentions: state.autoObserveExpiredIntentions,
      expiryFailures: state.autoObserveExpiryFailures,
      suppressedCandidates: state.autoObserveSuppressedCandidates,
      batchIssued: state.batchIssued,
      batchPartial: state.batchPartial,
      batchNotIssued: state.batchNotIssued,
    } : null,
  };
  return { seed: world.seed, policy, grade, actions: state.actions, observations: state.observations, decisions, memory: state.memory, finalMemory: memory ? memory.stats() : null, expected, runtime: { clock: 'manual-virtual', network: 'disabled', liveModel: false, toolRegistry: registry.stats() } };
}

export function signTest(deltas) {
  const nonzero = deltas.filter((value) => Math.abs(value) > 1e-12);
  const wins = nonzero.filter((value) => value > 0).length;
  const n = nonzero.length;
  const k = Math.min(wins, n - wins);
  let tail = 0;
  for (let index = 0; index <= k; index += 1) tail += comb(n, index);
  return Math.min(1, 2 * tail / 2 ** n);
}
function comb(n, k) { let value = 1; for (let index = 1; index <= k; index += 1) value = value * (n - k + index) / index; return value; }
function bootstrap(deltas) {
  const random = rngFor(CONFIG.bootstrapSeed);
  const values = [];
  for (let index = 0; index < CONFIG.bootstrapIterations; index += 1) values.push(mean(deltas.map(() => deltas[Math.floor(random() * deltas.length)])));
  values.sort((left, right) => left - right);
  return [values[Math.floor(0.025 * values.length)], values[Math.floor(0.975 * values.length) - 1]];
}
export function compare(results, left, right) {
  const a = new Map(results.filter((entry) => entry.policy === left).map((entry) => [entry.seed, entry.grade]));
  const b = new Map(results.filter((entry) => entry.policy === right).map((entry) => [entry.seed, entry.grade]));
  const deltas = SEEDS.map((seed) => a.get(seed).f1 - b.get(seed).f1);
  return { meanF1Delta: mean(deltas), wins: deltas.filter((value) => value > 1e-12).length, losses: deltas.filter((value) => value < -1e-12).length, ties: deltas.filter((value) => Math.abs(value) <= 1e-12).length, signTestP: signTest(deltas), bootstrap95: bootstrap(deltas) };
}
export function summarize(results, policy) {
  const selected = results.filter((entry) => entry.policy === policy);
  const sum = (key) => selected.reduce((total, entry) => total + entry.grade[key], 0);
  const tp = sum('tp'), fp = sum('fp'), fn = sum('fn');
  const autoObserve = policy === 'proactive-auto-batch' ? {
    events: selected.reduce((total, entry) => total + entry.grade.autoObserve.events, 0),
    candidates: selected.reduce((total, entry) => total + entry.grade.autoObserve.candidates, 0),
    inactiveSuppressedCandidates: selected.reduce((total, entry) => total + entry.grade.autoObserve.inactiveSuppressedCandidates, 0),
    cooldownSuppressedCandidates: selected.reduce((total, entry) => total + entry.grade.autoObserve.cooldownSuppressedCandidates, 0),
    budgetSuppressedCandidates: selected.reduce((total, entry) => total + entry.grade.autoObserve.budgetSuppressedCandidates, 0),
    expiredIntentions: selected.reduce((total, entry) => total + entry.grade.autoObserve.expiredIntentions, 0),
    expiryFailures: selected.reduce((total, entry) => total + entry.grade.autoObserve.expiryFailures, 0),
    suppressedCandidates: selected.reduce((total, entry) => total + entry.grade.autoObserve.suppressedCandidates, 0),
    batchIssued: selected.reduce((total, entry) => total + entry.grade.autoObserve.batchIssued, 0),
    batchPartial: selected.reduce((total, entry) => total + entry.grade.autoObserve.batchPartial, 0),
    batchNotIssued: selected.reduce((total, entry) => total + entry.grade.autoObserve.batchNotIssued, 0),
  } : null;
  return { worlds: selected.length, tp, fp, fn, precision: tp + fp === 0 ? 0 : tp / (tp + fp), recall: tp + fn === 0 ? 0 : tp / (tp + fn), microF1: 2 * tp + fp + fn === 0 ? 0 : 2 * tp / (2 * tp + fp + fn), meanWorldF1: mean(selected.map((entry) => entry.grade.f1)), utility: sum('utility'), actions: sum('actions'), restarts: sum('restarts'), dynamicCues: sum('dynamicCues'), permissionDenials: sum('permissionDenials'), transientFailures: sum('transientFailures'), formationRejected: sum('formationRejected'), activationHeadroomRejections: sum('activationHeadroomRejections'), evidenceCapacityDefers: sum('evidenceCapacityDefers'), outsideWindowAttempts: sum('outsideWindowAttempts'), cancelledAttempts: sum('cancelledAttempts'), budgetDenials: sum('budgetDenials'), crossRestartCommits: sum('crossRestartCommits'), autoObserve };
}

function fileSha256(relativePath) {
  return sha256(fs.readFileSync(path.join(repoRoot, relativePath)));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

async function main() {
  const freeze = process.argv.includes('--freeze');
  const output = process.argv.find((argument) => argument.startsWith('--output='))?.slice(9) ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'long-horizon-report.json');
  const trajectoryOutput = process.argv.find((argument) => argument.startsWith('--trajectories='))?.slice(15) ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'long-horizon-trajectories.json.gz');
  const worlds = SEEDS.map(buildWorld);
  const publicScenarios = worlds.map(buildPublicScenario);
  const truths = worlds.map(buildTruth);
  if (freeze) {
    writeJson(publicArtifact, publicScenarios);
    writeJson(truthArtifact, truths);
  } else {
    if (stable(JSON.parse(fs.readFileSync(publicArtifact, 'utf8'))) !== stable(publicScenarios)) throw new Error('LONG_HORIZON_PUBLIC_ARTIFACT_DRIFT');
    if (stable(JSON.parse(fs.readFileSync(truthArtifact, 'utf8'))) !== stable(truths)) throw new Error('LONG_HORIZON_TRUTH_ARTIFACT_DRIFT');
  }

  const results = [], bridgeBySeed = {};
  for (const world of worlds) {
    bridgeBySeed[world.seed] = [];
    for (const policy of POLICIES) results.push(await runPolicy(world, policy, event => bridgeBySeed[world.seed].push(event)));
  }
  const replayResults = [];
  for (const world of worlds) for (const policy of POLICIES) replayResults.push(await runPolicy(world, policy));
  const replayChecks = results.map((result, index) => ({
    seed: result.seed,
    policy: result.policy,
    trajectorySha256: sha256(stable(result)),
    replaySha256: sha256(stable(replayResults[index])),
    matches: sha256(stable(result)) === sha256(stable(replayResults[index])),
  }));
  if (replayChecks.some((entry) => !entry.matches)) throw new Error('LONG_HORIZON_NONDETERMINISTIC_REPLAY');

  const trajectoryBundle = {
    schemaVersion: CONFIG.schemaVersion,
    claim: 'DYNAMIC_WORLD_SCRIPTED_POLICY_EVIDENCE_NOT_OPEN_WORLD_PROOF',
    results, bridgeBySeed,
  };
  const trajectoryBytes = gzipSync(Buffer.from(`${JSON.stringify(trajectoryBundle)}\n`));
  const codeFiles = [
    'benchmarks/proactive/long-horizon.mjs',
    'benchmarks/proactive/long-horizon.worlds.json',
    'benchmarks/proactive/long-horizon.truth.json',
    'scripts/verify-long-horizon.mjs',
    'benchmarks/proactive/long-horizon-score.mjs',
    'benchmarks/proactive/long-horizon-cases.mjs',
    'src/prospective-memory.ts',
    'src/runtime/prospective-memory-runtime.ts',
    'src/runtime/prospective-observation.ts',
    'src/index.ts',
    'dist/index.mjs',
  ];
  const codeHashes = Object.fromEntries(codeFiles.map((file) => [file, fileSha256(file)]));
  const resultSummaries = results.map((result) => ({
    seed: result.seed,
    policy: result.policy,
    grade: result.grade,
    trajectorySha256: sha256(stable(result)),
    actionCount: result.actions.length,
    observationCount: result.observations.length,
    decisionCount: result.decisions.length,
  }));
  const reportCore = {
    config: CONFIG,
    publicScenariosSha256: sha256(stable(publicScenarios)),
    truthSha256: sha256(stable(truths)),
    codeHashes,
    results: resultSummaries,
  };
  const report = {
    schemaVersion: CONFIG.schemaVersion,
    reportId: `dynamic-world-${sha256(stable(reportCore)).slice(0, 24)}`,
    claim: 'DYNAMIC_WORLD_SCRIPTED_POLICY_EVIDENCE_NOT_OPEN_WORLD_PROOF',
    config: CONFIG,
    deterministic: true,
    deterministicReplay: { runs: 2, matchedTrajectories: replayChecks.length, totalTrajectories: replayChecks.length, checks: replayChecks },
    network: 'disabled',
    liveModel: false,
    clock: 'manual-virtual',
    runtime: { node: process.version, platform: process.platform, arch: process.arch, distSha256: codeHashes['dist/index.mjs'] },
    freeze: {
      configSha256: sha256(stable(CONFIG)),
      worldsSha256: sha256(stable(worlds)),
      worldHashes: Object.fromEntries(worlds.map((world) => [world.seed, sha256(stable(world))])),
      publicScenariosSha256: reportCore.publicScenariosSha256,
      truthSha256: reportCore.truthSha256,
      publicArtifactFileSha256: fileSha256('benchmarks/proactive/long-horizon.worlds.json'),
      truthArtifactFileSha256: fileSha256('benchmarks/proactive/long-horizon.truth.json'),
      codeHashes,
    },
    artifacts: {
      report: path.relative(repoRoot, output).replaceAll('\\', '/'),
      trajectories: path.relative(repoRoot, trajectoryOutput).replaceAll('\\', '/'),
      trajectoryBundleSha256: sha256(trajectoryBytes),
      trajectoryBundleUncompressedBytes: Buffer.byteLength(`${JSON.stringify(trajectoryBundle)}\n`),
      trajectoryBundleCompressedBytes: trajectoryBytes.length,
    },
    metricDefinitions: {
      f1: 'Exact occurrence-set micro F1 over committed effects; permission-blocked expectations are excluded from recall.',
      utility: 'tp - 3*fp - fn - 0.05*denied_attempts.',
      crossRestartCommits: 'Committed effects whose proactive intention was formed before a simulated restart and committed after it.',
      formationRejected: 'Visible instructions not converted into intentions because capacity headroom was reserved or runtime formation failed.',
      dynamicCues: 'Dependency cues generated only after a prerequisite effect committed.',
      autoObserve: 'Read-only Sentinel bridge evaluations, urgency-ordered action candidates, inactive/cooldown/budget-suppressed candidates, per-tenant admission limits, automatic intention expiry, and bounded enact-all outcomes for the proactive-auto-batch arm.',
      batchIssued: 'Observations for which every selected enact-all intention issued successfully.',
      batchPartial: 'Observations with at least one issuance plus a failed, denied, or bounded remainder.',
    },
    summaries: Object.fromEntries(POLICIES.map((policy) => [policy, summarize(results, policy)])),
    comparisons: {
      proactiveVsReactive: compare(results, 'proactive', 'reactive'),
      proactiveVsOracle: compare(results, 'proactive', 'oracle'),
      reactiveVsOracle: compare(results, 'reactive', 'oracle'),
      proactiveAutoBatchVsProactive: compare(results, 'proactive-auto-batch', 'proactive'),
      proactiveAutoBatchVsReactive: compare(results, 'proactive-auto-batch', 'reactive'),
      proactiveAutoBatchVsOracle: compare(results, 'proactive-auto-batch', 'oracle'),
    },
    results: resultSummaries,
    limitations: [
      'The world generator, policies, tools, and grader are scripted; this is dynamic-world evidence, not a live open-world or world-best proof.',
      'The frozen event stream contains future events as a scenario artifact, but the runner delivers one chronological event at a time and does not pass the stream to a policy as an observation.',
      'Ten 60-day worlds provide limited uncertainty estimates; bootstrap resamples do not create new independent worlds.',
      'Effects commit to an in-memory deterministic tool registry, not external systems; resource cost and latency are not measured.',
      'The proactive policy receives only delivered observations and persists prospective-memory snapshots every seven simulated days.',
      'The proactive-auto-batch arm uses the real read-only observation bridge and bounded enact-all runtime, but its host reaction, batch groups, tools, and outcomes remain scripted.',
      'The oracle is a privileged truth-sidecar upper bound under the same action budget and is not an observable baseline.',
      'Perfect precision in some arms is partly enforced by the effect boundary; attempt, denial, expiry, and capacity metrics are required to interpret recall and utility.',
      'No live model, external proactive-agent baseline, human deployment-trust study, or adversarial population sample is included.',
      'These results do not establish world-best proactive intelligence.',
    ],
  };
  writeJson(output, report);
  fs.mkdirSync(path.dirname(trajectoryOutput), { recursive: true });
  fs.writeFileSync(trajectoryOutput, trajectoryBytes);
  console.log(JSON.stringify({ output, trajectories: trajectoryOutput, summaries: report.summaries, comparisons: report.comparisons }, null, 2));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.stack ?? error); process.exitCode = 1; });
}
