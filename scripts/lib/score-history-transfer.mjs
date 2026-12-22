// Only the archive scorer supplies verified calendars, terminal inventories
// and trajectory heads. No actor state or fitted parameters enter the replay.
import { chronologicalPanels } from './adaptive-release-panel.mjs';
import { empty, extend, hazards } from './score-terminal-prefix.mjs';
import { compareHistoryDecision } from './score-history-intervention.mjs';
import { scoreHistoryPaths } from './score-history-paths.mjs';
import { planHistoryReview } from './score-history-acquisition.mjs';

const uniform = [.25, .25, .25, .25];
const models = ['transfer', 'frozen', 'reset', 'shuffled', 'static'];
const week = 7 * 86400000;
const sum = xs => xs.reduce((a, b) => a + b, 0);

function nextPrior(prefix) {
  const evidence = prefix.evidence.at(-1), mass = sum(evidence);
  const grid = 4294967296;
  const weights = evidence.map(x => Math.round(grid * (1 / 16 + .75 * (x / mass))) / grid);
  const largest = weights.reduce((best, w, i) => w > weights[best] ? i : best, 0);
  weights[largest] += 1 - sum(weights);
  return weights;
}

// Greedy choice before any paid observation. Both scopes hit in cell 3,
// neither in cell 0. Only a missed singleton incurs hindsight regret.
function score(cells, y) {
  if (!Array.isArray(cells) || cells.length !== 4 || !cells.every(p => Number.isFinite(p) && p > 0 && p < 1)
    || Math.abs(sum(cells) - 1) > 1e-12) throw Error('invalid history forecast');
  const preferred = cells[1] > cells[2] ? 'secondary' : 'root';
  const hit = preferred === 'root' ? y >> 1 : y & 1;
  const brier = sum(cells.map((p, i) => (p - Number(i === y)) ** 2));
  const regret = Number(y !== 0) - hit;
  return { cells: [...cells], brier, logLoss: -Math.log(cells[y]), preferred, hit, regret,
    decisionLoss: brier + regret };
}

function summarize(rows, selectedPolicy = 'transfer') {
  const count = rows.length;
  const scores = Object.fromEntries(models.map(model => {
    const total = field => sum(rows.map(row => row[model][field]));
    const root = rows.filter(row => row[model].preferred === 'root').length;
    return [model, { brier: total('brier') / count, logLoss: total('logLoss') / count,
      decisionLoss: total('decisionLoss') / count,
      root, secondary: count - root, hits: total('hit'), hitRate: total('hit') / count, regret: total('regret') }];
  }));
  const cases = test => {
    const matches = rows.filter(row => test(row[selectedPolicy], row.reset, row.decision));
    return { count: matches.length, first: matches.slice(0, 3).map(({ index, taskId, date }) => ({ index, taskId, date })) };
  };
  return { count, first: rows[0].date, last: rows.at(-1).date, scores,
    [selectedPolicy === 'transfer' ? 'transferVsReset' : 'executedVsReset']: {
    changedForecast: cases((a, b) => a.cells.some((p, i) => Math.abs(p - b.cells[i]) > 1e-12)),
    changedChoice: cases((a, b) => a.preferred !== b.preferred),
    changedRecommendation: cases((a, b, d) => d.changedRecommendation),
    changedExecutedQuery: cases((a, b, d) => d.changedExecutedQuery),
    unobservedRead: cases((a, b, d) => d.reset.unobserved),
    changedFinalAction: cases((a, b, d) => d.changedFinalAction === true),
    unknownFinalAction: cases((a, b, d) => d.changedFinalAction === null),
    betterForecastSameAction: cases((a, b, d) => b.brier - a.brier > 1e-12 && d.changedFinalAction === false),
    conditionalGain: cases((a, b, d) => d.conditionalDifference.low > 0),
    conditionalLoss: cases((a, b, d) => d.conditionalDifference.high < 0),
    conditionalTie: cases((a, b, d) => d.conditionalDifference.low === 0 && d.conditionalDifference.high === 0),
    conditionalUnresolved: cases((a, b, { conditionalDifference: { low, high } }) =>
      low !== high && low <= 0 && high >= 0),
    lostHit: cases((a, b) => a.hit < b.hit), gainedHit: cases((a, b) => a.hit > b.hit),
    worseBrier: cases((a, b) => a.brier - b.brier > 1e-12),
    worseLogLoss: cases((a, b) => a.logLoss - b.logLoss > 1e-12),
  } };
}

export function createHistoryTransfer(diagnostics = false, prospective = false) {
  const calendars = [], evaluation = [];
  let weights = uniform, shuffled = uniform, frozen;

  function expect() {
    return calendars.length ? { version: 'window-transfer.v1',
      heads: calendars.map(c => c.head), weights: [...weights] } : undefined;
  }

  function selectionInput() {
    if (!prospective || calendars.length !== 3 || evaluation.length !== 1 || evaluation[0].index !== 2)
      throw Error('invalid-prior-selection-boundary');
    const { comparison, actual } = evaluation[0].longitudinal;
    const candidate = mass => ({ ...expect(), weights: [...mass] });
    return { input: { comparison: structuredClone(comparison), reads: actual.reads },
      priors: { transfer: candidate(weights), reset: candidate(uniform), frozen: candidate(frozen),
        shuffled: candidate(shuffled) } };
  }

  function accept(events, history, head, tickets, reward, selectedPolicy = 'transfer') {
    const index = calendars.length, panel = chronologicalPanels[index];
    const start = Date.parse(history.first), date = i => new Date(start + i * week).toISOString().slice(0, 10);
    if (!panel || history.version !== 'release-history.v1' || history.index !== index
      || date(63) !== history.last || index && start !== Date.parse(calendars.at(-1).history.last) + week
      || events.length !== 31 || !/^[0-9a-f]{64}$/.test(head) || head !== events.at(-1).hash)
      throw Error('misaligned transfer calendar');

    const rows = [], counts = [.5, .5, .5, .5], paid = [];
    const evaluate = diagnostics && index >= 2;
    const select = prospective && index === 2;
    const installed = { transfer: weights, reset: uniform, frozen, shuffled }[selectedPolicy];
    if (!installed || selectedPolicy !== 'transfer' && (!prospective || index !== 3))
      throw Error('invalid-installed-history-prior');
    let prefix = empty(weights), fixed = empty(frozen), reset = empty(uniform), rotated = empty(shuffled);
    for (const [i, event] of events.entries()) {
      const { task, baseline, observation: { files } } = event.evidence.raw;
      if (task.phase !== (i < 10 ? 'train' : 'eval') || event.taskId !== 'window-' + (i + 1))
        throw Error('misordered transfer task');
      const y = 2 * Number(files.root !== baseline.root) + Number(files.secondary !== baseline.secondary);
      if (i < 10) counts[y]++;
      else if (evaluate) {
        const visible = paid.slice();
        if (events[i - 1].queryReceipt.context.windowPlan?.release?.arm === 'delayed')
          visible[visible.length - 1] = null;
        const decision = compareHistoryDecision(event, reset, visible, tickets[event.taskId]);
        const { cells } = event.originalReceipt.context.adaptiveWindow;
        const predictions = { transfer: prefix.cells, frozen: fixed.cells, reset: reset.cells, shuffled: rotated.cells };
        if (!predictions[selectedPolicy]?.every((p, j) => Math.abs(p - cells[j]) <= 1e-12))
          throw Error('unmatched-executed-history-forecast');
        // Only the selected rule owns the original pre-action receipt.
        predictions[selectedPolicy] = cells;
        rows.push({ index, taskId: event.taskId, date: date(2 * (i + 1)), observedCell: y, decision,
          ...Object.fromEntries(Object.entries(predictions).map(([k, probabilities]) => [k, score(probabilities, y)])),
          static: score(counts.map(n => n / 12), y) });
        const read = event.evidence.raw.query?.observation;
        const source = Number(read?.scope === 'secondary');
        paid.push(read && event.evidence.raw.observation.at <= task.deadlineAt
          ? { source, truth: source ? y & 1 : y >> 1, signal: Number(read.qualifies) } : null);
      }
      prefix = extend(prefix, y);
      if (evaluate) {
        fixed = extend(fixed, y);
        reset = extend(reset, y);
        rotated = extend(rotated, y);
      }
    }
    // Rotate only a finished calendar. Even the shuffled model sees the
    // real within-calendar prefix at every forecast origin.
    const labels = prefix.labels;
    const next = nextPrior(prefix);
    if (evaluate || select) {
      const longitudinal = scoreHistoryPaths({ events, tickets, labels, reward, weights, frozen, shuffled,
        selectedPolicy, selectionOnly: !evaluate });
      evaluation.push({ index, panel, ...(prospective ? { selectedPolicy } : {}),
        ...(evaluate ? { ...summarize(rows, selectedPolicy), rows } : {}), longitudinal });
    }
    calendars.push({ panel, history: { ...history }, head, training: { first: date(2), last: date(20), count: 10 },
      evaluation: { first: date(22), last: date(62), count: 21 }, weights: [...weights], shuffledWeights: [...shuffled],
      ...(prospective ? { selectedPolicy, installedWeights: [...installed] } : {}) });
    if (index === 1) frozen = next;
    weights = next;
    if (diagnostics || prospective)
      shuffled = nextPrior([...labels.slice(15), ...labels.slice(0, 15)].reduce(extend, empty(shuffled)));
  }

  function report(registryDigest) {
    if (!diagnostics || calendars.length !== 4 || evaluation.length !== 2) throw Error('incomplete transfer history');
    return { version: 'window-transfer.v1', sourceClass: 'previously-examined-release-weeks',
      files: { root: 'rollup/package.json', secondary: 'postcss/package.json' }, hazards: [...hazards],
      target: 'terminal changes in order neither, secondary only, root only, both',
      units: 'mean four-cell Brier sum and log loss in nats, pre-query greedy hits and missed singleton counts',
      decisionLoss: 'mean four-cell Brier sum plus one per missed singleton before reading, range [0,3]',
      intervention: 'reset only the calendar prior, hold observed prefix, release policy, remaining quota and both draws fixed. null action means the unobserved bit matters',
      conditionalDifference: 'one-task ' + (prospective ? 'executed prior' : 'transfer')
        + ' minus reset in work-credits, fixing terminal files, same-action execution and non-read charges. Excludes future quota effects. Not a policy return or confidence interval',
      controls: { frozen: 'weights after the first two calendars', reset: 'uniform starting weights',
        shuffled: 'rotate each completed calendar left by 15', static: 'first 10 labels with 0.5 per cell, fixed' },
      calendars, ...(prospective ? { selectionEvidence: evaluation[0], heldOut: evaluation[1],
        weightsScope: 'weights tracks uninterrupted transfer. installedWeights is the actual initial prior. noRead always uses uninterrupted transfer.' }
        : { evaluation, pooled: summarize(evaluation.flatMap(r => r.rows)),
          reviewPlan: planHistoryReview(evaluation, calendars, registryDigest) }),
      interpretation: 'chronological forecasts and conditional path bounds, no observed alternative policy value',
      unseenTransferEstablished: false, promotionAuthorized: false };
  }

  return { expect, accept, report, selectionInput };
}
