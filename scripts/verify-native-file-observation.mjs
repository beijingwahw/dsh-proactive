// Run: node --import tsx scripts/verify-native-file-observation.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { FileChangeDomain } = await import(process.argv.includes('--dist') ? '../dist/index.mjs' : '../src/runtime/file-change-domain.ts');
await import('./check-optional-file-dispatch.mjs');

if(!process.argv.includes('--dist')){
  await import('./check-file-acquisition-return.mjs');
  await import('./check-native-pair-value.mjs');
  await import('./check-native-history-context.mjs');
}
await import('./check-native-history-receipts.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-window-'));
const input = path.join(root, 'input');
fs.mkdirSync(input);
const set = (s, bytes) => fs.writeFileSync(path.join(input, s + '.txt'), bytes);
const unchanged = Buffer.from('{"version":"1"}\n');
set('root', unchanged);
set('secondary', unchanged);
let now = 10000;
const options = { root, tenantId: 'native-test', scopes: ['root','secondary'], seed: 1, mode: 'full',
  objective: 'change', forecast: 'task-window', information: 'always', informationBudget: 2,
  actionSampling: 'epsilon-uniform-48.v1', now: () => now,
  actionEntropy: { method: 'host-uniform-48.v1', sourceId: 'fixture', draw: () => 2 ** 47 } };
try {
  let domain = new FileChangeDomain(options);
  const reports = [];
  for (const changed of [false, true]) {
    const start = now, id = changed ? 'binary' : 'same';
    const r = await domain.plan({id, phase:'eval', windowStart:start, windowEnd:start+1000, deadlineAt:start+2000});
    const scope = r.information.decision.chosenModel.slice('inspect:'.length);
    if (changed) set(scope, Buffer.from([0,255,128]));
    now += 1000;
    await domain.acquireInformation(id);
    const saved = fs.readFileSync(path.join(root,'state.json'));
    const restored = new FileChangeDomain({...options,actionEntropy:{...options.actionEntropy,draw(){throw Error('fresh entropy during recovery');}}});
    assert.deepEqual(restored.snapshot(), domain.snapshot());
    const state = JSON.parse(saved);
    const q = state.records.at(-1).information.observation;
    assert.equal(q.qualifies, changed);
    assert.deepEqual(Buffer.from(q.bytes,'base64'), changed ? Buffer.from([0,255,128]) : unchanged);
    state.records.at(-1).information.observation.qualifies = !changed;
    fs.writeFileSync(path.join(root,'state.json'), JSON.stringify(state));
    assert.throws(() => new FileChangeDomain(options));
    fs.writeFileSync(path.join(root,'state.json'), saved);
    domain = new FileChangeDomain(options);
    const action = await domain.prepareAction(id);
    assert.equal(action.decision.predictions[scope], Number(changed));
    assert.equal(action.decision.context.informationDecisionId, r.information.decision.id);
    await domain.execute(id, changed ? 'prospective' : 'ordinary');
    const settled = domain.settle(id);
    assert.equal(settled.verdict.goalAchieved, changed);
    assert.equal(settled.verdict.costs.information, 0.4);
    assert.equal(settled.information.attempts,1);
    assert.ok(Math.abs(settled.verdict.netValue - (changed ? 7.9 : -2.6)) < 1e-9);
    assert.deepEqual(new FileChangeDomain(options).snapshot(),domain.snapshot());
    reports.push({scope, changed, forecast:action.decision.predictions[scope], net:settled.verdict.netValue});
    now += 2000;
  }
  assert.equal(domain.informationAllowance().remaining,0);
  const liveRoot=fs.mkdtempSync(path.join(os.tmpdir(),'native-host-clock-'));
  try {
    fs.mkdirSync(path.join(liveRoot,'input'));
    for(const s of options.scopes)fs.writeFileSync(path.join(liveRoot,'input',s+'.txt'),unchanged);
    const liveOptions={...options,root:liveRoot,now:undefined};
    const live=new FileChangeDomain(liveOptions);
    const start=Date.now()+500;
    const task={id:'host-clock',phase:'eval',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000};
    const original=await live.plan(task);
    assert.ok(original.decision.at<task.windowStart);
    const scope=original.information.decision.chosenModel.slice('inspect:'.length);
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,task.windowEnd-Date.now())+2));
    fs.writeFileSync(path.join(liveRoot,'input',scope+'.txt'),'actual host bytes');
    await live.prepareAction(task.id);
    await live.execute(task.id,'prospective');
    const settled=live.settle(task.id);
    assert.equal(settled.verdict.goalAchieved,true);
    assert.ok(settled.observation.at>=task.windowEnd&&settled.observation.at<=task.deadlineAt);
    assert.deepEqual(new FileChangeDomain(liveOptions).snapshot(),live.snapshot());
  } finally {fs.rmSync(liveRoot,{recursive:true,force:true});}
  console.log(JSON.stringify({reports,hostClock:'pre-window admission, timely prospective execution and independent verification',recovery:'query-before-dispatch and both fully settled records',tampering:'rejected'}));
} finally {
  fs.rmSync(root, {recursive:true, force:true});
}
