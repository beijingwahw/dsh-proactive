import { isDeepStrictEqual as equal } from 'node:util';

// Only for the mandatory-dispatch, single-calendar worker. It settles each
// day before the next plan, with both delivery queues disabled. Reconstruct
// the entire sequence before projecting the ten-row tail and retained facts.
export function singleDecisionsMatch(state, events, executions) {
  if (!Array.isArray(events) || !events.length || state.records?.length !== events.length
    || executions?.length !== events.length) return false;
  const pending = [], consumed = [], unknownReported = [], rows = [], operations = [];
  const seen = new Set();
  function append(decision, at, evidenceKind, outcome, costs) {
    const { taskType, nodeId, chosenModel, candidates, predictions, behaviorProbabilities } = decision;
    const chosenPropensity = behaviorProbabilities?.[chosenModel];
    if (!Number.isFinite(chosenPropensity) || chosenPropensity <= 0 || chosenPropensity > 1
      || !Array.isArray(candidates) || !candidates.includes(chosenModel)) return false;
    const arms = candidates.map(modelId => ({ modelId, estimatedProb: predictions[modelId] ?? null,
      wilsonLower: 0, samples: 0, chosen: modelId === chosenModel }));
    rows.push({ at, sequence: rows.length + 1, taskType, nodeId, chosenModel, decision, arms,
      chosenPropensity, outcome, quality: outcome ?? 0, evidenceKind, ...(costs ? { costs } : {}) });
    return true;
  }

  for (const [i, event] of events.entries()) {
    const { originalReceipt: prior, queryReceipt: query, receipt: action, evidence } = event;
    const { task, observation, query: read } = evidence.raw;
    const { execution } = state.records[i], { elapsedMs } = execution ?? {};
    const at = task.windowEnd + task.dispatchDelayMs, goal = evidence.verdict.goalAchieved;
    if (typeof goal !== 'boolean' || !Number.isSafeInteger(at) || observation.at !== at
      || !Number.isFinite(elapsedMs) || elapsedMs < 0 || !equal(execution, { at, elapsedMs })
      || !equal(execution, executions[i]) || event.outcome !== (goal ? 'goal-verified' : 'tool-completed'))
      return false;
    for (const receipt of [prior, query, action]) {
      if (!receipt?.id || seen.has(receipt.id) || receipt.nodeId !== event.taskId) return false;
      seen.add(receipt.id);
    }
    // Pending order is capture order. Paid queries settle before the prior
    // is retired. A skipped query has no operation or outcome event.
    pending.push(prior);
    if (query.chosenModel === 'none') {
      if (read || evidence.queryOperationId !== undefined) return false;
      pending.push(query);
    } else {
      if (!read || !append(query, task.windowEnd, 'tool-completed', 1)) return false;
      consumed.push(query.id);
      const inspection = state.operations.records[operations.length];
      if (inspection?.state !== 'effect-confirmed' || !equal(inspection.reconciled, {
        state: 'effect-confirmed', evidence: 'verified durable inspection artifact',
        receiptId: query.id, at: task.windowEnd })) return false;
      operations.push(read.operationId);
    }
    if (!append(prior, task.windowEnd, 'not-executed', null)) return false;
    unknownReported.push(prior.id);
    operations.push(event.operationId);
    const op = state.operations.records[operations.length - 1];
    if (!op || op.state !== event.outcome || !equal(op.reconciled, goal ? {
      state: 'goal-verified', evidence: 'host verified changed source bytes and bound manifest before deadline',
      receiptId: action.id, at } : undefined)) return false;
    const costs = { tokens: 0, money: null, actionMs: elapsedMs, reasoningMs: null,
      waitingMs: at - task.windowStart };
    if (!append(action, at, 'tool-completed', 1, costs)
      || !append(action, at, 'goal-verified', Number(goal), costs)) return false;
    consumed.push(action.id);
  }

  const records = rows.slice(-10);
  const latest = new Map(rows.map(row => [row.decision.id, row.sequence]));
  const retained = rows.filter(r => r.sequence < records[0].sequence && latest.get(r.decision.id) === r.sequence);
  return equal(state.operations.records.map(op => op.id), operations)
    && state.operations.records.every(op => op.cancelRequested === false && !op.noEffectConfirmed && !op.compensation)
    && equal(state.decisions, { version: 1, sequence: rows.length, pending, consumed, records,
      outbox: [], policyOutbox: [], unknownReported, ...(retained.length ? { retained } : {}) });
}
