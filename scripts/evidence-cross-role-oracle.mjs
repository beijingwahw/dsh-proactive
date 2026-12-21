// Independent replay for two roles. The latent driver of a target is a
// signed link from an earlier position of either role. There are no
// same-window links. Only acquired bits enter the likelihood.
import assert from 'node:assert/strict'
import { independentActionLaw } from './lib/file-action-audit.mjs'
import {makeFilterPredictor,partitionKind} from './evidence-joint-filter-oracle.mjs'

const unit = 10n ** 12n
const rounded = (a, b) => a / b + BigInt(2n * (a % b) >= b)
const prob = n => Number(n) / 1e12
const total = xs => xs.reduce((s, x) => s + x, 0n)
const rates = [13n, 16n, 19n]
const byRole = (scopes, fn) => Object.fromEntries(scopes.map((s, i) => [s, fn(s, scopes[1-i])]))
const validScopes = scopes => Array.isArray(scopes) && scopes.length === 2 && scopes[0] !== scopes[1]
  && Array.from(scopes).every(s => typeof s === 'string' && s.length)
const links = [false, true].flatMap(peer => [[0, 1], [0, 2], [1, 2]].map(([start, end]) => ({peer, start, end})))
const codes = ['00', '01', '10', '11']

// Enumerate a Markov transition matrix separately for each immutable rate.
// No data-dependent row normalization is permitted before comparing rates.
function kernel(local) {
  const prior = [local ? 6n : 12n, ...links.flatMap(({peer}) => local && peer ? [0n, 0n] : [1n, 1n])]
  const retain = 19n * total(prior)
  const transition = prior.map((p, to) => prior.map((_, from) => p + (from === to ? retain : 0n)))
  return {prior, transition}
}
const fullKernel = kernel(false)
const localKernel = kernel(true)

export function fitCross(labels, groups, scopes = ['a','b'], local = false) {
  assert.ok(validScopes(scopes) && typeof local === 'boolean')
  const rows = byRole(scopes, s => {
    const source = labels[s]
    assert.ok(Array.isArray(source) && source.length === 32 &&
      Array.from(source).every(x => x === null || typeof x === 'boolean'))
    const masks = groups[s]
    assert.ok(Array.isArray(masks) && masks.length <= 42 &&
      Array.from(masks).every(x => typeof x === 'string' && /^[01?]{3}$/.test(x)))
    const train = Array.from({length:8}, (_, k) => source.slice(4*k, 4*k+3)
      .map(x => x === null ? '?' : String(+x)).join(''))
    return train.concat(masks)
  })
  assert.equal(rows[scopes[0]].length, rows[scopes[1]].length)
  const {prior,transition} = local ? localKernel : fullKernel
  return byRole(scopes, (target, other) => {
    const observations = rows[target].map((row, n) => links.map(({peer, start, end}) => {
      if (peer && local) return '??'
      return rows[peer ? other : target][n][start] + row[end]
    }))
    const counts = links.map((_, k) => codes.map(pair =>
      observations.reduce((sum, bits) => sum + Number(bits[k] === pair), 0)))
    const joint = rates.flatMap(rate => {
      let state = prior
      for (const row of observations) {
        // A missing endpoint has unit likelihood under either sign.
        const likelihood = [10n, ...row.flatMap(pair => {
          if (pair.includes('?')) return [10n, 10n]
          return pair[0] === pair[1] ? [rate, 20n-rate] : [20n-rate, rate]
        })]
        const observed = state.map((p, i) => p * likelihood[i])
        state = transition.map(weights => total(weights.map((w, i) => w * observed[i])))
      }
      return state
    })
    const scale = total(joint)
    const parts = joint.map(p => rounded(p * unit, scale))
    const largest = joint.reduce((best, p, i) => p > joint[best] ? i : best, 0)
    parts[largest] += unit - total(parts)
    const reliability = rates.map((_, r) => prob(total(parts.slice(13*r, 13*r+13))))
    return {posterior:parts.map(prob), reliability, counts}
  })
}

function posteriorUnits(model) {
  assert.ok(Array.isArray(model.posterior) && model.posterior.length === 39)
  const parts = Array.from(model.posterior, p => {
    assert.ok(Number.isFinite(p) && p >= 0 && p <= 1)
    return BigInt(Math.round(p * 1e12))
  })
  assert.equal(total(parts), unit)
  return parts
}

// Compute unnormalized masses for target labels 0 and 1. Hypotheses whose
// target lies in the observed prefix contribute their likelihood equally
// to both; those ending now contribute a signed prediction.
function forecastFor(model, own, other) {
  const parts = posteriorUnits(model)
  const masses = ['0', '1'].map(y => {
    const sequence = own + y
    const evidence = links.map(({peer, start, end}) => {
      const input = (peer ? other : own)[start], output = sequence[end]
      if (end >= sequence.length || input === '?' || output === '?') return 0
      return input === output ? 1 : -1
    })
    return total(rates.map((rate, r) => {
      const offset = 13*r
      let weight = 10n * parts[offset]
      for (const [i, sign] of evidence.entries()) {
        const same = 10n + BigInt(sign) * (rate - 10n)
        weight += same * parts[offset+1+2*i] + (20n-same) * parts[offset+2+2*i]
      }
      return weight
    }))
  })
  return prob(rounded(masses[1] * unit, total(masses)))
}

function validatePrefix(scopes, masks) {
  assert.ok(validScopes(scopes))
  const tick = masks[scopes[0]]?.length
  assert.ok([0,1,2].includes(tick) && scopes.every(s => typeof masks[s] === 'string'
    && masks[s].length === tick && /^[01?]*$/.test(masks[s])))
  return tick
}

export function crossForecast(scopes, profile, masks) {
  validatePrefix(scopes, masks)
  return byRole(scopes, (s, peer) => forecastFor(profile[s], masks[s], masks[peer]))
}

// Within a group each role keeps its own draw of one of 39 hypotheses.
// For a complete trajectory a directed edge replaces one fair coin.
// The likelihoods below are ratios to that fair coin, in tenths. The
// common factor 1/64 for six fair coins cancels on conditioning.
function factors(own, peer) {
  return rates.flatMap(rate => [10n, ...links.flatMap(edge => {
    const from = (edge.peer ? peer : own)[edge.start]
    return from === own[edge.end] ? [rate, 20n-rate] : [20n-rate, rate]
  })])
}
const paths = Array.from({length: 64}, (_, n) => {
  const bits = n.toString(2).padStart(6, '0')
  const a = bits.slice(0, 3), b = bits.slice(3)
  return {a, b, left: factors(a, b), right: factors(b, a)}
})

// Build the 64 masses once per pricing call. No shared mutable cache of
// user-supplied models. Fitting across groups still uses fitCross above.
function marginalize(scopes, profile) {
  assert.ok(validScopes(scopes))
  const [left, right] = scopes
  const [pa, pb] = scopes.map(s => posteriorUnits(profile[s]))
  const dot = (posterior, ratios) => posterior.reduce((v, p, i) => v + p * ratios[i], 0n)
  const mass = paths.map(row => dot(pa, row.left) * dot(pb, row.right))
  assert.equal(total(mass), 64n * 100n * unit * unit)
  const compatible = (mask, word) => {
    for (let i = 0; i < mask.length; i++) if (mask[i] !== '?' && mask[i] !== word[i]) return false
    return true
  }
  return masks => {
    const t = validatePrefix(scopes, masks)
    const cells = [0n, 0n, 0n, 0n]
    for (const [k, {a, b}] of paths.entries()) {
      if (compatible(masks[left], a) && compatible(masks[right], b)) {
        cells[2 * Number(a[t]) + Number(b[t])] += mass[k]
      }
    }
    const z = total(cells)
    assert.ok(z > 0n)
    const p = n => prob(rounded(n * unit, z))
    const validity = {[left]: p(cells[2] + cells[3]), [right]: p(cells[1] + cells[3])}
    return {validity, both: p(cells[3])}
  }
}

export function exactForecast(scopes, profile, masks) {
  return marginalize(scopes, profile)(masks)
}

const net = p => 10*p - .2 - .1 - 1 - .4 - .5*(1-p)
const events = Array.from({ length: 16 }, (_, k) => [k&1, k>>1&1, k>>2&1, k>>3&1])
const chance = (bit, p) => bit ? p : 1-p

// Evaluate all change and validity outcomes, projecting each outcome
// onto only the observations acquired by the action and the paid read.
// Consequently inspecting the same role twice never samples a second bit.
export function priceCross({scopes, profile, masks, tick, changes, reads, disableReads = false, renewal, draw}) {
  assert.ok(validScopes(scopes) && [0,1,2].includes(tick) && [0,1].includes(reads))
  assert.ok(scopes.every(s => masks[s]?.length === tick))
  const [a, b] = scopes
  const kind = partitionKind(renewal?.mode)
  const reserve = renewal?.mode === 'partitionReserve'
  const conditional = !!kind || ['contingent','contingentSource','contingentSparse','contingentSparseSource'].includes(renewal?.mode)
  const filtered = conditional || ['filter','filterLocal','filterSparse','filterSource'].includes(renewal?.mode)
  if (filtered) assert.equal(profile.version, kind ? 'signed-partition.v1' : 'joint-filter.v1')
  if (kind === 'stable') assert.deepEqual(profile.hazards, [1,0,0])
  if (kind === 'fixed') assert.deepEqual(profile.hazards, [0,1,0])
  const exact = filtered
    ? makeFilterPredictor(scopes,profile)
    : ['marginal', 'marginalSource', 'marginalLocal'].includes(renewal?.mode)
    ? marginalize(scopes, profile) : null
  const laws = byRole(scopes, s => independentActionLaw(scopes, s).probabilities)
  const likelihood = byRole(scopes, s => {
    const history = changes[s]
    assert.ok(Array.isArray(history) && history.length <= 32 &&
      Array.from(history).every(x => typeof x === 'boolean'))
    // New changes occupy the last d slots of the sliding window.
    return Array.from({length: 3-tick}, (_, d) => {
      const retained = history.slice(d-32)
      const successes = retained.filter(Boolean).length
      return k => (1 + successes + k) / (2 + retained.length + d)
    })
  })
  const forecast = new Map()
  const memo = new Map()
  function solve(u, v, x, y, grant) {
    const prefix = u + v
    const id = [prefix, x, y, grant].join('/')
    if (memo.has(id)) return memo.get(id)
    if (!forecast.has(prefix)) {
      const seen = {[a]: u, [b]: v}
      if (exact) {
        const {validity: q, both} = exact(seen)
        // Condition first, then recover the four joint outcomes from the
        // three rounded quantities available to the decision maker.
        const cells = [1 - q[a] - q[b] + both, q[b] - both, q[a] - both, both]
        assert.ok(cells.every(p => p >= 0 && p <= 1))
        forecast.set(prefix, {q, cells})
      } else forecast.set(prefix, {q: crossForecast(scopes, profile, seen)})
    }
    const {q, cells} = forecast.get(prefix)
    const d = u.length - tick
    const ca = likelihood[a][d](x), cb = likelihood[b][d](y)
    const reward = [net(ca * q[a]), net(cb * q[b])]
    const greedy = reward[1] > reward[0] ? b : a
    const other = greedy === a ? b : a
    const future = u.length < 2
    const options = future && grant ? [-1, 0, 1] : [-1]
    const returns = {}, offers = {}, preferences = {}
    const branches = conditional ? byRole(scopes,()=>({})) : null
    // Price dropout before seeing either bit. With the grant forfeited the
    // ordinary action still supplies its observation. Keep the SAME action,
    // not the best action or the value of waiting with the grant intact.
    const dropout = reserve && future && grant ? solve(u,v,x,y,0).branches : null
    for (const read of options) {
      const key = read < 0 ? 'none' : 'inspect:' + scopes[read]
      const utility = [...reward]
      if (future) for (const [i, j, w, z] of events) {
        const changed = chance(i, ca) * chance(j, cb)
        const p = cells ? changed * cells[2*w+z] : changed * chance(w, q[a]) * chance(z, q[b])
        if (!p) continue
        for (const action of [0, 1]) {
          const left = i && (action === 0 || read === 0) ? w : '?'
          const right = j && (action === 1 || read === 1) ? z : '?'
          const child = solve(u + left, v + right, x+i, y+j, read < 0 ? grant : 0)
          utility[action] += p * child.best
        }
      }
      const cost = read < 0 ? 0 : .4
      if (conditional) {
        for (const j of [0,1]) if (read!==j) {
          const s = scopes[j], ordinary = utility[j] - cost
          branches[s][key] = dropout && read >= 0
            ? (ordinary + dropout[s].none - cost) / 2 : ordinary
        }
        continue
      }
      const values = byRole(scopes, s => laws[s][a] * utility[0] + laws[s][b] * utility[1] - cost)
      offers[key] = values
      preferences[key] = values[other] - values[greedy] > 1e-10 ? other : greedy
      returns[key] = values[preferences[key]]
    }
    if (conditional) {
      const chosen=byRole(scopes,(s,peer)=>{
        const key='inspect:'+peer
        return branches[s][key]-branches[s].none>1e-10?key:'none'
      })
      const values=byRole(scopes,s=>laws[s][a]*branches[a][chosen[a]]+laws[s][b]*branches[b][chosen[b]])
      const preferred=values[other]-values[greedy]>1e-10?other:greedy
      const result={best:values[preferred],branches,chosen,experiment:{preferred,greedy,values}}
      memo.set(id,result)
      return result
    }
    const result = {best: Math.max(...Object.values(returns)), returns, offers, greedy, preferences}
    memo.set(id, result)
    return result
  }
  const priced=solve(masks[a], masks[b], 0, 0, disableReads ? 0 : reads)
  if(conditional){
    assert.ok(Number.isSafeInteger(draw)&&draw>=0&&draw<2**48)
    const {experiment,branches,chosen,best}=priced
    const action=draw<independentActionLaw(scopes,experiment.preferred).thresholds[a]?a:b
    const blind=solve(masks[a],masks[b],0,0,0)
    return {returns:branches[action],selected:chosen[action],never:blind.best,experiment,
      contingent:{version:'action-conditioned-read.v1',action,branches,expected:best,
        neverGivenAction:blind.branches[action].none}}
  }
  const {best, returns, offers, greedy, preferences} = priced
  const selected = Object.keys(returns).find(k => best - returns[k] <= 1e-10)
  const never = solve(masks[a], masks[b], 0, 0, 0).best
  const experiment = {greedy, preferred: preferences[selected], values: offers[selected]}
  return {returns, selected, never, experiment, joint: {version: 'joint-action-observation.v1', offers, committed: selected}}
}
