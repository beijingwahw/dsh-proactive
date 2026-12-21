// Exact learner over the 1,539 signed set partitions of six ordered bits.
// The implementation is deliberately independent of the runtime scorer.
import assert from 'node:assert/strict'

const bitCount = 6
const unit = 10n ** 14n
const hazardGrid = 10n ** 12n
const transitionDenominator = 16n
const errorDenominator = 16n
const nearest = (n, d) => n / d + BigInt(2n * (n % d) >= d)
const validScopes = names => Array.isArray(names) && names.length === 2 &&
  names[0] !== names[1] && Array.from(names).every(s => typeof s === 'string' && s.length > 0)
const validWord = word => typeof word === 'string' && /^[01?]{3}$/.test(word)

// Restricted-growth strings enumerate each ordinary set partition once. For
// each block, its first member is the positive sign and every later member
// independently has either sign. This gives 1,539 signed states.
function enumerateStates() {
  const partitions = []
  const grow = (prefix, maximum) => {
    if (prefix.length === bitCount) {
      partitions.push(prefix.slice())
      return
    }
    for (let block = 0; block <= maximum + 1; block++)
      grow(prefix.concat(block), Math.max(maximum, block))
  }
  grow([0], 0)

  const states = []
  for (const partition of partitions) {
    const blocks = []
    const blockCount = Math.max(...partition) + 1
    for (let b = 0; b < blockCount; b++) {
      const members = []
      for (let i = 0; i < bitCount; i++) if (partition[i] === b) members.push(i)
      blocks.push(members)
    }
    const slots = blocks.flatMap(block => block.slice(1))
    const signVariants = 1 << slots.length
    let weight = 4n ** BigInt(blockCount)
    for (const block of blocks) {
      let factorial = 1n
      for (let i = 2; i <= block.length - 1; i++) factorial *= BigInt(i)
      weight *= factorial
    }
    for (let variant = 0; variant < signVariants; variant++) {
      const signs = new Uint8Array(bitCount)
      for (let i = 0; i < slots.length; i++) signs[slots[i]] = (variant >> i) & 1
      states.push({blocks, signs, weight})
    }
  }
  assert.equal(states.length, 1539)
  return states
}

const states = enumerateStates()
const stateWeights = states.map(state => state.weight)
const baseWeight = stateWeights.reduce((sum, weight) => sum + weight, 0n)
const fullWords = Array.from({length: 64}, (_, value) => value.toString(2).padStart(6, '0'))

// For a block, integrate its fresh fair latent bit exactly. A visible member
// contributes 15 for a copy and 1 for an error. An omitted member contributes
// 16. Dividing the two latent-bit terms by two makes the block factor an
// integer and leaves a common 16^6 denominator for every signed partition.
const likelihoodCache = new Map()
function likelihood(word) {
  let cached = likelihoodCache.get(word)
  if (cached !== undefined) return cached
  const factors = new Array(states.length)
  for (let s = 0; s < states.length; s++) {
    const state = states[s]
    let value = 1n
    for (const block of state.blocks) {
      let zero = 1n
      let one = 1n
      for (const i of block) {
        const observed = word[i]
        if (observed === '?') {
          zero *= 16n
          one *= 16n
        } else {
          const bit = observed === '1' ? 1 : 0
          zero *= ((state.signs[i] ^ 0) === bit) ? 15n : 1n
          one *= ((state.signs[i] ^ 1) === bit) ? 15n : 1n
        }
      }
      value *= (zero + one) / 2n
    }
    factors[s] = BigInt(value)
  }
  likelihoodCache.set(word, factors)
  return factors
}

// Group equal likelihood terms for each full six-bit forecast. The grouped
// projection performs only one large-integer multiply per distinct factor.
const fullProjectionGroups = fullWords.map(word => {
  const values = likelihood(word)
  const byValue = new Map()
  for (let i = 0; i < values.length; i++) {
    const key = values[i].toString()
    let group = byValue.get(key)
    if (group === undefined) {
      group = {factor: values[i], states: []}
      byValue.set(key, group)
    }
    group.states.push(i)
  }
  return Array.from(byValue.values())
})

const hazardNumbers = {stable: [0], fixed: [1], adaptive: [0, 1, 2]}
const hazardNumerators = [0n, 1n, 4n]

function observations(labels, groups, scopes) {
  assert.ok(validScopes(scopes))
  const rows = scopes.map(scope => {
    const ys = labels?.[scope]
    const masks = groups?.[scope]
    assert.ok(Array.isArray(ys) && ys.length === 32 &&
      Array.from(ys).every(value => value === null || typeof value === 'boolean'))
    assert.ok(Array.isArray(masks) && masks.length <= 42 && Array.from(masks).every(validWord))
    const train = Array.from({length: 8}, (_, i) => ys.slice(i * 4, i * 4 + 3)
      .map(value => value === null ? '?' : String(+value)).join(''))
    return train.concat(masks)
  })
  assert.equal(rows[0].length, rows[1].length)
  return rows[0].map((left, i) => left + rows[1][i])
}

function freshState(kind) {
  return hazardNumbers[kind].map(() => stateWeights.slice())
}

function cloneState(state) {
  return state.map(row => row === null ? null : row.slice())
}

function step(state, word, kind) {
  const factors = likelihood(word)
  const next = state.map(() => null)
  const active = hazardNumbers[kind]
  for (let ai = 0; ai < active.length; ai++) {
    const h = active[ai]
    const row = state[ai]
    const hazard = hazardNumerators[h]
    const observed = row.map((value, j) => value * factors[j])
    const total = observed.reduce((sum, value) => sum + value, 0n)
    const out = new Array(states.length)
    for (let j = 0; j < states.length; j++) {
      // Evidence is incorporated before the reset kernel. The omitted common
      // transition denominator is 16*baseWeight.
      out[j] = (transitionDenominator - hazard) * observed[j] * baseWeight +
        hazard * total * stateWeights[j]
    }
    next[ai] = out
  }
  return next
}

function project(state, kind) {
  const active = hazardNumbers[kind]
  const totals = state.map(row => row.reduce((sum, value) => sum + value, 0n))
  const total = totals.reduce((sum, value) => sum + value, 0n)
  const predictiveMass = new Array(states.length).fill(0n)
  for (let ai = 0; ai < active.length; ai++) {
    const row = state[ai]
    for (let j = 0; j < states.length; j++) {
      predictiveMass[j] += row[j]
    }
  }
  const denominator = total * (errorDenominator ** BigInt(bitCount))
  const ratios = new Array(64)
  for (let w = 0; w < fullProjectionGroups.length; w++) {
    let numerator = 0n
    for (const group of fullProjectionGroups[w]) {
      let mass = 0n
      for (const index of group.states) mass += predictiveMass[index]
      numerator += mass * group.factor
    }
    ratios[parseInt(fullWords[w], 2)] = Number(nearest(numerator * 64n * unit, denominator))
  }
  return ratios
}

function hazards(state, kind) {
  const totals = state.map(row => row.reduce((sum, value) => sum + value, 0n))
  const total = totals.reduce((sum, value) => sum + value, 0n)
  const masses = [0, 0, 0]
  const active = hazardNumbers[kind]
  for (let i = 0; i < active.length; i++)
    masses[active[i]] = Number(nearest(totals[i] * hazardGrid, total)) / 1e12
  return masses
}

// Keep a bounded set of exact prefix states. Shared prefixes resume directly,
// while rewinds, edits and mode changes select the appropriate cached branch.
export function makePartitionOracle() {
  const cache = new Map()
  const order = []
  const remember = (key, state) => {
    if (cache.has(key)) return
    cache.set(key, cloneState(state))
    order.push(key)
    while (order.length > 256) cache.delete(order.shift())
  }
  return (labels, groups, scopes = ['a', 'b'], kind = 'adaptive') => {
    assert.ok(Object.hasOwn(hazardNumbers, kind))
    const words = observations(labels, groups, scopes)
    const keyAt = t => JSON.stringify([kind, scopes[0], scopes[1], words.slice(0, t)])
    let start = 0
    let state
    for (let t = words.length; t >= 0; t--) {
      const hit = cache.get(keyAt(t))
      if (hit !== undefined) {
        start = t
        state = cloneState(hit)
        break
      }
    }
    if (state === undefined) {
      state = freshState(kind)
      remember(keyAt(0), state)
    }
    for (let t = start; t < words.length; t++) {
      state = step(state, words[t], kind)
      remember(keyAt(t + 1), state)
    }
    const ratios = project(state, kind)
    const posteriorHazards = hazards(state, kind)
    return {
      version: 'signed-partition.v1',
      scopes: scopes.slice(),
      groups: words.length,
      ratios: ratios.slice(),
      hazards: posteriorHazards.slice()
    }
  }
}

