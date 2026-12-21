// Independent renewal audit. Reuse only the standalone JS conditional
// estimator. No production forecasts, action choices, or transition code.
import { horizonPosterior } from './evidence-horizon-oracle.mjs'
import { canInspect, priceGuard } from './evidence-guard-oracle.mjs'

const round = x => Math.round(x * 1e14) / 1e14
const table = (keys, f) => Object.fromEntries(keys.map(k => [k, f(k)]))
const probability = x => Number.isFinite(x) && x >= 0 && x <= 1
export const jointActionMode = mode => mode === 'jointAction' || mode === 'jointActionSource'
const modes = ['adaptive', 'myopic', 'frozen', 'stream', 'source', 'joint', 'reliable', 'reliableSource', 'guard', 'jointAction', 'jointActionSource']
// A stream learns through its rebuilt profile at each group boundary.
// There is no additional hidden inversion state layered on its forecasts.
const fixedOrientation = mode => jointActionMode(mode) || ['frozen', 'stream', 'source', 'joint', 'reliable', 'reliableSource', 'guard'].includes(mode)
const hazards = [.01, .05, .25]

function hypotheses(scopes, profile, masks, tick, open) {
  const source = horizonPosterior({ scopes, profile, masks, tick })
  if (tick !== 2) return { source, alternate: { ...source }, ...(open ? { neutral: { ...source } } : {}) }
  const flipped = table(scopes, s => masks[s].replace(/^[01]/, x => x === '1' ? '0' : '1'))
  const alternate = horizonPosterior({ scopes, profile, masks: flipped, tick })
  if (open) {
    // Removing the first bit preserves any support for the second bit.
    // In general the neutral forecast is not the mean of the two others.
    const hiddenFirst = table(scopes, s => '?' + masks[s].slice(1))
    const neutral = horizonPosterior({ scopes, profile, masks: hiddenFirst, tick })
    return { source, alternate, neutral }
  }
  return { source, alternate }
}

function mix(p, q, r, u, n) {
  if (q === r) return q
  return u === undefined ? round(p * q + (1 - p) * r) : round(p * q + (1 - p - u) * r + u * n)
}

export function renewalForecast({ scopes, profile, masks, tick, renewal }) {
  const open = renewal.mode === 'open'
  const learnsDuration = renewal.mode === 'duration'
  if (![0, 1, 2].includes(tick) || (!open && !learnsDuration && !modes.includes(renewal.mode))
      || (open && scopes.some(s => !probability(renewal.unrelated?.[s]) || renewal.belief[s] + renewal.unrelated[s] > 1))
      || (learnsDuration && scopes.some(s => durationBelief(renewal.duration?.[s]) !== renewal.belief[s]))
      || scopes.some(s => !probability(renewal.belief[s]) || fixedOrientation(renewal.mode) && renewal.belief[s] !== 1)) {
    throw new RangeError('Invalid renewal forecast')
  }
  const forecasts = hypotheses(scopes, profile, masks, tick, open)
  const { source, alternate, neutral } = forecasts
  const validity = table(scopes, s => mix(renewal.belief[s], source[s], alternate[s], open ? renewal.unrelated[s] : undefined, neutral?.[s]))
  return { validity, ...forecasts }
}

function update(p, q, r, label) {
  if (label === '?' || q === r) return round(.05 + .9 * p)
  const a = p * (label === '1' ? q : 1 - q)
  const b = (1 - p) * (label === '1' ? r : 1 - r)
  if (a + b === 0) throw new RangeError('Impossible observation')
  return round(.05 + .9 * (a / (a + b)))
}

export function advanceRenewal(belief, source, alternate, labels, mode) {
  if (!modes.includes(mode)) throw new RangeError('Unknown renewal mode')
  return table(Object.keys(belief), s => {
    if (![belief[s], source[s], alternate[s]].every(probability) || !['?', '1', '0'].includes(labels[s])) {
      throw new RangeError('Invalid renewal observation')
    }
    return fixedOrientation(mode) ? 1 : update(belief[s], source[s], alternate[s], labels[s])
  })
}

function durationBelief(row) {
  const valid = xs => Array.isArray(xs) && xs.length === hazards.length && Array.from(xs).every(probability)
  if (!valid(row?.mass) || !valid(row?.same) || Math.abs(row.mass.reduce((a, b) => a + b, 0) - 1) >= 1e-12) {
    throw new RangeError('Invalid hazard distribution')
  }
  return round(row.mass.reduce((p, w, i) => p + w * row.same[i], 0))
}

function durationState(scopes, row) {
  const duration = table(scopes, row)
  return { belief: table(scopes, s => durationBelief(duration[s])), duration }
}

export function initialDuration(scopes) {
  return durationState(scopes, () => ({ mass: hazards.map(() => 1 / hazards.length), same: hazards.map(() => .9) }))
}

// Each candidate switching rate has a separate two-state filter. Reweight
// the rates using the probability of the acquired label before switching.
export function advanceDuration(duration, source, alternate, labels) {
  return durationState(Object.keys(duration), s => {
    const y = labels[s], q = source[s], r = alternate[s]
    if (![q, r].every(probability) || !['?', '0', '1'].includes(y)) throw new RangeError('Invalid duration observation')
    durationBelief(duration[s])
    const { mass, same } = duration[s]
    const transition = (p, i) => round(hazards[i] + (1 - 2 * hazards[i]) * p)
    if (y === '?' || q === r) return { mass: [...mass], same: same.map(transition) }
    const left = same.map(p => p * (y === '1' ? q : 1 - q))
    const evidence = same.map((p, i) => left[i] + (1 - p) * (y === '1' ? r : 1 - r))
    const weighted = mass.map((w, i) => w * evidence[i])
    const total = weighted.reduce((a, b) => a + b, 0)
    if (!(total > 0) || evidence.some(x => x === 0)) throw new RangeError('Impossible duration observation')
    const first = round(weighted[0] / total), second = round(weighted[1] / total)
    return {
      mass: [first, second, round(1 - first - second)],
      same: left.map((x, i) => transition(x / evidence[i], i)),
    }
  })
}

// The third hypothesis has its own mass. Do not renormalize the other two
// into a conditional distribution before scoring the next observation.
export function advanceOpenRenewal(belief, unrelated, source, alternate, neutral, labels) {
  const scopes = Object.keys(belief)
  const rows = table(scopes, s => {
    const p = belief[s], u = unrelated[s], y = labels[s]
    const forecasts = [source[s], alternate[s], neutral[s]]
    if (![p, u, ...forecasts].every(probability) || p + u > 1 || !['?', '0', '1'].includes(y)) {
      throw new RangeError('Invalid open renewal observation')
    }
    let mass = [p, 1 - p - u, u]
    if (y !== '?' && source[s] !== alternate[s]) {
      const weighted = mass.map((x, i) => x * (y === '1' ? forecasts[i] : 1 - forecasts[i]))
      const total = weighted.reduce((a, b) => a + b, 0)
      if (!total) throw new RangeError('Impossible observation')
      mass = weighted.map(x => x / total)
    }
    return mass.map(x => round(.025 + .925 * x))
  })
  return { belief: table(scopes, s => rows[s][0]), unrelated: table(scopes, s => rows[s][2]) }
}

const grid = 2 ** 48
const net = p => 10 * p - .2 - .1 - 1 - .4 - .5 * (1 - p)
const hidden = [['?', 1]]
const labels = p => [['0', 1 - p], ['1', p]]

export function priceRenewal({ scopes, profile, masks, changes, tick, reads, renewal, disableReads = false }) {
  const { episode, episodes, mode, belief } = renewal
  const current = renewalForecast({ scopes, profile, masks, tick, renewal })
  if (!Number.isSafeInteger(episode) || !Number.isSafeInteger(episodes)
      || episode < 0 || episode >= episodes || ![0, 1].includes(reads)) {
    throw new RangeError('Invalid renewal episode or allowance')
  }
  if (mode === 'guard') return priceGuard({scopes, profile, masks, changes, tick, reads})
  const [left, right] = scopes
  const joint = jointActionMode(mode)
  if (joint && disableReads) reads = 0
  // Evaluate both registered action laws *before* any observation or draw.
  // With a read, the other action may reveal more complementary evidence.
  // Without one, the entire informational benefit comes from the action.
  const offers = {}
  const preferred = (greedy, values) => {
    const other = greedy === left ? right : left
    return values[other] - values[greedy] > 1e-10 ? other : greedy
  }
  const open = mode === 'open'
  const learnsDuration = mode === 'duration'
  const crosses = (mode === 'adaptive' || open || learnsDuration) && episode + 1 < episodes
  const steps = 3 - tick + (crosses ? 3 : 0)

  // At most six future bits can enter the 32-window history. The only bits
  // that can fall out are in the fixed initial window, so counts suffice.
  const rates = scopes.map(s => {
    const history = changes[s]
    if (!Array.isArray(history) || history.length > 32 || !Array.from(history).every(x => typeof x === 'boolean')) {
      throw new RangeError('Invalid renewal change history')
    }
    return Array.from({ length: steps }, (_, d) => {
      const kept = history.slice(d - 32)
      const positive = kept.filter(Boolean).length
      return Array.from({ length: d + 1 }, (_, k) => (1 + positive + k) / (2 + kept.length + d))
    })
  })
  const allowed = scopes.map(s => [0, 1, 2].map(t => t < 2 && profile[s].supported[t].slice(t + 1, 3).some(Boolean)))
  const forecasts = new Map([[masks[left] + masks[right], current]])
  const groups = new Map()
  let experiment

  // A group receives a single fixed belief. Different terminal observations
  // can lead to the same successor belief and the same continuation values.
  function group(p, futureGrant, noise, duration) {
    const id = [p[left], p[right], futureGrant, noise?.[left], noise?.[right],
      duration?.[left].mass, duration?.[left].same, duration?.[right].mass, duration?.[right].same].join('|')
    if (groups.has(id)) return groups.get(id)
    const memo = new Map()
    function solve(d, a, b, x, y, grant, quotes) {
      const pair = a + b // prefixes always have equal length
      const key = `${d}:${pair}:${x}:${y}:${grant}`
      if (!quotes && memo.has(key)) return memo.get(key)
      const t = a.length
      if (!forecasts.has(pair)) forecasts.set(pair, hypotheses(scopes, profile, { [left]: a, [right]: b }, t, open))
      const { source, alternate, neutral } = forecasts.get(pair)
      const qa = mix(p[left], source[left], alternate[left], noise?.[left], neutral?.[left])
      const qb = mix(p[right], source[right], alternate[right], noise?.[right], neutral?.[right])
      const ca = rates[0][d][x], cb = rates[1][d][y]
      const va = net(ca * qa), vb = net(cb * qb)
      const greedy = vb > va ? right : left
      const share = preferred => Math.floor((preferred === left ? 19 : 1) * grid / 20) / grid
      const first = share(greedy)
      const immediate = first * va + (1 - first) * vb
      if (d + 1 === steps) {
        if (quotes) quotes.none = immediate
        if (joint && quotes) offers.none = table(scopes, s => share(s) * va + (1 - share(s)) * vb)
        memo.set(key, immediate)
        return immediate
      }

      let best = -Infinity
      for (const read of [-1, 0, 1]) {
        if (read !== -1) {
          const model = profile[scopes[read]]
          if (!grant || !(model.reliability ? canInspect(model, read ? b : a) : allowed[read][t])) continue
        }
        const utilities = [va, vb]
        for (const action of [0, 1]) {
          // First enumerate which revisions changed. Condition observed
          // labels only on changed revisions. One action and one read of
          // the same role reveal a single draw from its validity model.
          for (const i of [0, 1]) for (const j of [0, 1]) {
            const w = (i ? ca : 1 - ca) * (j ? cb : 1 - cb)
            const la = i && (action === 0 || read === 0) ? labels(qa) : hidden
            const lb = j && (action === 1 || read === 1) ? labels(qb) : hidden
            for (const [u, pu] of la) for (const [v, pv] of lb) {
              if (!pu || !pv) continue
              let continuation
              if (t === 2) {
                const labels = { [left]: u, [right]: v }
                const next = learnsDuration ? advanceDuration(duration, source, alternate, labels)
                  : open ? advanceOpenRenewal(p, noise, source, alternate, neutral, labels)
                  : { belief: advanceRenewal(p, source, alternate, labels, mode) }
                continuation = group(next.belief, 0, next.unrelated, next.duration)(d + 1, '', '', x + i, y + j, futureGrant)
              } else {
                continuation = solve(d + 1, a + u, b + v, x + i, y + j, read === -1 ? grant : 0)
              }
              utilities[action] += w * pu * pv * continuation
            }
          }
        }
        const lawValue = s => share(s) * utilities[0] + (1 - share(s)) * utilities[1] - (read < 0 ? 0 : .4)
        let value = lawValue(greedy)
        if (joint) {
          const values = table(scopes, lawValue)
          if (quotes) offers[read < 0 ? 'none' : 'inspect:' + scopes[read]] = values
          value = values[preferred(greedy, values)]
        } else if (t === 2 && futureGrant) {
          // The original cross-group policies can change actions only at
          // a group boundary when the next group has an observation grant.
          const values = table(scopes, lawValue)
          const other = greedy === left ? right : left
          const preferred = values[other] - values[greedy] > 1e-10 ? other : greedy
          if (quotes) experiment = { values, preferred, greedy }
          value = values[preferred]
        }
        if (quotes) quotes[read < 0 ? 'none' : 'inspect:' + scopes[read]] = value
        best = Math.max(best, value)
      }
      memo.set(key, best)
      return best
    }
    groups.set(id, solve)
    return solve
  }

  const returns = {}
  const noise = open ? renewal.unrelated : undefined
  const duration = learnsDuration ? renewal.duration : undefined
  const best = group(belief, Number(crosses), noise, duration)(0, masks[left], masks[right], 0, 0, reads, returns)
  const selected = Object.keys(returns).find(k => best - returns[k] <= 1e-10)
  // Declining now preserves the next grant. The never baseline suppresses
  // both grants but still integrates over feedback from the chosen actions.
  const never = group(belief, 0, noise, duration)(0, masks[left], masks[right], 0, 0, 0)
  if (joint) {
    const va = net(rates[0][0][0] * current.validity[left])
    const vb = net(rates[1][0][0] * current.validity[right])
    const greedy = vb > va ? right : left
    const values = offers[selected]
    experiment = { greedy, preferred: preferred(greedy, values), values }
    return { returns, selected, never, experiment, joint: { version: 'joint-action-observation.v1', offers, committed: selected } }
  }
  return { returns, selected, never, ...(experiment ? { experiment } : {}) }
}
