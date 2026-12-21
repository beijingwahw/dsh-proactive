// Independent policy evaluation under the mixture and nine fixed worlds.
// The observer always uses the mixture. A world changes the distribution of
// the observations and rewards, never the policy or its access to the future.
import assert from 'node:assert/strict'
import { horizonPosterior } from './evidence-horizon-oracle.mjs'
import { independentActionLaw } from './lib/file-action-audit.mjs'

const rates = [13n, 16n, 19n]
const words = Array.from({length:16}, (_, i) => i.toString(2).padStart(4, '0'))
const axis = [null, ...Array.from({length:9}, (_, i) => [Math.floor(i/3), i%3])]
const net = p => 10*p - .2 - .1 - 1 - .4 - .5*(1-p)
const byRole = (scopes, fn) => Object.fromEntries(scopes.map((s, i) => [s, fn(s, i)]))
const tolerance = 1e-10

function conditioned(model, rate, i) {
  const mass = model.posterior.slice(7*i, 7*i+7).map(p => BigInt(Math.round(p * 1e12)))
  const denominator = 160n * mass.reduce((a, b) => a+b, 0n)
  assert.ok(denominator > 0n && mass.every(x => x >= 0n))
  const weights = words.map(word => {
    const factors = [10n]
    for (const [a,b] of [[0,1],[0,2],[1,2]]) {
      const match = word[a] === word[b] ? rate : 20n-rate
      factors.push(match, 20n-match)
    }
    const weighted = mass.reduce((n,p,k) => n + p*factors[k], 0n)
    return Number((weighted * 10n**12n + denominator/2n) / denominator) / 1e12
  })
  return {weights, supported:model.supported, reliability:model.reliability}
}

// The second bit can explain away the first bit's apparent predictive
// power when the latter was observed and both incident edges have support.
export function canInspect(model, prefix) {
  const supported = model.supported
  if (prefix.length===0) return supported[0][1] || supported[0][2]
  if (prefix.length===1) return supported[1][2] ||
    (prefix!=='?' && supported[0][1] && supported[0][2])
  return false
}

function maximize(offered, choices) {
  const best = Math.max(...choices.map(k => offered[k][0]))
  return choices.find(k => best-offered[k][0] <= tolerance)
}

export function priceGuard({scopes, profile, masks, changes, tick, reads}) {
  assert.ok(scopes.length===2 && [0,1,2].includes(tick) && [0,1].includes(reads))
  const [left,right] = scopes
  const laws = scopes.map(best => independentActionLaw(scopes,best).probabilities)
  const byRate = byRole(scopes, s => {
    assert.equal(profile[s].posterior.length,21)
    return rates.map((r,i) => conditioned(profile[s], r, i))
  })
  const changeProb = scopes.map(s => {
    const history = changes[s]
    assert.ok(Array.isArray(history) && history.length<=32 && Array.from(history).every(x=>typeof x==='boolean'))
    return Array.from({length:3-tick}, (_,d) => {
      const kept = history.slice(d-32)
      return added => (1+kept.filter(Boolean).length+added)/(2+kept.length+d)
    })
  })
  const forecasts = new Map()
  function predict(a,b) {
    const key = a+b
    if (!forecasts.has(key)) {
      const prefix = {[left]:a,[right]:b}
      const predictWith = values => horizonPosterior({scopes,profile:values,masks:prefix,tick:a.length})
      const conditional = rates.map((_,i) => predictWith(byRole(scopes,s=>byRate[s][i])))
      const mixture = predictWith(profile)
      forecasts.set(key, axis.map(pair => pair
        ? [conditional[pair[0]][left], conditional[pair[1]][right]]
        : [mixture[left], mixture[right]]))
    }
    return forecasts.get(key)
  }

  const memo = new Map()
  function evaluate(a,b,x,y,grant) {
    const key = [a,b,x,y,grant].join('/')
    if (memo.has(key)) return memo.get(key)
    const t = a.length
    const d = t-tick
    const ca = changeProb[0][d](x), cb = changeProb[1][d](y)
    const forecast = predict(a,b)
    const payoffs = forecast.map(([pa,pb]) => [net(ca*pa),net(cb*pb)])
    const law = laws[Number(payoffs[0][1]>payoffs[0][0])]
    const current = payoffs.map(([va,vb]) => law[left]*va + law[right]*vb)
    const offers = {none:current}
    if (t < 2) {
      for (const read of [-1,0,1]) {
        if (read >= 0 && (!grant || !canInspect(profile[scopes[read]], read ? b : a))) continue
        const value = current.map(v => v-(read>=0 ? .4 : 0))
        // Enumerate whether the revisions changed before splitting by
        // label. Unchanged and unobserved revisions advance the same mask
        // but have different effects on the successor's change forecast.
        for (const i of [0,1]) for (const j of [0,1]) for (const action of [0,1]) {
          const prior = (i ? ca : 1-ca) * (j ? cb : 1-cb) * law[scopes[action]]
          const labels = (changed,k) => changed && (read===k || action===k) ? ['0','1'] : ['?']
          for (const u of labels(i,0)) for (const v of labels(j,1)) {
            const next = evaluate(a+u,b+v,x+i,y+j,read<0 ? grant : 0)
            const chance = (bit,p) => bit==='?' ? 1 : bit==='1' ? p : 1-p
            for (const [w,[pa,pb]] of forecast.entries()) {
              const probability = prior*chance(u,pa)*chance(v,pb)
              value[w] += probability*next.chosen[w]
            }
          }
        }
        offers[read<0 ? 'none' : 'inspect:'+scopes[read]] = value
      }
    }
    const keys = Object.keys(offers)
    const eligible = keys.filter(k => k==='none' || offers[k].every((x,w) => x-offers.none[w] > tolerance))
    const selected = maximize(offers,eligible)
    const state = {offers,selected,chosen:offers[selected]}
    memo.set(key,state)
    return state
  }
  const root = capacity => evaluate(masks[left],masks[right],0,0,capacity)
  const {offers,selected} = root(reads)
  const keys = Object.keys(offers)
  const returns = Object.fromEntries(keys.map(k=>[k,offers[k][0]]))
  const deltas = Object.fromEntries(keys.map(k=>[k,offers[k].slice(1).map((v,i)=>v-offers.none[i+1])]))
  const guard = {version:'fixed-law-nine-worlds.v1',deltas,nominal:maximize(offers,keys)}
  return {returns,selected,never:root(0).chosen[0],guard}
}
