import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { inspectTrajectoryOutcome } from './file-trajectory-evidence.mjs'
import { auditFileActionReceipt, independentActionLaw } from './lib/file-action-audit.mjs'
import { priceInvestment, priceShared } from './file-investment-oracle.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const time = n => Number.isSafeInteger(n) && n >= 0
const table = (keys, fn) => Object.fromEntries(keys.map((key, i) => [key, fn(key, i)]))
const close = (x, y) => assert.ok(Number.isFinite(x) && Math.abs(x - y) <= 1e-12, 'training forecast mismatch')
const investment = new Map([['pair-investment.v1', priceInvestment], ['pair-budget.v1', priceShared]])

// Skill digests use JSON scalar encoding. The trajectory chain additionally
// distinguishes negative zero and writes unsupported scalar values as null.
function canonical(value, event = false) {
  if (Array.isArray(value)) return '[' + value.map(v => canonical(v, event)).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k], event)).join(',') + '}'
  }
  if (event && Object.is(value, -0)) return '-0'
  return JSON.stringify(value) ?? (event ? 'null' : undefined)
}
const digest = value => sha(canonical(value, true))

// Independently enumerate the twelve possible (transition mode, a, b)
// states. Only an eligible action label from the preceding row can filter them.
function project(mass, halfLife) {
  const keep = 2 ** (-1 / halfLife)
  return mass.map((_, to) => mass.reduce((total, p, from) => {
    const mode = Math.floor(to / 4)
    const modeProbability = (1 - keep) / 3 + (mode === Math.floor(from / 4) ? keep : 0)
    const diff = (from ^ to) & 3
    const flips = (diff & 1) + (diff >> 1)
    const transition = mode === 0 ? Number(flips === 0)
      : mode === 1 ? keep ** (2 - flips) * (1 - keep) ** flips
        : flips === 0 ? keep : flips === 2 ? 1 - keep : 0
    return total + p * modeProbability * transition
  }, 0))
}

// Reconstruct the collection target from previously verified action labels.
// The incomplete block cannot affect its own preference.
function pairedCoverage(scopes, labels, tick) {
  const deficits = table(scopes, s => {
    const blocks = Array.from({ length: Math.floor(tick / 4) }, (_, i) => labels[s].slice(i * 4, i * 4 + 4))
    let missing = 0
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 4; j++) {
      for (const y of [false, true]) {
        const observed = blocks.filter(row => row[i] === y && row[j] !== null).length
        missing += Math.max(0, 2 - observed)
      }
    }
    return missing
  })
  const largest = Math.max(...Object.values(deficits))
  return { version: 'paired-coverage.v1', tick, deficits, preferred: largest ? scopes.find(s => deficits[s] === largest) : null }
}

function auditPolicy(record, config, changes, mass, index, labels) {
  const { scopes, conditionalMemory, actionEntropy } = config
  const { task, priorDecision: prior, decision: action, information } = record
  const query = information.decision
  const coverage = config.horizonTraining === 'paired-coverage.v1' ? pairedCoverage(scopes, labels, index) : undefined
  const suffix = (config.horizonTraining ? '/' + config.horizonTraining : '') + '/coupled-task-evidence.v1/half-life.' + conditionalMemory.halfLifeTasks
    + '/epsilon-uniform-48.v1' + (actionEntropy ? '/action-entropy.' + actionEntropy.sourceId : '')
  const choices = ['none', ...scopes.map(s => 'inspect:' + s)]
  assert.equal(query.policyVersion, 'file-information.v1/none' + suffix)
  assert.deepEqual(query.candidates, choices)
  assert.equal(query.chosenModel, 'none')
  assert.deepEqual(query.behaviorProbabilities, table(choices, k => Number(k === 'none')))
  assert.equal(query.context.randomization, undefined)
  assert.equal(information.policy, 'none')
  assert.equal(information.attempts, 0)
  assert.equal(information.observation, undefined)
  assert.equal(information.operationId, 'op1.' + digest([config.tenantId, task.id, 'inspect-config-v1']))
  const raw = table(scopes, s => (1 + changes[s].filter(Boolean).length) / (2 + index))
  const window = { context: 'file-task/1000', horizonMs: 1000, at: task.windowStart,
    priorAlpha: 1, priorBeta: 1, maxRecent: 32, predictions: raw, samples: table(scopes, () => index) }
  const price = investment.get(config.horizonTraining)
  let collection = coverage
  for (const [stage, d] of [['prior', prior], ['action', action]]) {
    const ctx = d.context
    assert.deepEqual(d.candidates, scopes)
    assert.equal(d.policyVersion, 'valid-config-change.v1/full/task-window.v1' + suffix)
    assert.equal(ctx.metric, 'valid-config-change.v1')
    assert.equal(ctx.mode, 'full')
    assert.equal(ctx.informationPolicy, 'none')
    assert.equal(ctx.policyDefinitionHash, undefined)
    assert.equal(ctx.parameterAt, task.windowStart)
    assert.deepEqual(ctx.windowForecast, window)
    assert.deepEqual(ctx.rawPredictions, raw)
    assert.deepEqual(ctx.conditionalMemory, conditionalMemory)
    const { mass: frozen, ...clock } = ctx.conditionalEvidence
    assert.deepEqual(clock, { ...conditionalMemory, scopes, tick: index + 1, taskAt: task.windowStart, observed: {} })
    assert.ok(Array.isArray(frozen) && frozen.length === 12)
    mass.forEach((p, i) => close(frozen[i], p))
    const conditional = table(scopes, (_, i) => Math.min(1, frozen.reduce((sum, p, j) => sum + ((j & (2 >> i)) ? p : 0), 0)))
    assert.deepEqual(ctx.conditionalPredictions, conditional)
    assert.deepEqual(d.predictions, table(scopes, s => raw[s] * conditional[s]))
    const scores = table(scopes, s => 10 * d.predictions[s] - 0.2 - 0.1 - 1 - 0.4 - 0.5 * (1 - d.predictions[s]))
    assert.deepEqual(ctx.expectedNetValue, scores)
    if (price && stage === 'prior') collection = price(scopes, labels, scores)
    assert.deepEqual(ctx.horizonTraining, collection)
    const best = collection?.preferred ?? (scores[scopes[1]] > scores[scopes[0]] ? scopes[1] : scopes[0])
    auditFileActionReceipt(d, { stage, best, entropy: actionEntropy })
  }
  assert.deepEqual(prior.context.conditionalEvidence, action.context.conditionalEvidence)
  if (price) {
    assert.equal(prior.taskType, 'verified-file-change')
    assert.equal(prior.context.predictionTarget, 'changed-schema-valid-file-with-bound-manifest-by-deadline')
    assert.equal(prior.context.worldForecastTarget, 'baseline-change-given-file-task')
    assert.equal(action.context.worldForecastTarget, prior.context.worldForecastTarget)
    assert.deepEqual(prior.context.resourceBudget, { unit: 'work-credit', total: 2.6,
      modelTokens: 0, actionAttempts: 1, informationAttempts: 1 })
    assert.equal(query.context.assumption, 'independent Bernoulli candidates, exact current revision, epsilon=0.1 downstream')
    assert.deepEqual(Object.keys(query.context).sort(),
      ['assumption', 'parentDecisionId', 'predictedGain', 'priorPredictions', 'quotedCost', 'resourceBudget', 'unit'])
  }
  // No read occurs during collection. The quoted no-read return still has
  // to use the collection law, including any deliberate training preference.
  const expected = (p, law) => scopes.reduce((v, s) => v + p[s] * law[s], 0)
  const offers = { none: expected(prior.predictions, prior.behaviorProbabilities) }
  for (const s of scopes) {
    const p = prior.predictions[s]
    const after = bit => {
      const values = { ...prior.predictions, [s]: bit }
      const best = values[scopes[1]] > values[scopes[0]] ? scopes[1] : scopes[0]
      return expected(values, independentActionLaw(scopes, best).probabilities)
    }
    offers['inspect:' + s] = p * after(1) + (1 - p) * after(0)
  }
  assert.deepEqual(query.predictions, offers)
  assert.deepEqual(query.context.predictedGain, table(choices, k => k === 'none' ? 0 : 10.5 * (offers[k] - offers.none) - 0.4))
}

function auditRow(source, record, event, sequence, previousHash) {
  const { task, observation, operationId, decision, priorDecision, information, execution } = record
  const { tenantId } = source.config
  const op = source.operations.records.find(o => o.id === operationId)
  assert.ok(op && op.attempts.length === 1 && time(execution.at) && execution.at >= decision.at
    && execution.at <= observation.at && Number.isFinite(execution.elapsedMs) && execution.elapsedMs >= 0)
  const outcome = inspectTrajectoryOutcome(event, source.operations)
  assert.ok(outcome.ok, outcome.reason)
  assert.equal(op.state === 'goal-verified', outcome.goal === 1)
  const goal = source.goals.find(g => g.id === record.goalId)
  assert.ok(goal && !goal.nonExecution && goal.subtasks[0]?.id === record.subtaskId)
  assert.equal(goal.status, outcome.goal ? 'completed' : 'abandoned')
  const manual = source.humanConfirmations?.events.some(e => e.taskId === task.id)
  const status = manual ? 'manual-confirmed' : outcome.goal ? 'goal-verified'
    : execution.error ? (/capabil/i.test(execution.error) ? 'capability-failure' : 'infrastructure-failure') : 'tool-completed'
  const { phase, windowStart, windowEnd, deadlineAt } = task
  const body = {
    version: 'file-trajectory-event.v1', sequence, previousHash, tenantId, taskId: task.id, stage: 'settlement',
    eventId: 'file-event.' + digest([tenantId, task.id, operationId]).slice(0, 32), operationId,
    decisionId: decision.id, policyVersion: decision.policyVersion, attemptIds: [op.attempts[0].id],
    receipt: decision, originalReceipt: priorDecision, queryReceipt: information.decision, outcome: status,
    evidence: {
      baselineDigest: digest(record.baseline), observationDigest: digest(observation), artifactDigest: digest(observation.artifact),
      resultQueryDigests: [], deadlineAt, verdict: record.verdict,
      raw: { task: { phase, windowStart, windowEnd, deadlineAt }, baseline: record.baseline, observation },
    },
  }
  assert.deepEqual(event, { ...body, hash: digest(body) })
  assert.equal(record.verdict.goalAchieved, Boolean(outcome.goal))
  assert.equal(record.verdict.status, outcome.goal ? 'goal-achieved' : 'goal-not-achieved')
  assert.deepEqual(record.verdict.costs, outcome.costs)
  assert.equal(record.verdict.netValue, outcome.net)

  // A failed goal may be an invalid configuration, an unchanged file, a
  // stale manifest, or a late result. Only the first is a negative label.
  let manifest
  try { manifest = JSON.parse(observation.artifact) } catch { /* malformed result */ }
  const selected = decision.chosenModel
  const eligible = observation.at <= deadlineAt && observation.files[selected] !== record.baseline[selected]
    && manifest?.version === 'valid-config-change.v1' && manifest.taskId === task.id
    && manifest.operationId === operationId && manifest.decisionId === decision.id && manifest.scope === selected
    && manifest.digest === sha(Buffer.from(observation.files[selected], 'base64'))
  assert.equal(record.verdict.conditionalEligible, eligible)
  if (eligible) assert.equal(record.verdict.accepted[selected], Boolean(outcome.goal))
  return eligible ? Boolean(outcome.goal) : null
}

/** The caller pins the complete skill independently of the evaluated run.
 * A matching digest checks integrity, not the identity of the host. */
export function auditHorizonSource(skill, training) {
  const { digest: claimed, ...contract } = skill
  const { source, applicability, createdAt, validUntil } = contract
  assert.ok(skill.version === 'file-change-skill.v1' && typeof skill.id === 'string' && /^[a-zA-Z0-9._-]{1,96}$/.test(skill.id))
  assert.ok(time(createdAt) && time(validUntil) && validUntil > createdAt)
  assert.ok(source.version === 'file-change-domain.v1' && Buffer.byteLength(JSON.stringify(source)) <= 12 * 1024 * 1024)
  assert.equal(sha(canonical(contract)), claimed, 'skill digest mismatch')
  assert.deepEqual(skill.executionBudget, {cpuMs:1500,wallMs:3500})
  assert.deepEqual(skill.acceptance, {metric:'valid-config-change.v1',unit:'work-credit',aggregation:'sum-per-unique-task',
    evidence:'original-receipt-source-bytes-bound-manifest',negativeValue:'cost-exceeds-verified-benefit'})
  const { records, config, operations } = source
  const { scopes, tenantId, actionEntropy, conditionalMemory } = config
  assert.ok(Array.isArray(scopes) && scopes.length === 2 && scopes[0] !== scopes[1]
    && scopes.every(s => typeof s === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(s)))
  assert.deepEqual(applicability, { objective: 'valid-config', forecast: 'task-window', horizonMs: 1000,
    scopes, scopeSemantics: 'same-host-declared-role', maxSourceRecords: 32 })
  assert.ok(typeof tenantId === 'string' && tenantId && time(config.seed) && config.seed <= 0xffffffff)
  assert.ok(config.mode === 'full' && config.objective === 'valid-config' && config.forecast === 'task-window'
    && (config.horizonTraining === undefined || config.horizonTraining === 'paired-coverage.v1' || investment.has(config.horizonTraining))
    && config.information === 'none' && config.actionSampling === 'epsilon-uniform-48.v1'
    && !config.resultQueryLimit && !config.trainingInformation && !config.informationLookahead && config.informationBudget === undefined
    && !config.evidencePersistence && !config.hypotheses && !source.policyRevisions && !source.skill && !source.hypotheses)
  assert.ok(conditionalMemory.version === 'coupled-task-evidence.v1' && time(conditionalMemory.halfLifeTasks)
    && conditionalMemory.halfLifeTasks >= 1 && conditionalMemory.halfLifeTasks <= 128)
  if (actionEntropy !== undefined) assert.ok(actionEntropy.method === 'host-uniform-48.v1'
    && typeof actionEntropy.sourceId === 'string' && /^[a-zA-Z0-9._/-]{1,128}$/.test(actionEntropy.sourceId))
  assert.ok(Array.isArray(records) && records.length >= 1 && records.length <= 32)
  if (investment.has(config.horizonTraining)) {
    assert.equal(records.length, 32)
    const keys = ['tenantId', 'scopes', 'seed', 'mode', 'objective', 'information', 'forecast',
      'horizonTraining', 'conditionalMemory', 'actionSampling', ...(actionEntropy ? ['actionEntropy'] : [])]
    assert.deepEqual(Object.keys(config).sort(), keys.sort())
    assert.deepEqual(Object.keys(conditionalMemory).sort(), ['halfLifeTasks', 'version'])
    if (actionEntropy) assert.deepEqual(Object.keys(actionEntropy).sort(), ['method', 'sourceId'])
  }
  assert.ok(operations.version === 1 && Array.isArray(operations.records) && operations.records.length === records.length)
  assert.deepEqual(Object.keys(training).sort(), ['cursorSource', 'events', 'head', 'operations', 'tenantId', 'version'])
  assert.deepEqual(training.operations, operations)
  assert.ok(training.version === 'file-trajectory-export.v1' && training.cursorSource === 'record-ordinal'
    && training.tenantId === tenantId && Array.isArray(training.events) && training.events.length === records.length)
  const tasks = new Set(), receipts = new Set()
  const changes = table(scopes, () => []), labels = table(scopes, () => [])
  let baseline = source.initial, cutoff = 0, head = '0'.repeat(64), mass = Array(12).fill(1 / 12)
  for (const [i, record] of records.entries()) {
    const { task, decision, priorDecision, information, observation } = record
    assert.ok(!tasks.has(task.id) && task.phase === 'train' && record.applied === true
      && !record.closure && !record.originalResult && !record.resultQueries && !record.observationApplied
      && task.windowStart === records[0].task.windowStart + 3000 * i && priorDecision.at >= cutoff)
    tasks.add(task.id)
    for (const d of [priorDecision, information.decision, decision]) {
      assert.ok(d.nodeId === task.id && typeof d.id === 'string' && d.id && !receipts.has(d.id))
      receipts.add(d.id)
    }
    assert.deepEqual(record.baseline, baseline)
    if (i) mass = project(mass, conditionalMemory.halfLifeTasks)
    auditPolicy(record, config, changes, mass, i, labels)
    const event = training.events[i]
    const label = auditRow(source, record, event, i + 1, head)
    for (const s of scopes) {
      const changed = observation.files[s] !== baseline[s]
      assert.equal(record.verdict.changed[s], changed)
      changes[s].push(changed)
      labels[s].push(s === decision.chosenModel ? label : null)
    }
    if (label !== null) {
      const bit = 2 >> scopes.indexOf(decision.chosenModel)
      const kept = mass.map((p, j) => Boolean(j & bit) === label ? p : 0)
      const total = kept.reduce((a, b) => a + b, 0)
      assert.ok(total > 0)
      mass = kept.map(p => p / total)
    }
    baseline = observation.files
    cutoff = observation.at
    head = event.hash
  }
  assert.ok(cutoff <= createdAt)
  assert.equal(training.head, head)
  return { scopes: [...scopes], changes, labels, cutoff }
}

/** Include all collection costs and any goals sacrificed for coverage. */
export function scoreHorizonTraining(skill, training) {
  auditHorizonSource(skill, training)
  const totals = { samples: training.events.length, verifiedGoalCount: 0, realizedNet: 0, totalCost: 0 }
  for (const event of training.events) {
    const outcome = inspectTrajectoryOutcome(event, training.operations)
    assert.ok(outcome.ok && (outcome.goal === 0 || outcome.goal === 1))
    totals.verifiedGoalCount += outcome.goal
    totals.realizedNet += outcome.net
    totals.totalCost += outcome.costs.total
  }
  return totals
}
