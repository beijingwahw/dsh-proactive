// Prior selection is committed after calendar 3 and before calendar 4.
// The independent scorer never calls the TypeScript choice implementation.
import { createHash } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { priorPolicyNames as names } from './score-history-policies.mjs';
import { adaptiveReleasePanel } from './adaptive-release-panel.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fee = 8;

function minimax(table) {
  const scores = names.map(choice => ({ choice, loss: Math.max(...names.map(rival => table[choice][rival])) }));
  const worstTicks = Math.min(...scores.map(row => row.loss));
  const tied = scores.filter(row => row.loss === worstTicks).map(row => row.choice);
  return { choice: tied[0], worstTicks, tied };
}

function selection({ comparison, reads }) {
  const before = minimax(comparison.maximum);
  const ordered = [...comparison.queries].sort((a, b) => parseInt(a.taskId.slice(7), 10) - parseInt(b.taskId.slice(7), 10)
    || Number(a.scope === 'secondary') - Number(b.scope === 'secondary'));
  let selected = null;
  for (const { taskId, scope, answers: [zero, one] } of ordered) {
    const answers = [minimax(zero), minimax(one)];
    const benefitTicks = before.worstTicks - fee - Math.max(answers[0].worstTicks, answers[1].worstTicks);
    if (reads < 10 && benefitTicks > (selected?.benefitTicks ?? 0)) selected = { taskId, scope, answers, benefitTicks };
  }
  return { before, selected, candidateCount: ordered.length,
    reason: reads === 10 ? 'quota-exhausted' : selected ? 'buy' : 'no-positive-value' };
}

export function preparePriorSelection(history, registryDigest, prefixHead, nextPanelDigest,
  tracking = false, paired = false, monitored = false) {
  if (monitored && !paired || paired && !tracking) throw Error('unbound-paired-selection');
  const { input, priors } = history.selectionInput();
  // The third calendar starts immediately after freezing. These two rules
  // must tie in every possible completion, including after any one answer.
  const { maximum, queries } = input.comparison;
  for (const table of [maximum, ...queries.flatMap(q => q.answers)]) {
    if (Object.values(table).some(row => row.transfer !== row.frozen)
      || Object.keys(table).some(name => table.transfer[name] !== table.frozen[name]))
      throw Error('unmatched-frozen-selection-rule');
  }
  const plan = { version: 'prior-selection.v1', registryDigest, prefixHead, nextPanelDigest,
    ...(tracking ? { memoryTracking: 'switching-memory.v1' } : {}),
    ...(paired ? { sourceSelection: monitored ? 'paired-source.v2' : 'paired-source.v1' } : {}),
    source: 'staggered-rollup-early', decisionInputDigest: hash(input), reads: input.reads,
    available: 10 - input.reads, feeTicks: fee, priors, equivalentOnSelection: [['transfer', 'frozen']],
    decision: selection(input) };
  return { input, plan };
}

export function selectionFiles(root, digest) {
  return ['plan', 'receipt'].map(stage => join(root, 'prior-selection-' + digest + '-' + stage + '.json'));
}

function priorReceipt(plan) {
  if (plan.source !== 'staggered-rollup-early') throw Error('invalid-prior-selection-source');
  if (plan.sourceSelection !== undefined && (plan.memoryTracking !== 'switching-memory.v1'
    || !['paired-source.v1', 'paired-source.v2'].includes(plan.sourceSelection))) throw Error('unbound-paired-selection');
  const { selected, before } = plan.decision;
  let evidence = null;
  if (selected) {
    const { taskId, scope } = selected;
    const { tasks, binding } = adaptiveReleasePanel(plan.source);
    const task = tasks.find(r => r.task.id === taskId);
    if (binding.history?.index !== 2 || task?.task.phase !== 'eval' || plan.available < 1
      || !['root', 'secondary'].includes(scope) || typeof task.earlyFiles?.[scope] !== 'string'
      || typeof task.baseline?.[scope] !== 'string') throw Error('invalid-prior-selection-question');
    const bit = Number(task.earlyFiles[scope] !== task.baseline[scope]);
    evidence = { input: binding.input, taskId, scope, bit };
  }
  const after = selected ? selected.answers[evidence.bit] : before;
  const prior = plan.priors[after.choice];
  const windowTransfer = plan.memoryTracking
    ? { version: plan.sourceSelection === 'paired-source.v2' ? 'window-transfer.v4'
      : plan.sourceSelection === 'paired-source.v1' ? 'window-transfer.v3' : 'window-transfer.v2',
      heads: prior.heads, weights: prior.weights } : prior;
  return { version: 'prior-receipt.v1', planDigest: hash(plan), evidence,
    reads: Number(!!selected), feeTicks: selected ? fee : 0, after, windowTransfer };
}

function readBound(file, expected) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 65536 || !equal(readFileSync(file), Buffer.from(JSON.stringify(expected))))
    throw Error('unmatched-prior-selection-record');
}

export function verifyPriorSelection(root, plan) {
  const [lock, result] = selectionFiles(root, plan.registryDigest);
  readBound(lock, plan);
  const receipt = priorReceipt(plan);
  readBound(result, receipt);
  return { plan, receipt, digest: hash(receipt) };
}
