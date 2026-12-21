// Run: node scripts/verify-release-review-learning-loop.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {protocol, digest, score} from '../benchmarks/proactive/evidence-upgrade/release-review-learning-v1/score.mjs';

const study = new URL('../benchmarks/proactive/evidence-upgrade/release-review-learning-v1/',import.meta.url);
const option = process.argv[2];
assert.ok(process.argv.length===2 || (process.argv.length===3 && option==='--archive')
  || (process.argv.length===4 && option==='--record' && process.argv[3]));
const evidenceFile = new URL('traces.json.gz',study);
const archive = option==='--archive' ? JSON.parse(gunzipSync(fs.readFileSync(evidenceFile))) : null;
const tapes = {};
const {tenant,price,periodWeeks,maxReads,mechanism,historical} = protocol;
const start = Date.parse(mechanism.start), week = 604800000;
const synthetic = stream => Object.entries(stream).map(([i,codes])=>{
  const provider = 'lib';
  const candidates = [...codes].map((code,j)=>{
    const name = j===0 ? 'a' : 'b', version = '1.0.'+i;
    const range = code==='1' ? '^1.0.0' : code==='u' ? '*' : '^2.0.0';
    const raw = Buffer.from(JSON.stringify({name,version,dependencies:code==='a' ? {} : {lib:range}}));
    const bytes = code==='m' ? null : code==='d' ? Buffer.from('{}') : raw;
    return {name,version,digest:digest(raw),bytes};
  });
  return {at:start+Number(i)*week,provider,upstream:'2.0.0',candidates};
});

function historicalWindows() {
  const packed = fs.readFileSync(new URL('../phase3-batch95/inputs.json.gz',study));
  assert.equal(digest(packed),historical.sha256);
  const {members,streams} = JSON.parse(gunzipSync(packed));
  assert.deepEqual(Object.keys(streams).sort(),historical.providers);
  return historical.providers.map(provider=>streams[provider].filter(w=>w.candidates.length).map(w=>({
    provider,at:w.at,upstream:w.version,candidates:w.candidates.map(([name,version])=>{
      const ref = members[name+'@'+version], bytes = Buffer.from(ref.bytes,'base64');
      assert.equal(digest(bytes),ref.digest);
      return {name,version,digest:ref.digest,bytes};
    }),
  })));
}

function publish(root,w) {
  const {provider,at,upstream} = w;
  const candidates = w.candidates.map(({name,version,digest,bytes})=>{
    if (bytes) fs.writeFileSync(path.join(root,'members',digest+'.json'),bytes);
    return {name,version,digest};
  });
  fs.writeFileSync(path.join(root,'offers',digest(JSON.stringify([tenant,provider,at]))+'.json'),
    JSON.stringify({schema:'release-offer.v1',tenant,provider,at,upstream,candidates}),{flag:'wx'});
}

function evidence(dataDir, observations) {
  const db = new DatabaseSync(path.join(dataDir,'release-review-v1.sqlite'),{readOnly:true});
  try {
    const rows = db.prepare('SELECT * FROM decisions ORDER BY at').all();
    const query = db.prepare('SELECT * FROM grants WHERE decision=?');
    assert.equal(rows.length, observations.length);
    const result = rows.map(({receipt,id,elapsed,tenant:t,at,provider},index)=>{
      const decision = JSON.parse(receipt), grant = query.get(id);
      assert.equal(decision.id,id);
      assert.deepEqual([t,at,provider],[tenant,decision.context.at,decision.context.provider]);
      if (grant?.bytes) grant.bytes = Buffer.from(grant.bytes);
      return {decision,grant:grant ?? null,reasoningMs:elapsed,...observations[index]};
    });
    assert.equal(result.filter(r=>r.grant).length, db.prepare('SELECT COUNT(*) AS n FROM grants').get().n);
    return result;
  } finally { db.close(); }
}

async function runHost(windows, split, allocation, restart) {
  const {openReviewHost} = await import('../benchmarks/proactive/evidence-upgrade/phase3-batch96/cordis-host.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'release-loop-'));
  const catalogRoot = path.join(root,'catalog'), dataDir = path.join(root,'data');
  for (const area of ['offers','members']) fs.mkdirSync(path.join(catalogRoot,area),{recursive:true});
  const probeMajorChanges = allocation==='major';
  const open = () => openReviewHost({catalogRoot,dataDir,probeMajorChanges,
    reviewBudget:{periodWeeks,maxReads,allocation:probeMajorChanges?'evidence':allocation}});
  const observed = [];
  let host;
  try {
    host = await open();
    for (const [i,w] of windows.entries()) {
      if (restart && i && w.at>split && windows[i-1].at<=split) {
        await host.dispose();
        host = await open();
        // Nothing may be re-priced, re-trained or granted a second time.
        const replay = await host.invoke(tenant,windows[i-1].at,w.provider,price);
        assert.deepEqual(replay,observed[i-1].ack);
      }
      publish(catalogRoot,w);
      if (i===0) {
        await assert.rejects(host.invoke(tenant,w.at,w.provider,0));
        if (fs.existsSync(path.join(dataDir,'release-review-v1.sqlite'))) assert.deepEqual(evidence(dataDir,[]),[]);
      }
      const before = performance.now();
      const ack = await host.invoke(tenant,w.at,w.provider,price);
      observed.push({ack,wallMs:performance.now()-before});
    }
    const before = evidence(dataDir,observed);
    for (const i of new Set([0,windows.length-1])) {
      const w = windows[i];
      assert.deepEqual(await host.invoke(tenant,w.at,w.provider,price),observed[i].ack);
    }
    assert.deepEqual(evidence(dataDir,observed),before);
    return before;
  } finally {
    try { await host?.dispose(); }
    finally { fs.rmSync(root,{recursive:true,force:true,maxRetries:3}); }
  }
}

// The recorded trace contains the actual grant bytes and original receipts.
// Replaying it uses the same independent verifier as the live host run.
async function execute(windows, split, allocation, restart=true) {
  const id = allocation + '/' + Object.keys(tapes).length;
  const rows = archive ? archive[id] : await runHost(windows,split,allocation,restart);
  assert.ok(Array.isArray(rows));
  if (archive) for (const {grant} of rows) {
    if (grant?.bytes!==undefined && grant.bytes!==null) grant.bytes = Buffer.from(grant.bytes,'base64');
  }
  tapes[id] = rows;
  return rows;
}

function failClosed(windows,split,rows) {
  const changes = [
    r => r[0].decision.predictions.a = 0,
    r => r[0].decision.behaviorProbabilities = null,
    r => r[0].decision.behaviorProbabilities = {a:.5,b:.5,'@skip':0},
    r => r[1].decision.context.evidenceCursor = 0,
    r => r[0].decision.context.tenant = 'another',
    r => r[0].decision.budget.cost = 0,
    r => r[1].grant.decision = r[0].decision.id,
    r => r[1].grant.attempt = r[0].grant.attempt,
    r => r[0].grant.bytes[0] ^= 1,
    r => r[2].ack.evidenceKind = 'tool-completed',
    r => r[16].decision.context.allocation.bonuses.a = 0,
    r => r[16].decision.context.allocation.available = 1,
    r => r[16].decision.policyVersion = 'other',
    r => r[17].decision.candidates.pop(),
    r => r[17].grant = null,
  ];
  for (const change of changes) {
    const fake = rows.map(r=>({...structuredClone(r),grant:r.grant && {...r.grant,bytes:Buffer.from(r.grant.bytes)}}));
    change(fake);
    for (const r of fake) r.ack.digest = digest(JSON.stringify(r.decision));
    assert.throws(()=>score(windows,split,'evidence',fake));
  }
  return changes.length;
}

function comparison(windows,cutoff,results) {
  const {evidence,opportunity} = results;
  const controls = {};
  for (const arm of protocol.controls) {
    const {training,evaluation,lifetimeNet} = score(windows,cutoff,arm);
    controls[arm] = {training,evaluation,lifetimeNet};
  }
  const changed = evidence.trace.filter((row,i)=>row.at>cutoff && row.choice!==opportunity.trace[i].choice).length;
  const positive = evidence.trace.filter(row=>row.at>cutoff && Object.values(row.bonuses).some(b=>b>1e-12)).length;
  const summarize = ({trace,...data})=>data;
  return {evidence:summarize(evidence),opportunity:summarize(opportunity),simulatedControls:controls,
    positiveBonusWindows:positive,changedActions:changed,
    evaluationDelta:evidence.evaluation.net-opportunity.evaluation.net,
    lifetimeDelta:evidence.lifetimeNet-opportunity.lifetimeNet};
}

async function paired(windows,cutoff) {
  const results = {};
  for (const arm of protocol.arms) {
    const rows = await execute(windows,cutoff,arm);
    results[arm] = score(windows,cutoff,arm,rows);
  }
  return results;
}

const split = start + 15*week;
const report = {version:protocol.version,protocolSha256:digest(fs.readFileSync(new URL('protocol.json',study))),
  scope:'Constructed witnesses and retrospective replay of archived manifests. No external deployments.',
  mechanism:{},historical:{},automaticPromotion:false,
  ope:{identified:false,reason:'Different actions have zero support under each deterministic behavior policy.'}};

for (const name of ['gain','loss']) {
  const windows = synthetic([...mechanism.prefix,...mechanism[name]]);
  const pair = await paired(windows,split);
  const visible = pair.evidence;
  const hidden = score(windows,split,'evidence',null,{withholdAt:start+16*week});
  assert.deepEqual(visible.trace.slice(0,17),hidden.trace.slice(0,17));
  assert.equal(visible.trace[16].choice,'a');
  assert.equal(pair.opportunity.trace[16].choice,'@skip');
  assert.equal(visible.trace[17].choice,'a');
  assert.equal(hidden.trace[17].choice,'@skip');
  assert.ok(Math.abs(visible.trace[16].bonuses.a-.04518386920293172)<1e-12);
  const contentDelta = visible.evaluation.net-hidden.evaluation.net;
  const summary = comparison(windows,split,pair);
  assert.equal(contentDelta,name==='gain' ? .75 : -.25);
  assert.equal(summary.evaluationDelta,name==='gain' ? 1.75 : -.25);
  report.mechanism[name] = {...summary,contentDelta,withheld:hidden.evaluation};
  if (name==='gain') {
    const continuous = await execute(windows,split,'evidence',false);
    assert.deepEqual(score(windows,split,'evidence',continuous).trace,visible.trace);
    report.mechanism.rejectedMutations = failClosed(windows,split,continuous);
    // Change all unread bytes while preserving the public name and version.
    const altered = synthetic([...mechanism.prefix,...mechanism[name]].map((codes,i)=>[...codes].map((c,j)=>
      visible.trace[i].choice===(j?'b':'a') ? c : c==='1' ? '0' : '1').join('')));
    const alteredRows = await execute(altered,split,'evidence');
    assert.deepEqual(score(altered,split,'evidence',alteredRows).trace,visible.trace);
  }
}
const faults = synthetic(mechanism.faults);
const faultRows = await execute(faults,start+week,'evidence');
const {trace,training,evaluation,lifetimeNet} = score(faults,start+week,'evidence',faultRows);
assert.deepEqual(trace.slice(0,4).map(t=>t.predictions.a),[.5,.5,.5,.5]);
assert.equal(training.infra,1);
assert.equal(training.capability,1);
assert.equal(training.net,-.5);
assert.equal(evaluation.capability,1);
assert.equal(evaluation.goals,1);
assert.ok(evaluation.skipped>0);
report.mechanism.faults = {training,evaluation,lifetimeNet};

for (const windows of historicalWindows()) {
  const cutoff = Date.parse(historical.split);
  const pair = await paired(windows,cutoff);
  const rows = await execute(windows,cutoff,'major');
  const {trace,...probe} = score(windows,cutoff,'major',rows);
  const forced = trace.filter(r=>r.reason==='major-change-probe');
  assert.equal(forced.length,1);
  const masked = score(windows,cutoff,'major',null,{withholdAt:forced[0].at});
  const index = trace.indexOf(forced[0]);
  assert.deepEqual(masked.trace.slice(0,index+1),trace.slice(0,index+1));
  const controls = {};
  for (const arm of ['frozen','reset','shuffled']) {
    const {training,evaluation,lifetimeNet} = score(windows,cutoff,arm,null,{probe:true});
    controls[arm] = {training,evaluation,lifetimeNet};
  }
  const diagnostic = {probe,forced,simulatedControls:controls,maskedEvaluation:masked.evaluation,
    changedActionsAfterMask:trace.filter((r,i)=>r.at>cutoff && r.choice!==masked.trace[i].choice).length,
    contentDelta:probe.evaluation.net-masked.evaluation.net,
    evaluationDelta:probe.evaluation.net-pair.evidence.evaluation.net};
  report.historical[windows[0].provider] = {...comparison(windows,cutoff,pair),diagnostic};
}
const packed = archive ? fs.readFileSync(evidenceFile) : gzipSync(JSON.stringify(tapes,(_key,v)=>
  v?.type==='Buffer' && Array.isArray(v.data) ? Buffer.from(v.data).toString('base64') : v));
const result = {status:'PASS',...report,tracesSha256:digest(packed)};
if (option==='--record') {
  const directory = path.resolve(process.argv[3]);
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory,'traces.json.gz'),packed,{flag:'wx'});
  fs.writeFileSync(path.join(directory,'summary.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
}
if (archive) {
  assert.deepEqual(Object.keys(archive),Object.keys(tapes));
  assert.deepEqual(result,JSON.parse(fs.readFileSync(new URL('summary.json',study))));
}
console.log(JSON.stringify(result,null,2));
