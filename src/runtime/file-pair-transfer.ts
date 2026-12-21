import { FileChangeDomain } from './file-change-domain.js';
import { acceptsFileConfiguration, fileDigest } from './file-change-contract.js';

/** Explicit host assumption for a bounded, synthetic mechanism test.
 * There is no inference of stationarity or scope equivalence from file names.
 * The host supplies trusted live or recovered domains in chronological order.
 */
export interface PairSeries {
  tenantId: string;
  series: string;
  contract: 'fixed-equal-or-opposite.v1';
  firstAt: number;
  scopes: readonly [string, string];
}

export function planPairRead(series: PairSeries, history: readonly FileChangeDomain[], at: number) {
  const {tenantId, scopes, contract, firstAt} = series;
  if (contract !== 'fixed-equal-or-opposite.v1' || !tenantId ||
      !/^[A-Za-z0-9._-]{1,96}$/.test(series.series) || !Number.isSafeInteger(firstAt) || firstAt < 0 ||
      !Number.isSafeInteger(firstAt + 9000) || history.length > 2 ||
      scopes.length !== 2 || !scopes[0] || !scopes[1] || scopes[0] === scopes[1] ||
      at !== firstAt + 3000 * history.length) throw Error('invalid pair series or expired admission');

  let equal = false, opposite = false;
  const sourceIds: string[] = [];
  for (const [i, domain] of history.entries()) {
    if (!(domain instanceof FileChangeDomain)) throw Error('expected a verified file domain');
    const {records, config} = domain.snapshot();
    const r = records[0], start = firstAt + i * 3000;
    if (config.tenantId !== tenantId || config.scopes.length !== 2 ||
        config.scopes.some((s, k) => s !== scopes[k]) ||
        config.objective !== 'valid-config' || config.mode !== 'full' ||
        config.acquisitionRule !== 'margin-response.v1' || config.informationBudget !== 1 ||
        records.length !== 1 || r.task.id !== series.series + '-' + i ||
        r.task.phase !== 'eval' || r.task.remainingTasks !== 1 ||
        r.task.windowStart !== start || r.task.windowEnd !== start + 1000 ||
        r.task.deadlineAt !== start + 2000 || r.task.purpose ||
        !r.applied || !r.verdict || !r.observation || !r.information ||
        r.observation.at > at) throw Error('unclosed, foreign or out-of-order pair evidence');

    const read = r.information.observation, chosen = r.decision.chosenModel;
    // A missing pair is uninformative. Do not read the verifier's accepted
    // map or any unselected bytes without a matching, paid inspection.
    if (!read || read.scope === chosen || !r.verdict.conditionalEligible ||
        typeof r.verdict.goalAchieved !== 'boolean') continue;
    if (read.version !== 'file-inspection.v1' || r.information.attempts !== 1 ||
        read.taskId !== r.task.id || read.operationId !== r.information.operationId ||
        read.decisionId !== r.information.decision.id || read.at < r.task.windowEnd ||
        read.at > r.observation.at || r.observation.at > r.task.deadlineAt ||
        !scopes.includes(read.scope) || !scopes.includes(chosen) ||
        read.bytes !== r.observation.files[read.scope] || read.digest !== fileDigest(read.bytes) ||
        !r.verdict.changed[read.scope] || !r.verdict.changed[chosen] ||
        read.qualifies !== acceptsFileConfiguration(read.bytes) ||
        r.verdict.goalAchieved !== acceptsFileConfiguration(r.observation.files[chosen])) continue;
    sourceIds.push(read.decisionId, r.decision.id);
    if (read.qualifies === r.verdict.goalAchieved) equal = true;
    else opposite = true;
  }
  const relation = equal ? (opposite ? 'conflict' : 'equal') : (opposite ? 'opposite' : 'unknown');
  return {version:'paired-transfer-mechanism.v1' as const, contract, tenantId, at,
    targetId:series.series + '-' + history.length, expiresAt:firstAt + 9000, sourceIds, relation,
    enable:!equal, promotion:false as const};
}
