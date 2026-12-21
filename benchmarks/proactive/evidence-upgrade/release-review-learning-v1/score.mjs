// No policy imports. Reconstruct decisions using public offers and paid outcomes;
// only the scorer may see the labels of unselected candidates.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

export const protocol = JSON.parse(readFileSync(new URL('protocol.json', import.meta.url)));
export const digest = data => createHash('sha256').update(data).digest('hex');
const {tenant, price, periodWeeks, maxReads} = protocol;
const week = 604800000, sunday = 259200000, skip = '@skip';
const keyed = parts => digest(JSON.stringify(parts));
const sum = values => values.reduce((total, value) => total + value, 0);
const near = (a,b) => assert.ok(Number.isFinite(a) && Math.abs(a-b) < 1e-12, 'numeric contract');
const duration = ms => assert.ok(Number.isFinite(ms) && ms >= 0, 'invalid elapsed time');

// The fixed cohorts only contain exact and caret ranges with positive major,
// absences and unsupported comparators. Fail on any unregistered syntax.
function classify(range, version) {
  if (range == null) return 'absent';
  if (range === '>=3.0.0 <4.0.0' || range === '*') return 'unsupported';
  assert.match(range, /^\^?[1-9]\d*\.\d+\.\d+$/);
  if (!range.startsWith('^')) return version === range ? 'allowed' : 'excluded';
  const [a,b,c] = range.slice(1).split('.').map(Number);
  const [x,y,z] = version.split('.').map(Number);
  return x === a && (y > b || (y === b && z >= c)) ? 'allowed' : 'excluded';
}

function truth(w, choice) {
  const candidate = w.candidates.find(c => c.name === choice);
  if (candidate.bytes === null || digest(candidate.bytes) !== candidate.digest) return null;
  const manifest = JSON.parse(Buffer.from(candidate.bytes).toString('utf8'));
  assert.equal(manifest.name, choice);
  assert.equal(manifest.version, candidate.version);
  const range = manifest.dependencies?.[w.provider] ?? null;
  const status = classify(range, w.upstream);
  return {name:choice, upstream:w.upstream, at:w.at, range, status, hit:Number(status === 'excluded')};
}

function visibleFacts(facts, cutoff, arm, at) {
  if (at <= cutoff) return facts;
  if (arm === 'frozen') return facts.filter(r => r.at <= cutoff);
  if (arm === 'reset') return [];
  if (arm !== 'shuffled') return facts;
  const start = facts.findIndex(r => r.at > cutoff);
  if (start === -1) return facts;
  return facts.map((row,i) => {
    const block = start + 4 * Math.floor((i-start)/4);
    if (i < start || block + 4 > facts.length) return row;
    const {hit,range} = facts[block + 3 - (i-block)];
    return {...row,hit,range};
  });
}

// Each prior declaration is tested against the upstream at the next
// assessment. The separate hit transition table prices information.
function forecast(names, upstream, facts) {
  const last = new Map(), observed = [[],[]];
  for (const fact of facts) {
    const prior = last.get(fact.name);
    if (prior) observed[Number(classify(prior.range, fact.upstream) === 'excluded')].push(fact.hit);
    last.set(fact.name, fact);
  }
  const predictions = {[skip]:0};
  for (const name of names) {
    const prior = last.get(name);
    if (!prior) predictions[name] = (1 + sum(facts.map(r => r.hit))) / (2 + facts.length);
    else {
      const bin = Number(classify(prior.range, upstream) === 'excluded');
      predictions[name] = (1 + bin + sum(observed[bin])) / (3 + observed[bin].length);
    }
  }
  return predictions;
}

// Independent backward recurrence using the empirical distribution of bids.
function opportunityCost(bids, weeksLeft, available) {
  const cache = new Map();
  function best(h,k) {
    if (h<=0 || k<=0 || !bids.length) return 0;
    const id = h + '/' + k;
    if (!cache.has(id)) {
      const save = best(h-1,k), spend = best(h-1,k-1);
      cache.set(id, sum(bids.map(b => Math.max(save, b + spend))) / bids.length);
    }
    return cache.get(id);
  }
  return best(weeksLeft,available)-best(weeksLeft,available-1);
}

function bonus(name, upstream, p, facts, recent, weeks, outside) {
  const own = facts.filter(f => f.name === name), outcomes = [[],[]];
  const sameMajor = v => v.split('.')[0] === upstream.split('.')[0];
  for (let i=1; i<own.length; ++i) {
    if (sameMajor(own[i-1].upstream) && sameMajor(own[i].upstream))
      outcomes[own[i-1].hit].push(own[i].hit);
  }
  if (outcomes.some(group => !group.length)) return 0;
  const [miss,hit] = outcomes.map(group => (1 + sum(group))/(2 + group.length));
  let value = 0;
  for (const row of recent) {
    if (!sameMajor(row.upstream) || !Object.hasOwn(row.predictions, name)) continue;
    const alt = Math.max(outside,...Object.entries(row.predictions).filter(([k])=>k!==name).map(([,v])=>v));
    // Compute the regret removed by switching; no gain if both
    // posterior decisions are on the same side of the outside option.
    const adopt = p*hit+(1-p)*miss >= alt;
    const regret = q => Math.max(0,adopt ? alt-q : q-alt);
    value += (p*regret(hit)+(1-p)*regret(miss))/weeks;
  }
  return value;
}

function plan({candidates,at,upstream}, facts, history, arm, probe) {
  const names = candidates.map(c=>c.name).sort();
  const predictions = forecast(names,upstream,facts);
  const periodStart = sunday + Math.floor((at-sunday)/(periodWeeks*week))*periodWeeks*week;
  const weeksLeft = periodWeeks-1-(at-periodStart)/week;
  const reserved = history.filter(r => r.at>=periodStart && r.choice!==skip).length;
  const available = maxReads - reserved;
  assert.ok(available>=0);
  const sampleWeeks = Math.min(24,(at-(history[0]?.at ?? at))/week);
  const recent = history.filter(r=>r.at>=at-24*week);
  const bids = recent.map(r=>Math.max(0, Math.max(...Object.values(r.predictions))-price));
  while (bids.length < sampleWeeks) bids.push(0);
  const marginalCost = opportunityCost(bids,weeksLeft,available);
  const nextMarginalCost = opportunityCost(bids,weeksLeft-1,available-1);
  const bonuses = {};
  for (const name of names) {
    bonuses[name] = arm!=='opportunity' && available>=2 && weeksLeft>0 && sampleWeeks>0
      ? bonus(name,upstream,predictions[name],facts,recent,sampleWeeks,price+nextMarginalCost) : 0;
  }
  const top = score => names.reduce((a,b)=>score(b)>score(a)+1e-12 ? b : a);
  const best = top(n=>predictions[n]);
  let baseChoice = predictions[best] > price+1e-12 ? best : skip;
  let baseReason = baseChoice===skip ? 'price' : 'positive-margin';
  let priorMajor = null;
  if (probe) {
    for (const r of history) if (r.choice!==skip) {
      const major = BigInt(r.upstream.split('.')[0]);
      if (priorMajor===null || major>priorMajor) priorMajor = major;
    }
    if (baseChoice===skip && priorMajor!==null && BigInt(upstream.split('.')[0])>priorMajor) {
      baseChoice = top(n=>predictions[n]);
      baseReason = 'major-change-probe';
    }
  }
  const bid = n => predictions[n] - price + bonuses[n];
  const buyer = top(bid);
  let choice = available && bid(buyer)>1e-12 && bid(buyer)+1e-12>=marginalCost ? buyer : skip;
  if (available && baseReason==='major-change-probe') choice = baseChoice;
  if (arm==='static') choice = available ? names[0] : skip;
  if (arm==='never') choice = skip;
  const reason = !available ? 'period-budget-exhausted' : choice===baseChoice ? baseReason
    : choice===skip ? 'reserve-for-later' : 'decision-information-value';
  return {choice,reason,predictions,probe,priorMajor,allocation:{periodWeeks,maxReads,allocation:probe?'evidence':arm,periodStart,weeksLeft,
    reserved,available,sampleWeeks,sources:recent.map(row=>row.id),marginalCost,nextMarginalCost,bonuses,baseChoice,baseReason}};
}

function audit(row, w, expected, cursor, ids) {
  const {decision:d,grant,reasoningMs,wallMs} = row;
  const {__privacy,...ack} = row.ack;
  assert.equal(__privacy.status,'released');
  assert.equal(__privacy.complete,true);
  const {choice,reason,predictions,allocation} = expected;
  const {provider,at,upstream} = w;
  const candidates = w.candidates.map(({name,version,digest})=>({name,version,digest}));
  const actions = [...candidates.map(c=>c.name),skip];
  const nodeId = 'review1.'+keyed([tenant,provider,at]);
  const unique = id => { assert.ok(!ids.has(id),'duplicate identity'); ids.add(id); };
  assert.match(d.id,/^decision\.[0-9a-f-]{36}$/);
  unique(d.id);
  duration(d.at); duration(reasoningMs); duration(wallMs);
  assert.equal(d.nodeId,nodeId);
  assert.equal(d.taskType,'weekly-release-review');
  const suffix = expected.probe ? '/major-probe.v1' : '';
  assert.equal(d.policyVersion,'transported-release-review.v2/range'+suffix+'/credits.v1/'+allocation.allocation);
  assert.deepEqual(d.budget,{tokens:0,cost:price,wallClockMs:null});
  assert.deepEqual(d.candidates,actions);
  assert.deepEqual(d.predictions,predictions);
  assert.equal(d.chosenModel,choice);
  assert.deepEqual(d.behaviorProbabilities,Object.fromEntries(actions.map(a=>[a,Number(a===choice)])));
  const {allocation:actual,...context} = d.context;
  const prior = expected.probe ? {priorPaidMajor:expected.priorMajor?.toString() ?? null} : {};
  assert.deepEqual(context,{tenant,provider,at,upstream,candidates,price,evaluation:true,evidenceCursor:cursor,reason,...prior});
  for (const field of ['marginalCost','nextMarginalCost']) near(actual[field],allocation[field]);
  for (const [name,b] of Object.entries(allocation.bonuses)) near(actual.bonuses[name],b);
  assert.deepEqual(Object.keys(actual.bonuses).sort(),Object.keys(allocation.bonuses).sort());
  assert.deepEqual({...actual,bonuses:allocation.bonuses,marginalCost:allocation.marginalCost,
    nextMarginalCost:allocation.nextMarginalCost},allocation);
  const binding = {choice,digest:digest(JSON.stringify(d))};
  if (choice===skip) {
    assert.equal(grant,null);
    assert.deepEqual(ack,{...binding,evidenceKind:'not-executed',projection:'not-required',declarationStatus:null});
    return cursor;
  }
  const ref = w.candidates.find(c=>c.name===choice);
  assert.equal(grant.decision,d.id);
  assert.equal(grant.operation,'op1.'+keyed([tenant,nodeId,'read/'+choice+'@'+ref.version]));
  assert.match(grant.attempt,/^attempt\.[0-9a-f-]{36}$/);
  unique(grant.operation); unique(grant.attempt);
  assert.equal(grant.seq,cursor+1);
  duration(grant.elapsed);
  assert.equal(grant.failure,ref.bytes===null ? 'local-member-unavailable' : null);
  assert.deepEqual(grant.bytes,ref.bytes);
  const declarationStatus = truth(w,choice)?.status ?? null;
  const evidenceKind = ref.bytes===null ? 'infrastructure-failure'
    : !declarationStatus || declarationStatus==='unsupported' ? 'capability-failure' : 'tool-completed';
  assert.deepEqual(ack,{...binding,evidenceKind,projection:'recorded',declarationStatus});
  return grant.seq;
}

function metrics() {
  return {windows:0,skipped:0,paid:0,verified:0,infra:0,capability:0,goals:0,cost:0,net:0};
}

export function score(windows, cutoff, arm, rows, {withholdAt=null,probe=arm==='major'} = {}) {
  if (rows) assert.equal(rows.length,windows.length);
  const ids = new Set(), facts = [], history = [];
  const training = metrics(), evaluation = metrics(), trace = [];
  const ms = {gatewayWall:0,reasoning:0,read:0};
  let cursor = 0, errors = 0, targets = 0, unlabelled = 0;
  for (const [index,w] of windows.entries()) {
    const visible = visibleFacts(facts,cutoff,arm,w.at);
    const expected = plan(w,visible,history,probe?'major':arm,probe);
    const {choice,allocation} = expected;
    const row = rows?.[index];
    if (rows) {
      cursor = audit(row,w,expected,cursor,ids);
      ms.gatewayWall += row.wallMs;
      ms.reasoning += row.reasoningMs;
      ms.read += row.grant?.elapsed ?? 0;
    }
    const predictions = row ? row.decision.predictions : expected.predictions;
    const m = w.at<=cutoff ? training : evaluation;
    if (m===evaluation && row) for (const c of w.candidates) {
      const label = truth(w,c.name);
      if (!label || label.status==='unsupported') { unlabelled++; continue; }
      errors += (predictions[c.name]-label.hit)**2;
      targets++;
    }
    m.windows++;
    if (choice===skip) m.skipped++;
    else {
      const label = truth(w,choice);
      m.paid++;
      m.cost += price;
      m.net -= price;
      if (w.candidates.find(c=>c.name===choice).bytes===null) m.infra++;
      else if (!label || label.status==='unsupported') m.capability++;
      else {
        m.verified++;
        m.goals += label.hit;
        m.net += label.hit;
        if (w.at!==withholdAt) facts.push(label);
      }
    }
    history.push({at:w.at,upstream:w.upstream,id:row?.decision.id ?? String(index),choice,predictions});
    trace.push({at:w.at,choice,predictions,reason:expected.reason,bonuses:allocation.bonuses,available:allocation.available});
  }
  ms.otherGatewayTime = ms.gatewayWall-ms.reasoning-ms.read;
  assert.ok(ms.otherGatewayTime>=0);
  return {training,evaluation,lifetimeNet:training.net+evaluation.net,trace,
    ...(rows ? {ms,targets,unlabelled,brier:targets ? errors/targets : null} : {})};
}
