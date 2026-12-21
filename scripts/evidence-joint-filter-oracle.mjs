// Independent finite-state filter for two roles. A path has six validity
// bits, ordered A1,A2,A3,B1,B2,B3. The observed history can omit any of
// those bits. No policy, training implementation or task fixture is used.
import assert from 'node:assert/strict'

const width = 39
const relations = 13
const unit = 10n ** 14n
const grid = 10n ** 12n
const nearest = (n,d) => n/d + BigInt(2n*(n%d) >= d)
const validScopes = names => Array.isArray(names) && names.length === 2 && names[0] !== names[1]
  && Array.from(names).every(s => typeof s === 'string' && s.length > 0)
const validWord = s => typeof s === 'string' && /^[01?]{3}$/.test(s)
const compatible = (mask, bits) => {
  for (let t = 0; t < mask.length; t++) if (mask[t] !== '?' && mask[t] !== bits[t]) return false
  return true
}

// A target's three bits are fair except at its one designated link.
// Each entry is ten times that path's likelihood relative to fair bits.
function factors(self, peer) {
  const pairs = [[self[0],self[1]], [self[0],self[2]], [self[1],self[2]],
    [peer[0],self[1]], [peer[0],self[2]], [peer[1],self[2]]]
  return [13,16,19].flatMap(rate => [10,...pairs.flatMap(([x,y]) =>
    x === y ? [rate,20-rate] : [20-rate,rate])])
}
const paths = Array.from({length:64}, (_,i) => {
  const bits = i.toString(2).padStart(6,'0')
  const a = bits.slice(0,3), b = bits.slice(3)
  const left = factors(a,b), right = factors(b,a)
  const likelihood = new Uint16Array(width*width)
  for (let x=0; x<width; x++) for (let y=0; y<width; y++)
    likelihood[x*width+y] = left[x] * right[y]
  return {a,b,bits,likelihood}
})

// Fixed path coefficients only. Sum states with matching products before
// the long integer multiplication. Complementing all bits preserves every
// match, leaving just 32 distinct path vectors to evaluate.
const buckets = paths.slice(0,32).map(({likelihood}) => {
  const byProduct = new Map()
  for (let i=0; i<likelihood.length; i++) {
    const v = likelihood[i]
    if (!byProduct.has(v)) byProduct.set(v,[])
    byProduct.get(v).push(i)
  }
  return Array.from(byProduct, ([v,states]) => ({factor:BigInt(v),states}))
})

// All sums are integers <= 64 * 19 * 19. Dropping the common denominator
// for a partial observation leaves the joint posterior exactly unchanged.
function evidence(word) {
  const values = new Uint16Array(width*width)
  let count = 0
  for (const {bits,likelihood} of paths) if (compatible(word,bits)) {
    count++
    for (let i=0; i<values.length; i++) values[i] += likelihood[i]
  }
  return {values,count}
}
export function filterLikelihood(a,b,x,y) {
  assert.ok(validWord(a) && validWord(b) && [x,y].every(i => Number.isInteger(i) && i>=0 && i<width))
  const {values,count} = evidence(a+b)
  return values[x*width+y] / (100*count)
}

function prior(kind) {
  assert.ok(['full','local','sparse'].includes(kind))
  const [fair,own,peer] = kind === 'sparse' ? [48n,7n,1n] : kind === 'local' ? [6n,1n,0n] : [12n,1n,1n]
  const p = [fair,...Array(6).fill(own),...Array(6).fill(peer)]
  return {p,retain:19n * (fair + 6n*(own+peer))}
}

// Move one role through the transition kernel and transpose the joint
// table. A second pass updates the other role, restoring orientation.
// Resets never transfer probability between reliability strata.
function advanceRows(state,{p,retain}) {
  const next = Array(width*width)
  for (let i=0; i<width; i++) for (let r=0; r<width; r+=relations) {
    const offset = i*width+r
    let sum = 0n
    for (let j=0; j<relations; j++) sum += state[offset+j]
    for (let j=0; j<relations; j++)
      next[(r+j)*width+i] = retain * state[offset+j] + p[j]*sum
  }
  return next
}
function step(state,word,kernel) {
  const {values} = evidence(word)
  const observed = state.map((m,i) => m*BigInt(values[i]))
  return advanceRows(advanceRows(observed,kernel),kernel)
}
function project(state) {
  const denominator = 100n * state.reduce((sum,m) => sum+m,0n)
  const ratios = Array(64)
  for (let j=0; j<32; j++) {
    let numerator = 0n
    for (const {factor,states} of buckets[j]) {
      let mass = 0n
      for (const i of states) mass += state[i]
      numerator += mass * factor
    }
    ratios[j] = ratios[63-j] = Number(nearest(numerator*unit,denominator))
  }
  return ratios
}
function observations(labels,groups,scopes) {
  assert.ok(validScopes(scopes))
  const rows = scopes.map(s => {
    const ys = labels[s], masks = groups[s]
    assert.ok(Array.isArray(ys) && ys.length === 32 &&
      Array.from(ys).every(y => y === null || typeof y === 'boolean'))
    assert.ok(Array.isArray(masks) && masks.length <= 42 && Array.from(masks).every(validWord))
    const train = Array.from({length:8}, (_,i) => ys.slice(i*4,i*4+3)
      .map(y => y === null ? '?' : String(+y)).join(''))
    return train.concat(masks)
  })
  assert.equal(rows[0].length,rows[1].length)
  return rows[0].map((a,i) => a+rows[1][i])
}

// One caller-owned cursor, bounded to a single 50-group history. Rewinds,
// changed prefixes, swapped scope order and different priors start afresh.
export function makeFilterOracle() {
  let last
  return (labels,groups,scopes=['a','b'],kind='full') => {
    const words = observations(labels,groups,scopes)
    const kernel = prior(kind)
    const resume = last && last.kind === kind && scopes.every((s,j) => s === last.scopes[j])
      && last.words.every((word,i) => words[i] === word)
    const start = resume ? last.words.length : 0
    let state = resume ? last.state : Array.from({length:width*width}, (_,i) =>
      kernel.p[Math.floor(i/width)%relations] * kernel.p[i%relations])
    for (let t=start; t<words.length; t++) state = step(state,words[t],kernel)
    const ratios = start === words.length ? last.ratios : project(state)
    last = {kind,scopes:[...scopes],words,state,ratios}
    return {version:'joint-filter.v1',scopes:[...scopes],groups:words.length,ratios:ratios.slice()}
  }
}
export function fitFilter(labels,groups,scopes=['a','b'],kind='full') {
  return makeFilterOracle()(labels,groups,scopes,kind)
}

// Share only the conditioning step. The two models have different priors,
// likelihood ranges and receipt schema. A partition may concentrate far more
// mass on one word than a pair of directed edges.
export function partitionKind(mode) {
  if (mode === 'partition' || mode === 'partitionSource' || mode === 'partitionReserve') return 'adaptive'
  if (mode === 'partitionFixed') return 'fixed'
  if (mode === 'partitionStable') return 'stable'
  return undefined
}
// Each fair latent bit averages two complementary error products.
// AM-GM bounds the product from below. Combining maximally aligned
// blocks gives the upper extreme at a single six-member block.
const partitionMin = Number(nearest(64n * 15n**3n * unit, 16n**6n))
const partitionMax = Number(nearest(32n * (15n**6n + 1n) * unit, 16n**6n))
export function makeFilterPredictor(scopes,profile) {
  assert.ok(validScopes(scopes))
  assert.deepEqual(profile.scopes,scopes)
  const partition = profile.version === 'signed-partition.v1'
  if (partition) {
    assert.deepEqual(Object.keys(profile).sort(), ['groups','hazards','ratios','scopes','version'])
    const {hazards} = profile
    assert.ok(Array.isArray(hazards) && hazards.length === 3 && Array.from(hazards).every(p =>
      Number.isFinite(p) && p >= 0 && p <= 1 && p === Math.round(p * 1e12) / 1e12))
    assert.ok(Math.abs(hazards.reduce((z,p) => z + Math.round(p * 1e12),0) - 1e12) <= 1)
  } else {
    assert.equal(profile.version,'joint-filter.v1')
    assert.ok(!Object.hasOwn(profile,'hazards'))
  }
  assert.ok(Number.isInteger(profile.groups) && profile.groups >= 8 && profile.groups <= 50)
  assert.ok(Array.isArray(profile.ratios) && profile.ratios.length === 64)
  const lo = partition ? partitionMin : 1e12, hi = partition ? partitionMax : 361e12
  const weights = Array.from(profile.ratios, (v,i) => {
    assert.ok(Number.isSafeInteger(v) && v >= lo && v <= hi && v === profile.ratios[63-i])
    return BigInt(v)
  })
  const error = weights.reduce((z,w) => z+w,0n) - 64n*unit
  assert.ok(error >= -32n && error <= 32n)
  const [a,b] = scopes
  return masks => {
    const u = masks[a], v = masks[b]
    assert.ok(typeof u === 'string' && typeof v === 'string' && u.length === v.length
      && /^[01?]{0,2}$/.test(u) && /^[01?]{0,2}$/.test(v))
    const t = u.length
    const cells = [0n,0n,0n,0n]
    for (let i=0; i<64; i++) {
      const path = paths[i]
      if (compatible(u,path.a) && compatible(v,path.b))
        cells[2*Number(path.a[t])+Number(path.b[t])] += weights[i]
    }
    const z = cells.reduce((sum,v) => sum+v,0n)
    const p = v => Number(nearest(v*grid,z))/1e12
    return {validity:{[a]:p(cells[2]+cells[3]),[b]:p(cells[1]+cells[3])},both:p(cells[3])}
  }
}
export function filterForecast(scopes,profile,masks) {
  return makeFilterPredictor(scopes,profile)(masks)
}
