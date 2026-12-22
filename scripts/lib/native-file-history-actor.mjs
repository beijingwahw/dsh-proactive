// The environment sends public task IDs and entropy. It releases source bytes on disk
// only after the query decision is recorded outside this process.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
// The historical protocols keep their frozen distribution. A source run is
// a distinct opt-in protocol and must not silently use an older build.
const {FileChangeDomain} = process.argv[2] === '--adaptive-window-source'
  ? await import('../../src/runtime/file-change-domain.ts')
  : await import('../../dist/index.mjs');

let domain, options, now, task, entropy, permitted, reads;
const input = path.join(process.cwd(), 'input');
const read = fs.readFileSync;
fs.readFileSync = function(file, ...args) {
  if (typeof file === 'string' && path.dirname(path.resolve(file)) === input) {
    const scope = path.basename(file, '.txt');
    assert.ok(permitted.includes(scope), 'unreleased source read: ' + scope);
    reads.push(scope);
  }
  return read.call(this, file, ...args);
};
syncBuiltinESMExports();
const restart = () => {
  const before = domain.snapshot();
  const reopened = new FileChangeDomain({...options, ...(options.informationEntropy ? {informationEntropy:{...options.informationEntropy,
    draw(){throw Error('fresh timing entropy during state recovery');}}} : {}), actionEntropy:{...options.actionEntropy,
    draw(){throw Error('fresh action entropy during state recovery');}}});
  assert.deepEqual(reopened.snapshot(),before);
  domain = new FileChangeDomain(options);
};
const wall = performance.now();
const cpu = process.cpuUsage();
const reply = message => process.send(process.argv[2] === '--adaptive-window-source'
  ? { ...message, actorCpu: process.cpuUsage() } : message);
let pending, single;
function beforeSignalDraw(prior, needed) {
  assert.equal(pending, undefined);
  assert.equal(entropy.pair, undefined);
  return new Promise((resolve, reject) => {
    pending = { resolve, reject, needed };
    reply({ stage: 'signal-prior', taskId: task.id, prior, needed });
  });
}
process.on('disconnect', () => pending?.reject(Error('host disconnected before signal assignment')));
process.on('message', async m => {
  try {
    if (pending) {
      const barrier = pending;
      pending = undefined;
      if (m.stage !== 'signal-grant' || m.taskId !== task.id || barrier.needed !== Object.hasOwn(m, 'pair'))
        return barrier.reject(Error('invalid signal assignment grant'));
      if (barrier.needed) entropy.pair = m.pair;
      barrier.resolve();
      return;
    }
    // Only the single-calendar protocol has this boundary. A signal grant
    // above can resume a plan, but cannot change the chosen release program.
    if (single) {
      assert.equal(m.stage, single.next, 'out-of-order single-calendar request');
      single.next = 'busy';
    }
    if (m.stage === 'open') {
      assert.equal(m.config.pendingReleaseSelection, undefined);
      if (m.singleRoute === true) {
        assert.equal(domain, undefined);
        assert.equal(process.argv[2], '--adaptive-window-source');
        assert.equal(m.signalBarrier, true);
        assert.equal(m.config.informationEntropy?.sourceId, 'paired-query-tape.v1');
        assert.equal(fs.existsSync(path.join(process.cwd(), 'state.json')), false);
        single = { next: 'plan', completed: 0 };
      }
      permitted = m.config.scopes;
      reads = [];
      options = {...m.config, root:process.cwd(), now:()=>now,
        ...(single ? { pendingReleaseSelection: true } : {}),
        ...(m.signalBarrier ? { beforeSignalDraw } : {}),
        ...(m.config.informationEntropy ? {informationEntropy:{...m.config.informationEntropy,
          draw(id){ assert.equal(id,task.id); assert.ok(Number.isSafeInteger(entropy.pair)); return entropy.pair; }}} : {}),
        actionEntropy:{method:'host-uniform-48.v1', sourceId:'natural-file-action-tape.v1',
          draw(id,stage){assert.equal(id,task.id); return entropy[stage];}}};
      now = 10000;
      domain = new FileChangeDomain(options);
      reply({opened:true});
    } else if (m.stage === 'select-release') {
      assert.equal(single?.completed, 10);
      assert.deepEqual(Object.keys(m).sort(), ['stage', 'version', ...(m.windowTransfer ? ['windowTransfer'] : [])]);
      permitted=[]; reads=[];
      const selectedRelease = domain.selectReleaseTrial(m.version, m.windowTransfer);
      options.signalTrial = selectedRelease;
      if (m.windowTransfer) options.windowTransfer = m.windowTransfer;
      delete options.pendingReleaseSelection;
      // Verify the committed checkpoint with draws disabled and no file
      // inputs released. Only the ordinary recovery path can admit evaluation.
      restart();
      assert.deepEqual(reads, []);
      single.next = 'plan';
      reply({selectedRelease, ...(m.windowTransfer ? {windowTransfer:domain.snapshot().config.windowTransfer} : {})});
    } else if (m.stage === 'plan') {
      if (single) {
        const i = single.completed;
        assert.equal(m.task.id, 'window-' + (i + 1));
        assert.equal(m.task.phase, i < 10 ? 'train' : 'eval');
        assert.equal(m.task.remainingTasks, i < 10 ? undefined : 31 - i);
        assert.deepEqual(Object.keys(m.entropy), ['prior']);
      }
      task=m.task; entropy=m.entropy; now=task.windowStart; permitted=[]; reads=[];
      const r=await domain.plan(task);
      if (single) single.next = 'prepare';
      reply({prior:r.decision,query:r.information.decision,queryOperation:r.information.operationId,operation:r.operationId,
        dispatch:r.decision.context.dispatch??null});
    } else if (m.stage === 'prepare') {
      if (process.argv[2] === '--adaptive-window-source') entropy.action=m.actionDraw;
      const s=m.acquired;
      permitted=s===null?[]:[s]; reads=[]; now=task.windowEnd;
      const r=await domain.prepareAction(task.id);
      assert.deepEqual(reads,permitted);
      if (single) single.next = 'execute';
      reply({action:r.decision,queryReads:reads,queryArtifact:s===null?null:
        JSON.parse(read(domain.artifactPath(r.information.operationId),'utf8'))});
    } else if (m.stage === 'execute') {
      if (options.acquisitionRule === 'adaptive-window-budget.v2') {
        assert.equal(m.executeAt, task.windowEnd + 500);
        assert.ok(m.executeAt <= task.deadlineAt);
        now = m.executeAt;
      }
      permitted=m.dispatch==='skip'?options.scopes:[m.chosen]; reads=[];
      await domain.execute(task.id,m.entry);
      if(m.dispatch==='skip'){
        assert.deepEqual(reads,options.scopes);
      } else {
        assert.deepEqual(reads,[m.chosen]);
      }
      const actionReads=m.dispatch==='skip'?[]:reads;
      let verificationReads=m.dispatch==='skip'?reads:[];
      permitted=options.scopes;
      if(m.dispatch!=='skip')reads=[];
      const r=m.dispatch==='skip'
        ?domain.records().find(item=>item.task.id===task.id)
        :domain.settle(task.id);
      if(m.dispatch!=='skip'){
        assert.deepEqual(reads,options.scopes);
        verificationReads=reads;
      }
      assert.equal(Boolean(r?.closure),m.dispatch==='skip');
      const op=domain.operations.get(r.operationId);
      const info=domain.operations.get(r.information.operationId);
      if(m.restart){permitted=[]; restart();}
      if (single) {
        single.completed++;
        single.next = single.completed === 10 ? 'select-release' : single.completed === 31 ? 'close' : 'plan';
      }
      reply({actionReads,verificationReads,...(single ? { execution: r.execution } : {}),
        artifact:op?JSON.parse(read(domain.artifactPath(op.id),'utf8')):null,
        attempts:op?.attempts.map(a=>a.id)??[],queryAttempts:info?.attempts.map(a=>a.id)??[],dispatchSkipped:m.dispatch==='skip',
        verifiedAt:r.observation.at,observedGoal:r.verdict.goalAchieved,reportedNet:r.verdict.netValue,opportunityLoss:r.verdict.opportunityLoss,restarted:m.restart});
    } else if (m.stage === 'close') {
      const used=process.cpuUsage(cpu);
      process.send({node:process.version,wallMs:performance.now()-wall,cpuMs:(used.user+used.system)/1000},
        ()=>process.disconnect());
    } else throw Error('unknown message');
  } catch(e) {
    if (process.connected) process.send({error:e.stack},()=>process.exit(1));
  }
});
