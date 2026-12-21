// Independent finite-horizon scorer. Each word is a latent four-round trajectory.
const words = Array.from({ length: 16 }, (_, index) => index.toString(2).padStart(4, '0'))
const grid = 2 ** 48

function vector(values, length, valid) {
  return Array.isArray(values) && values.length === length && Array.from(values).every(valid)
}

function conditionals(scopes, profile, masks, tick) {
  if (!vector(scopes, 2, s => typeof s === 'string' && s.length > 0) || scopes[0] === scopes[1]
      || !Number.isInteger(tick) || tick < 0 || tick > 3) {
    throw new RangeError('Expected two distinct scopes and a tick in [0, 3]')
  }
  return scopes.map(scope => {
    const weights = profile?.[scope]?.weights
    const mask = masks?.[scope]
    if (!vector(weights, 16, w => Number.isFinite(w) && w >= 0)
        || Math.abs(weights.reduce((a, b) => a + b, 0) - 1) > 1e-10) {
      throw new RangeError(`Invalid trajectory probabilities for ${scope}`)
    }
    if (typeof mask !== 'string' || mask.length !== tick || /[^01?]/.test(mask)) {
      throw new RangeError(`Invalid trajectory prefix for ${scope}`)
    }
    const cache = new Map()
    return prefix => {
      if (!cache.has(prefix)) {
        const mass = [0, 0]
        const observed = Array.from(prefix)
        for (const [i, word] of words.entries()) {
          // A joint reliability model may use the first two bits to
          // distinguish hypotheses even without a direct edge to bit 3.
          if (observed.every((bit, j) => bit === '?' || word[j] === bit ||
              (!profile[scope].reliability && profile[scope].supported?.[j]?.[prefix.length] === false))) {
            mass[Number(word[prefix.length])] += weights[i]
          }
        }
        const total = mass[0] + mass[1]
        if (!total) throw new RangeError(`Impossible observed prefix for ${scope}`)
        const p = Math.round((mass[1] / total) * 1e14) / 1e14
        cache.set(prefix, [1 - p, p])
      }
      return cache.get(prefix)
    }
  })
}

export function horizonPosterior({ scopes, profile, masks, tick }) {
  const probabilities = conditionals(scopes, profile, masks, tick)
  return Object.fromEntries(scopes.map((scope, i) => [scope, probabilities[i](masks[scope])[1]]))
}

function net(p) {
  return 10 * p - 0.2 - 0.1 - 1 - 0.4 - 0.5 * (1 - p)
}

export function priceHorizon({ scopes, profile, masks, changes, tick, remaining, reads }) {
  const probabilities = conditionals(scopes, profile, masks, tick)
  const end = tick + remaining
  if (!Number.isInteger(remaining) || remaining < 1 || end > 4 || ![0, 1].includes(reads)) {
    throw new RangeError('Invalid horizon or inspection budget')
  }
  const histories = scopes.map(scope => {
    const history = changes?.[scope]
    const supported = profile[scope].supported
    if (!Array.isArray(history) || history.length > 32 || !Array.from(history).every(x => typeof x === 'boolean')
        || (supported !== undefined && !vector(supported, 4, row => vector(row, 4, x => typeof x === 'boolean')))) {
      throw new RangeError(`Invalid change history or support matrix for ${scope}`)
    }
    // During these four rounds only pre-existing samples can fall out of the window.
    return Array.from({ length: remaining }, (_, depth) => {
      const prior = history.slice(depth - 32)
      const positives = prior.filter(Boolean).length
      return {
        rate: added => (1 + positives + added) / (2 + prior.length + depth),
        eligible: tick + depth + 1 < end
          && (supported === undefined || supported[tick + depth].slice(tick + depth + 1, end).some(Boolean)),
      }
    })
  })
  const cache = new Map()
  function visit(prefix, positives, budget) {
    const key = `${prefix[0]}|${prefix[1]}|${positives[0]}|${positives[1]}|${budget}`
    if (cache.has(key)) return cache.get(key)
    const depth = prefix[0].length - tick
    const rates = histories.map((history, i) => history[depth].rate(positives[i]))
    const validity = probabilities.map((posterior, i) => posterior(prefix[i]))
    const scores = rates.map((p, i) => net(p * validity[i][1]))
    const first = Math.floor((scores[1] > scores[0] ? 1 : 19) * grid / 20) / grid
    const actions = [first, 1 - first]
    const immediate = actions[0] * scores[0] + actions[1] * scores[1]
    const returns = { none: immediate }
    if (depth + 1 < remaining) {
      for (const read of [-1, 0, 1]) {
        if (read !== -1 && (!budget || !histories[read][depth].eligible)) continue
        const nextBudget = read === -1 ? budget : 0
        let value = immediate - (read === -1 ? 0 : 0.4)
        for (const [action, chance] of actions.entries()) {
          for (const changed of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
            const weight = rates.reduce((w, p, i) => w * (changed[i] ? p : 1 - p), chance)
            const nextCounts = positives.map((n, i) => n + changed[i])
            const labels = changed.map((bit, i) =>
              bit && (i === action || i === read) ? [['0', validity[i][0]], ['1', validity[i][1]]] : [['?', 1]])
            for (const [a, pa] of labels[0]) for (const [b, pb] of labels[1]) {
              if (!pa || !pb) continue
              const next = visit([prefix[0] + a, prefix[1] + b], nextCounts, nextBudget)
              value += weight * pa * pb * next.returns[next.selected]
            }
          }
        }
        returns[read === -1 ? 'none' : `inspect:${scopes[read]}`] = value
      }
    }
    const best = Math.max(...Object.values(returns))
    const selected = Object.keys(returns).find(k => best - returns[k] <= 1e-10)
    const result = { returns, selected }
    cache.set(key, result)
    return result
  }
  return visit(scopes.map(s => masks[s]), [0, 0], reads)
}
