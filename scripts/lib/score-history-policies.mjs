// Finite deterministic choices under one shared completion of the archive.
// Row p, column q is the largest possible advantage of q over p. A pair
// of histories is feasible iff all shared unknown early bits agree. A
// policy that never reads a given bit is compatible with both answers.
export const priorPolicyNames = Object.freeze(['transfer', 'reset', 'frozen', 'shuffled']);
export const policyNames = Object.freeze([...priorPolicyNames, 'noRead', 'static']);
const matrix = () => Object.fromEntries(policyNames.map(p => [p,
  Object.fromEntries(policyNames.map(q => [q, p === q ? 0 : -Infinity]))]));
const scopes = ['root', 'secondary'];

// Each scope and the shared delivery mask need only 21 distinct dates.
function encode(path, candidates) {
  if (!Array.isArray(path?.steps) || path.steps.length !== 21 || !Number.isSafeInteger(path.low)
    || !Number.isSafeInteger(path.high) || path.low > path.high)
    throw Error('invalid-policy-path');
  const seen = [0, 0], positive = [0, 0];
  let uncertain = 0, purchases = 0;
  for (const [i, row] of path.steps.entries()) {
    const paid = row.executed !== 'none';
    if (row.taskId !== 'window-' + (11 + i) || !scopes.includes(row.action)
      || ![0, 1].includes(row.minGoal) || ![0, 1].includes(row.maxGoal) || row.minGoal > row.maxGoal
      || typeof row.unknown !== 'boolean' || row.slots !== 10 - purchases
      || (paid ? !['inspect:root', 'inspect:secondary'].includes(row.executed) || ![0, 1].includes(row.bit)
        : row.bit !== null || row.unknown))
      throw Error('invalid-policy-path-step');
    purchases += Number(paid);
    const mask = 1 << i;
    if (row.minGoal !== row.maxGoal) uncertain |= mask;
    if (!row.unknown) continue;
    const source = Number(row.executed === 'inspect:secondary');
    seen[source] |= mask;
    if (row.bit) positive[source] |= mask;
    const key = 2 * i + source;
    if (!candidates.has(key)) candidates.set(key, { taskId: row.taskId, scope: scopes[source],
      source, mask, answers: [matrix(), matrix()] });
  }
  if (purchases > 10 || path.reads !== purchases) throw Error('invalid-policy-path-allowance');
  return { seen, positive, uncertain, low: path.low, high: path.high };
}

function combine(p, q, left, right, maximum, candidates) {
  for (const a of left) for (const b of right) {
    if (((a.positive[0] ^ b.positive[0]) & a.seen[0] & b.seen[0])
      || ((a.positive[1] ^ b.positive[1]) & a.seen[1] & b.seen[1])) continue;
    // Only two files. If both deliveries are uncertain, both policies
    // chose the same nonfactual action. Its unknown reward must cancel.
    let shared = 0;
    for (let m = a.uncertain & b.uncertain; m; m &= m - 1) shared += 210;
    // Path differences are actual minus policy. Subtract in this order
    // to obtain the column policy's maximum advantage over the row.
    const forward = a.high - b.low - shared, reverse = b.high - a.low - shared;
    maximum[p][q] = Math.max(maximum[p][q], forward);
    maximum[q][p] = Math.max(maximum[q][p], reverse);
    for (const { mask, source, answers } of candidates) {
      const used = (a.seen[source] | b.seen[source]) & mask;
      const one = (a.positive[source] | b.positive[source]) & mask;
      for (let bit = 0; bit <= 1; bit++) {
        if (used && bit !== Number(!!one)) continue;
        const table = answers[bit];
        table[p][q] = Math.max(table[p][q], forward);
        table[q][p] = Math.max(table[q][p], reverse);
      }
    }
  }
}

export function compareHistoryPolicies(policies, selectedPolicy = 'transfer') {
  if (!priorPolicyNames.includes(selectedPolicy) || !policies || Reflect.ownKeys(policies).length !== policyNames.length
    || policyNames.some(p => !Object.hasOwn(policies, p) || !Array.isArray(policies[p])
      || !policies[p].length || policies[p].length > 1024)
    || policies[selectedPolicy].length !== 1) throw Error('invalid-history-policy-set');
  const candidates = new Map(), maximum = matrix();
  const paths = Object.fromEntries(policyNames.map(p => [p, policies[p].map(path => encode(path, candidates))]));
  const [actual] = paths[selectedPolicy];
  if (actual.low !== 0 || actual.high !== 0 || actual.uncertain || actual.seen.some(Boolean))
    throw Error('invalid-history-factual-policy');
  const queries = [...candidates.values()];
  for (const [i, p] of policyNames.entries()) for (const q of policyNames.slice(i + 1)) {
    combine(p, q, paths[p], paths[q], maximum, queries);
    for (const [a, b] of [[p, q], [q, p]]) {
      const value = maximum[a][b];
      if (!Number.isSafeInteger(value) || value + maximum[b][a] < 0
        || queries.some(({ answers }) => answers.some(t => !Number.isSafeInteger(t[a][b]) || t[a][b] + t[b][a] < 0)
          || Math.max(answers[0][a][b], answers[1][a][b]) !== value))
        throw Error('inconsistent-history-policy-comparison');
    }
  }
  return { unit: '1/20 work-credit', direction: 'maximum column advantage over row under shared evidence',
    maximum, queries: queries.map(({ taskId, scope, answers }) => ({ taskId, scope, answers })) };
}
