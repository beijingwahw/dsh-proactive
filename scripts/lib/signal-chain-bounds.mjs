/**
 * Sharp marginal bounds for overlapping two-day windows. Each edge must
 * depend only on its endpoints. A day shared by two windows gets one value.
 * Scores use JS Number, summed in time order and divided once. No epsilon
 * or display rounding is used to decide whether the extrema coincide.
 */
export function signalChainBounds(domains, edges) {
  if (edges.length !== Math.max(0, domains.length - 1) ||
      domains.some(day => !Array.isArray(day) || !day.length ||
        day.some(x => !Number.isInteger(x) || x < 0 || x > 3))) {
    throw new RangeError('Invalid signal chain')
  }

  // Evaluate each pair once, sharing the resulting scores across metrics.
  let eligible = 0, names
  const tables = edges.map((edge, d) => {
    if (edge === null) return null
    eligible++
    return domains[d].map(a => domains[d + 1].map(b => {
      const scores = edge(a, b)
      const keys = Object.keys(scores)
      names ??= keys
      if (keys.length !== names.length ||
          names.some(k => !Object.hasOwn(scores, k) || !Number.isFinite(scores[k]))) {
        throw new TypeError('Inconsistent or non-finite signal scores')
      }
      return scores
    }))
  })
  if (!eligible) return { eligible: 0, bounds: null }

  // Keep a best prefix per ending value. Strict comparisons break ties in
  // domain order. Backtracking returns the signal values, not array offsets.
  function extreme(name, better) {
    let paths = domains[0].map(value => ({ value, sum: 0 }))
    for (const [d, table] of tables.entries()) {
      paths = domains[d + 1].map((value, j) => {
        let best
        for (const [i, prev] of paths.entries()) {
          const sum = prev.sum + (table === null ? 0 : table[i][j][name])
          if (!Number.isFinite(sum)) throw new RangeError('Signal score overflow')
          if (!best || better(sum, best.sum)) best = { value, sum, prev }
        }
        return best
      })
    }
    const end = paths.reduce((x, y) => better(y.sum, x.sum) ? y : x)
    const witness = []
    for (let p = end; p; p = p.prev) witness.push(p.value)
    return { sum: end.sum, witness: witness.reverse() }
  }

  const bounds = Object.fromEntries(names.map(name => {
    const lo = extreme(name, (x, y) => x < y)
    const hi = extreme(name, (x, y) => x > y)
    const lower = lo.sum / eligible, upper = hi.sum / eligible
    return [name, {
      lower, upper, point: lo.sum === hi.sum ? lower : null,
      lowerWitness: lo.witness, upperWitness: hi.witness,
    }]
  }))
  return { eligible, bounds }
}
