// Independent scorer for the value of acquiring one more (first, third)
// label pair. Neither model imports the training policy or its value function.
import assert from 'node:assert/strict'
import { independentActionLaw } from './lib/file-action-audit.mjs'

const round = x => Math.round(x * 1e9) / 1e9 || 0
// At half a nanocredit, summation order can reverse the last digit.
// The 1e-13 tolerance applies only to model-value quotes and their baseline.
const roundedQuote = x => Math.round(x * 1e9 + 1e-4) / 1e9 || 0
const table = (scopes, f) => Object.fromEntries(scopes.map(s => [s, f(s)]))
const uses = 12

function choose(n, k) {
  let result = 1
  for (let j = 1; j <= k; j++) result = result * (n - j + 1) / j
  return result
}

// Aggregate over all permutations with the same number of successes.
// Each row has an independent Beta(1,1) prior.
function predictive(no, yes, n) {
  const total = choose(no + yes + n + 1, n)
  return Array.from({ length: n + 1 }, (_, k) => ({
    p: (yes + k + 1) / (no + yes + n + 2),
    mass: choose(yes + k, k) * choose(no + n - k, n - k) / total,
  }))
}

function value([n00, n01, n10, n11], future) {
  let result = 0
  for (let zeros = 0; zeros <= future; zeros++) {
    const ones = future - zeros
    if (n00 + n01 + zeros < 2 || n10 + n11 + ones < 2) continue
    const mass = choose(future, zeros) / 2 ** future
    const left = predictive(n00, n01, zeros)
    const right = predictive(n10, n11, ones)
    for (const a of left) for (const b of right) {
      // Conditioning is useful only when the two forecasts rank opposite
      // actions. The smaller loss is avoided in one of two equiprobable rows.
      if ((a.p - .5) * (b.p - .5) >= 0) continue
      const gain = .5 * Math.min(Math.abs(a.p - .5), Math.abs(b.p - .5))
      result += mass * a.mass * b.mass * uses * Math.max(0, 9.45 * gain - .4)
    }
  }
  return result
}

function quote(c, remaining, step, first) {
  if (step === 0) return .95 * (value(c, remaining + 1) - value(c, remaining))
  if (step !== 2 || first === null) return 0
  const offset = first ? 2 : 0
  const outcomes = predictive(c[offset], c[offset + 1], 1)
  return outcomes.reduce((sum, row, y) => {
    const next = c.slice()
    next[offset + y]++
    return sum + row.mass * value(next, remaining)
  }, 0) - value(c, remaining)
}

// Shared-budget continuation. At most one role gets a label pair per block.
// The first action must be chosen before learning its label. Only the third
// action may adapt to that label. All calls use the same two position laws.
// Cache only numeric values, indexed by the complete count table and depth.
// Each entry has at most eight pairs plus remaining blocks, so the memo has
// at most binomial(17,9) entries. Never retain labels, scores or receipts.
function buildSharedModel() {
  const scopes = ['left', 'right']
  const laws = table(scopes, s => independentActionLaw(scopes, s).probabilities)
  const probabilities = scopes.map(s => scopes.map(t => laws[s][t]))
  const memo = new Map()
  const terminals = new Map()
  function final(c) {
    const key = c.join(',')
    if (!terminals.has(key)) terminals.set(key, value(c, 0))
    return terminals.get(key)
  }
  function acquired(rows, i, x, n) {
    const c = rows[i], j = 2 * x
    const after = y => {
      const next = c.slice()
      next[j + y]++
      return continuation(i ? [rows[0], next] : [next, rows[1]], n)
    }
    return predictive(c[j], c[j + 1], 1).reduce((v, row, y) => v + row.mass * after(y), 0)
  }
  function start(rows, i, n, skipped) {
    const afterFirst = x => {
      const complete = acquired(rows, i, x, n)
      return Math.max(...probabilities.map(p => p[i] * complete + p[1 - i] * skipped))
    }
    return (afterFirst(0) + afterFirst(1)) / 2
  }
  function continuation(rows, n) {
    if (!n) return Math.max(final(rows[0]), final(rows[1]))
    const key = n + '/' + rows[0].join(',') + '/' + rows[1].join(',')
    if (!memo.has(key)) {
      const skipped = continuation(rows, n - 1)
      const a = start(rows, 0, n - 1, skipped), b = start(rows, 1, n - 1, skipped)
      const offers = probabilities.map(([pa, pb]) => pa * a + pb * b)
      memo.set(key, Math.max(...offers))
    }
    return memo.get(key)
  }
  return (roles, counts, future, labels, tick) => {
    const rows = roles.map(s => counts[s])
    const skipped = continuation(rows, future)
    const quotes = table(roles, s => {
      const i = roles.indexOf(s)
      if (tick % 4 === 0) return roundedQuote(start(rows, i, future, skipped) - skipped)
      const first = labels[s][tick - 2]
      if (tick % 4 === 2 && first !== null) return roundedQuote(acquired(rows, i, Number(first), future) - skipped)
      return 0
    })
    return { baseline: roundedQuote(skipped), quotes }
  }
}
const sharedValues = buildSharedModel()

function price(scopes, labels, scores, version) {
  assert.ok(scopes.length === 2 && scopes[0] !== scopes[1])
  const tick = labels[scopes[0]].length
  assert.ok(tick >= 0 && tick < 32)
  const completed = Math.floor(tick / 4), futureBlocks = 7 - completed
  const counts = table(scopes, s => {
    const row = labels[s]
    assert.ok(Number.isFinite(scores[s]) && Array.isArray(row) && row.length === tick
      && Array.from(row).every(y => y === null || typeof y === 'boolean'))
    const cells = [0, 0, 0, 0]
    for (let k = 0; k < completed; k++) {
      const x = row[4 * k], y = row[4 * k + 2]
      if (x !== null && y !== null) cells[2 * Number(x) + Number(y)]++
    }
    return cells
  })
  const [left, right] = scopes
  if (version === 'pair-budget.v1') {
    assert.ok(labels[left].every((x, t) => x === null || labels[right][t] === null), 'shared pairs require action-only labels')
  }
  const greedy = scores[right] > scores[left] ? right : left
  const laws = table(scopes, s => independentActionLaw(scopes, s).probabilities)
  const values = version === 'pair-budget.v1'
    ? sharedValues(scopes, counts, futureBlocks, labels, tick)
    : { quotes: table(scopes, s => roundedQuote(quote(counts[s], futureBlocks, tick % 4, labels[s][tick - 2]))) }
  const { quotes } = values
  const current = table(scopes, s => scopes.reduce((v, t) => v + laws[s][t] * scores[t], 0))
  const costs = table(scopes, s => round(current[greedy] - current[s]))
  const net = table(scopes, s => {
    const increment = scopes.reduce((v, t) => v + (laws[s][t] - laws[greedy][t]) * quotes[t], 0)
    return round(increment - (current[greedy] - current[s]))
  })
  const other = greedy === left ? right : left
  return { version, tick, futureBlocks, reuseGroups: uses,
    counts, ...values, costs, net, greedy, preferred: net[other] > 0 ? other : greedy }
}

export function priceInvestment(scopes, labels, scores) {
  return price(scopes, labels, scores, 'pair-investment.v1')
}

export function priceShared(scopes, labels, scores) {
  return price(scopes, labels, scores, 'pair-budget.v1')
}
