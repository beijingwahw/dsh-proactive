// Single-owner history host. This module runs before opening calendar 4.
// It cannot select the question by looking at the historical answer.
import { createHash, randomUUID } from 'node:crypto';
import { linkSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual as equal } from 'node:util';
import { selectHistoryPrior } from '../../src/runtime/file-history-selector.ts';
import { adaptiveReleasePanel } from './adaptive-release-panel.mjs';
import { selectionFiles } from './score-history-selection.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function sealed(file, value) {
  const bytes = Buffer.from(JSON.stringify(value));
  // Never expose a partially written official record. A process crash
  // may leave an unused sibling, which is never consulted on recovery.
  const staged = file + '.' + randomUUID() + '.tmp';
  writeFileSync(staged, bytes, { flag: 'wx', flush: true });
  try {
    linkSync(staged, file);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size !== bytes.length || !equal(readFileSync(file), bytes))
      throw Error('prior selection record changed or incomplete');
  } finally {
    unlinkSync(staged);
  }
}

export function commitHistoryPrior({ plan, input, registryRoot }, priors,
  tracking = false, paired = false, monitored = false) {
  const decision = selectHistoryPrior(input);
  const sourceSelection = monitored ? 'paired-source.v2' : paired ? 'paired-source.v1' : undefined;
  if (plan.version !== 'prior-selection.v1' || !/^[0-9a-f]{64}$/.test(plan.registryDigest)
    || plan.memoryTracking !== (tracking ? 'switching-memory.v1' : undefined)
    || monitored && !paired || paired && !tracking || plan.sourceSelection !== sourceSelection
    || !equal(plan.decision, decision) || !equal(plan.priors, priors)
    || hash(input) !== plan.decisionInputDigest || plan.source !== 'staggered-rollup-early'
    || plan.reads !== input.reads || plan.feeTicks !== 8 || plan.available !== 10 - input.reads)
    throw Error('prior selection disagreement');
  const [lock, result] = selectionFiles(registryRoot, plan.registryDigest);
  if (lstatSync(result, { throwIfNoEntry: false }) && !lstatSync(lock, { throwIfNoEntry: false }))
    throw Error('missing prior selection plan');
  sealed(lock, plan);
  const question = decision.selected;
  let evidence = null;
  if (question) {
    // A retry is a deterministic re-read of the same content-addressed
    // local file. No new question, remote call or second debit is permitted.
    const { binding, tasks } = adaptiveReleasePanel(plan.source);
    const { taskId, scope } = question;
    const row = tasks.find(r => r.task.id === taskId);
    if (binding.history.index !== 2 || row?.task.phase !== 'eval' || !plan.available
      || typeof row.earlyFiles[scope] !== 'string' || typeof row.baseline[scope] !== 'string')
      throw Error('invalid prior selection read');
    evidence = { input: binding.input, taskId, scope, bit: Number(row.baseline[scope] !== row.earlyFiles[scope]) };
  }
  const after = evidence ? question.answers[evidence.bit] : decision.before;
  const prior = priors[after.choice];
  const windowTransfer = tracking ? { ...prior,
    version: monitored ? 'window-transfer.v4' : paired ? 'window-transfer.v3' : 'window-transfer.v2' } : prior;
  const receipt = { version: 'prior-receipt.v1', planDigest: hash(plan), evidence,
    reads: evidence ? 1 : 0, feeTicks: evidence ? 8 : 0, after, windowTransfer };
  sealed(result, receipt);
  return { windowTransfer, digest: hash(receipt) };
}
