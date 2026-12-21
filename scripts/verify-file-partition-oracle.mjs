// Run: node --import tsx scripts/verify-file-partition-oracle.mjs
// Cross-check a Walsh expansion against independent latent-bit integration.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { partitionPanels } from './file-partition-panel.mjs'
import { train } from './review-file-evidence-reliability.mjs'
import { jointPredictor } from '../src/runtime/file-evidence-joint-filter.ts'
import { makeFilterPredictor } from './evidence-joint-filter-oracle.mjs'
import { planHorizon } from '../src/runtime/file-evidence-horizon.ts'
import { priceCross } from './evidence-cross-role-oracle.mjs'
import { createPartitionProfiler } from '../src/runtime/file-evidence-partition.ts'
import { makePartitionOracle } from './evidence-partition-oracle.mjs'

const modes = ['stable', 'fixed', 'adaptive']
const scopes = ['a', 'b']
const empty = () => ({a: Array(32).fill(null), b: Array(32).fill(null)})
const noGroups = {a: [], b: []}
const unit = 10n ** 14n
const nearest = (n, d) => Number((2n * n + d) / (2n * d))
const oracle = makePartitionOracle()
const runtime = createPartitionProfiler()
let compared = 0, analytic = 0, invalid = 0

function compare(labels, groups, kind, roles = scopes) {
  const got = runtime(roles, labels, groups, kind)
  const expected = oracle(labels, groups, roles, kind)
  assert.deepEqual(got, expected)
  assert.equal(got.groups, 8 + groups[roles[0]].length)
  assert.deepEqual(got.ratios, [...got.ratios].reverse())
  assert.ok(got.ratios.every(x => Number.isSafeInteger(x) && x > 0))
  assert.ok(Math.abs(got.ratios.reduce((a, b) => a + b) - 64e14) <= 32)
  assert.ok(got.hazards.every(p => Number.isFinite(p) && p >= 0 && p <= 1))
  assert.ok(Math.abs(got.hazards.reduce((a, b) => a + b) - 1) <= 1.5e-12)
  if (kind === 'stable') assert.deepEqual(got.hazards, [1, 0, 0])
  if (kind === 'fixed') assert.deepEqual(got.hazards, [0, 1, 0])
  compared++
  return got
}

for (const mode of modes) {
  assert.ok(compare(empty(), noGroups, mode).ratios.every(x => x === Number(unit)))
  const repeated = compare({a: Array(32).fill(false), b: Array(32).fill(false)}, noGroups, mode)
  assert.ok(repeated.ratios[0] > 4e14)
  const observed = empty()
  for (const role of scopes) observed[role].fill(false, 0, 3)
  const anchors = {stable: 499050884168537, fixed: 338121433633730, adaptive: 325707488355098}
  assert.equal(compare(observed, noGroups, mode).ratios[0], anchors[mode])
}

// The chance two positions share a block is 1/3. Within one block the
// signed pair correlation is ±(7/8)^2. One visible pair updates its mean
// to the signed prior second moment, then each elapsed reset scales it by
// (1-h). Every unrelated Fourier coefficient integrates to zero by symmetry.
const keep = {stable: [16n], fixed: [15n], adaptive: [16n, 15n, 12n]}
for (const mode of modes) for (const lag of [1, 8]) for (const flipped of [0, 1]) {
  const labels = empty()
  const start = 4 * (8 - lag)
  labels.a[start] = true
  labels.b[start + 2] = !flipped
  const retained = keep[mode].reduce((s, n) => s + n ** BigInt(lag), 0n)
  const corr = 7n ** 4n * retained
  const den = 3n * 8n ** 4n * 16n ** BigInt(lag) * BigInt(keep[mode].length)
  const profile = compare(labels, noGroups, mode)
  for (const [word, ratio] of profile.ratios.entries()) {
    const mismatch = ((word >> 5) ^ word ^ flipped) & 1
    assert.equal(ratio, nearest(unit * (mismatch ? den - corr : den + corr), den))
    analytic++
  }
}

// Two adjacent observations have evidence 1 ± (1-h) E[correlation²].
// This independently checks the relative weights of all three hazards.
for (const sign of [-1n, 1n]) {
  const groups = {a: ['1??', '1??'], b: ['??1', sign === 1n ? '??1' : '??0']}
  const raw = keep.adaptive.map(k => 16n * 3n * 8n ** 4n + sign * k * 7n ** 4n)
  const sum = raw.reduce((s, x) => s + x)
  const p = compare(empty(), groups, 'adaptive')
  assert.deepEqual(p.hazards, raw.map(n => nearest(n * 10n ** 12n, sum) / 1e12))
  analytic += raw.length
}

// A middle position stays hidden throughout two relationship reversals.
// The first/last path ratio changes direction on freshly acquired evidence.
const history = {a: [], b: []}
for (const expectedSign of [1, -1, 1]) {
  for (let i = 0; i < 6; i++) {
    history.a.push(i % 2 ? '1??' : '0??')
    history.b.push((i % 2 === 1) === (expectedSign === 1) ? '??1' : '??0')
  }
  const p = compare(empty(), history, 'adaptive')
  assert.equal(Math.sign(p.ratios[0] - p.ratios[1]), expectedSign)
  assert.deepEqual(createPartitionProfiler()(scopes, empty(), history), p)
}

const labels = {a: Array.from({length: 32}, (_, i) => i % 3 === 0 ? true : null), b: Array(32).fill(null)}
const sparse = {a: ['1??', '10?'], b: ['?0?', '??1']}
for (const mode of [...modes, 'stable']) {
  const prefix = compare(labels, noGroups, mode)
  const padded = structuredClone(labels)
  for (const role of scopes) for (let i = 3; i < 32; i += 4) padded[role][i] = true
  assert.deepEqual(compare(padded, noGroups, mode), prefix)
  const resumed = compare(labels, sparse, mode)
  assert.deepEqual(resumed, createPartitionProfiler()(scopes, labels, sparse, mode))
  resumed.ratios[0] = -1
  resumed.hazards[0] = NaN
  resumed.scopes.reverse()
  compare(labels, sparse, mode)
  const changed = structuredClone(sparse)
  changed.a[0] = '0??'
  compare(labels, changed, mode)
  assert.deepEqual(compare(labels, noGroups, mode), prefix)
  compare(labels, sparse, mode, ['b', 'a'])
}

// Include the last allowed evaluation group and many partial visibility masks.
const group = n => n.toString(3).padStart(3, '0').replaceAll('2', '?')
const longest = {
  a: Array.from({length: 42}, (_, i) => group(i % 27)),
  b: Array.from({length: 42}, (_, i) => group((i * 19 + 7) % 27))
}
for (const mode of modes) compare(labels, longest, mode)
const latest = compare(labels, longest)
for (const [roles, ys, xs, mode] of [
  [['a', 'a'], labels, sparse], [['b', 'missing'], labels, sparse],
  [scopes, {a: Array(32), b: labels.b}, sparse],
  [scopes, {a: labels.a.slice(1), b: labels.b}, sparse],
  [scopes, labels, {a: ['bad'], b: ['1??']}],
  [scopes, labels, {a: Array(1), b: ['1??']}],
  [scopes, labels, {a: ['1??'], b: []}],
  [scopes, labels, {a: [...longest.a, '???'], b: [...longest.b, '???']}],
  [scopes, labels, sparse, 'unknown'],
]) {
  assert.throws(() => runtime(roles, ys, xs, mode))
  assert.throws(() => oracle(ys, xs, roles, mode))
  invalid++
}
assert.deepEqual(compare(labels, longest), latest)

// Reject malformed forecasts even when the first moment still looks plausible.
const flat = runtime(scopes,empty(),noGroups)
for(const mutate of [
  p=>p.hazards=[0.1+1e-14,0.2,0.7-1e-14],
  p=>p.hazards=[1,0,1e-10],
  p=>p.hiddenLabels=[],
  p=>{ p.ratios[0]=p.ratios[63]=1e12; p.ratios[1]=p.ratios[62]=199e12 },
  p=>p.version='joint-filter.v1'
]){
  const forged=structuredClone(flat)
  mutate(forged)
  for(const predict of [makeFilterPredictor,jointPredictor])assert.throws(()=>predict(scopes,forged))
  invalid++
}

function sameQuote(x,y){
  if(typeof y==='number')assert.ok(Math.abs(x-y)<1e-9)
  else if(y && typeof y==='object'){
    assert.deepEqual(Object.keys(x).sort(),Object.keys(y).sort())
    for(const key of Object.keys(y))sameQuote(x[key],y[key])
  }else assert.equal(x,y)
}
// With a single later action and one grant, a lost observation still
// costs 0.4 and the agent cannot use the grant again.
const testQuote={scopes,profile:runtime(scopes,labels,sparse),changes:{a:Array(32).fill(true),b:Array(32).fill(true)},
  masks:{a:'1',b:'?'},tick:1,remaining:2,reads:1,draw:0,renewal:{episode:2,episodes:12,mode:'partition',belief:{a:1,b:1}}}
const nominal=planHorizon(testQuote)
const reserve=planHorizon({...testQuote,renewal:{...testQuote.renewal,mode:'partitionReserve'}})
for(const [role,peer] of [['a','b'],['b','a']]){
  const key='inspect:'+peer,full=nominal.contingent.branches[role],safe=reserve.contingent.branches[role]
  sameQuote(safe.none,full.none)
  sameQuote(safe[key],(full[key]+full.none-.4)/2)
}
// An information price can reverse the initial action preference itself.
// A threshold applied after sampling would still choose B here.
const witness={...testQuote,draw:2**47,profile:runtime(scopes,empty(),{a:Array(4).fill('?00'),b:Array(4).fill('??1')}),
  changes:{a:Array.from({length:32},(_,j)=>j<26),b:Array(32).fill(true)},
  renewal:{...testQuote.renewal,episode:4,episodes:5}}
for(const [mode,preferred,a,b] of [['partition','b',6.172304380493,6.646127909905],
  ['partitionReserve','a',6.138966818559,6.012714233150]]){
  const input={...witness,renewal:{...witness.renewal,mode}}
  for(const price of [planHorizon,priceCross]){
    const result=price(input)
    sameQuote(result.experiment,{preferred,greedy:'b',values:{a,b}})
    assert.equal(result.contingent.action,preferred)
  }
}
// Same acquired history and draw, two pricing rules. Only the final
// assertion consults the held-out outcomes of the current and next action.
{
  const design=partitionPanels()
  const sim=JSON.parse(readFileSync(new URL('../benchmarks/proactive/evidence-upgrade/partition-confirmation-v1/simulation.json',import.meta.url)))
  assert.equal(sim.sha256,design.sha256)
  const row=design.panels[1][0],run=sim.batches[1][0]
  const {labels}=train(row,run.training)
  const {tape}=run.scores.partition
  const past={a:[],b:[]}
  for(const s of scopes){
    const acquired=tape.slice(0,28).map((cell,i)=>cell[2]===s||cell[3]===s?row['eval'+s.toUpperCase()][i]:'?')
    for(let g=0;g<9;g++)past[s].push(acquired.slice(g*3,g*3+3).join(''))
    assert.equal(acquired[27],s==='a'?'0':'?')
  }
  const profile=compare(labels,past,'adaptive')
  const draw=tape[28][5]
  assert.equal(draw,36563800288470)
  for(const [mode,preferred,selected,a,b] of [
    ['partition','a','inspect:b',5.588342585896,5.310692509984],
    ['partitionReserve','b','none',5.204258916137,5.290477579997]
  ]){
    const input={...testQuote,profile,draw,masks:{a:'0',b:'?'},renewal:{...testQuote.renewal,episode:9,mode}}
    for(const price of [planHorizon,priceCross]){
      const offer=price(input)
      sameQuote(offer.experiment,{preferred,greedy:'a',values:{a,b}})
      assert.equal(offer.contingent.action,preferred)
      assert.equal(offer.selected,selected)
    }
  }
  // Both roles fail on the final step. Changing the first action wins
  // one goal, avoids one failure and saves the read: 10 + 0.5 + 0.4.
  assert.deepEqual([row.evalA.slice(28,30),row.evalB.slice(28,30)],['00','10'])
}
let quotes=0
for(const mode of ['partition','partitionReserve','partitionSource','partitionStable','partitionFixed']){
  const kind=mode==='partitionStable'?'stable':mode==='partitionFixed'?'fixed':'adaptive'
  const profile=runtime(scopes,labels,mode==='partitionSource'?noGroups:sparse,kind)
  for(const tick of [0,1,2])for(const draw of [0,2**47,2**48-1])for(const disableReads of [false,true]){
    const input={scopes,profile,changes:{a:Array(32).fill(true),b:Array.from({length:32},(_,i)=>i%5!==2)},
      masks:{a:'1?'.slice(0,tick),b:'?0'.slice(0,tick)},tick,remaining:3-tick,draw,reads:1,disableReads,
      renewal:{episode:2,episodes:12,mode,belief:{a:1,b:1}}}
    const actual=planHorizon(input), independent=priceCross(input)
    for(const key of ['experiment','contingent','returns','selected','never'])sameQuote(actual[key],independent[key])
    assert.throws(()=>planHorizon({...input,renewal:{...input.renewal,mode:'contingent'}}))
    quotes++
  }
}

// Optional complete sweep of all 3^6 possible one-group observations.
let masks = 0
if (process.argv.includes('--exhaustive')) {
  for (let i = 0; i < 729; i++) {
    const word = group(i).padStart(6, '0')
    compare(empty(), {a: [word.slice(0, 3)], b: [word.slice(3)]}, 'adaptive')
    masks++
  }
}
console.log(JSON.stringify({status: 'PASS', compared, analytic, invalid, quotes, masks}))
