/**
 * verify-anti-entropy.mjs — WP-03 P0-SYNC：反熵乱序/缺口收敛
 *
 * 证明（对应 P0-SYNC 控制项）：
 * 1. 乱序 3→2→1：因果缺口不推进向量时钟、不虚增读数（无时钟驱动丢失）
 * 2. 缺口不阻塞其他 origin：每个 origin 的水位独立推进
 * 3. 缺口的操作保留在日志中可重传；按 1→2→3 重传后时钟与计数精确收敛
 * 4. 重复投递幂等（不双计）；全量状态兜底（保留窗滑出）仍收敛
 * 5. 增量批次最小化：只发送对端时钟缺失的操作，且按 seq 升序
 * 6. 收敛状态跨重启持久化
 *
 * 运行：npm run build && node scripts/verify-anti-entropy.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DistributedSync, LongTermMemory } from '../dist/index.mjs';

let passed = 0;
let failed = 0;
function ok(condition, label) {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${label}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${label}`);
  }
}
function section(title) {
  console.log(`\n■ ${title}`);
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wp03-anti-entropy-'));
const nodes = [];
function makeNode(name) {
  const memory = new LongTermMemory(path.join(root, `${name}-memory.json`));
  const stateDirectory = path.join(root, `${name}-state`);
  fs.mkdirSync(stateDirectory, { recursive: true });
  const statePath = path.join(stateDirectory, 'sync.json');
  const sync = new DistributedSync(name, memory, statePath, null, 'tenant-a');
  sync.attachCrdtChannel(['counter']);
  const node = { name, memory, statePath, sync };
  nodes.push(node);
  return node;
}
function counterBatch(source, destinationName, seq, clock) {
  const full = source.sync.antiEntropyBatch({});
  const op = full.ops.find((entry) => entry.origin === source.name && entry.seq === seq);
  if (!op) throw new Error(`缺少 ${source.name}#${seq} 的操作`);
  return { from: source.name, clock: clock ?? { ...full.clock }, ops: [op], fullState: false, __to: destinationName };
}
function deliver(destination, batch) {
  const { __to, ...payload } = batch;
  return destination.sync.applyAntiEntropy(payload);
}

try {
  const sourceA = makeNode('ae-src-a');
  const sourceB = makeNode('ae-src-b');
  const dest = makeNode('ae-dst');

  // ═══════════ ① 单批乱序 3→2→1 排序后收敛 ═══════════
  section('① 同一批次乱序 3→2→1（接收端按因果序排序）');

  sourceA.sync.incrementCrdtCounter('counter', 1);
  sourceA.sync.incrementCrdtCounter('counter', 2);
  sourceA.sync.incrementCrdtCounter('counter', 3);
  const fullA = sourceA.sync.antiEntropyBatch({});
  ok(fullA.ops.length === 3 && fullA.ops.every((op) => op.origin === 'ae-src-a'), '源 A 日志含 3 个操作（增量 1/2/3）');
  ok(fullA.ops.map((op) => op.seq).join(',') === '1,2,3', 'antiEntropyBatch 按 seq 升序输出');

  const shuffled = { from: 'ae-src-a', clock: { ...fullA.clock }, ops: [...fullA.ops].reverse(), fullState: false };
  const singleBatch = dest.sync.applyAntiEntropy(shuffled);
  ok(singleBatch.applied === 3 && singleBatch.skipped === 0, '单批乱序投递：3 个操作全部应用（排序后无缺口）');
  ok(dest.sync.antiEntropyClock()['ae-src-a'] === 3, '向量时钟推进到 3');
  ok(dest.sync.crdtRead('counter') === 6, '计数精确收敛到 1+2+3=6');

  // ═══════════ ② 分投 3→2→1：缺口不虚进、不虚增 ═══════════
  section('② 分投 3→2→1：缺口跳过且水位不虚进');

  const gapDest = makeNode('ae-gap-dst');
  deliver(gapDest, counterBatch(sourceA, 'ae-gap-dst', 3));
  ok((gapDest.sync.antiEntropyClock()['ae-src-a'] ?? 0) === 0, '先收到 seq=3：水位保持 0（不假性覆盖缺口）');
  ok(gapDest.sync.crdtRead('counter') === 0, '先收到 seq=3：计数不虚增');

  // B 的操作不被 A 的缺口阻塞（水位按 origin 独立）
  sourceB.sync.incrementCrdtCounter('counter', 4);
  sourceB.sync.incrementCrdtCounter('counter', 5);
  deliver(gapDest, counterBatch(sourceB, 'ae-gap-dst', 1));
  ok(gapDest.sync.antiEntropyClock()['ae-src-b'] === 1 && gapDest.sync.crdtRead('counter') === 4, 'A 缺口期间 B#1 正常应用（跨 origin 水位独立，无时钟驱动丢失）');
  ok((gapDest.sync.antiEntropyClock()['ae-src-a'] ?? 0) === 0, 'B 的推进不影响 A 的水位');

  deliver(gapDest, counterBatch(sourceA, 'ae-gap-dst', 2));
  ok((gapDest.sync.antiEntropyClock()['ae-src-a'] ?? 0) === 0 && gapDest.sync.crdtRead('counter') === 4, '再收到 seq=2 仍跳过（缺 seq=1）');

  deliver(gapDest, counterBatch(sourceA, 'ae-gap-dst', 1));
  ok(gapDest.sync.antiEntropyClock()['ae-src-a'] === 1 && gapDest.sync.crdtRead('counter') === 5, 'seq=1 到达后时钟推进到 1、计数 4+1=5');

  const seq2 = deliver(gapDest, counterBatch(sourceA, 'ae-gap-dst', 2));
  ok(seq2.applied === 1 && gapDest.sync.antiEntropyClock()['ae-src-a'] === 2 && gapDest.sync.crdtRead('counter') === 7, '重传 seq=2 应用，计数 7');
  const seq3 = deliver(gapDest, counterBatch(sourceA, 'ae-gap-dst', 3));
  ok(seq3.applied === 1 && gapDest.sync.antiEntropyClock()['ae-src-a'] === 3 && gapDest.sync.crdtRead('counter') === 10, '重传 seq=3 应用，A 的计数收敛到 6（与源一致）');

  deliver(gapDest, counterBatch(sourceB, 'ae-gap-dst', 2));
  ok(gapDest.sync.antiEntropyClock()['ae-src-b'] === 2 && gapDest.sync.crdtRead('counter') === 15, 'B 重传 seq=2 应用，双 origin 总计数收敛到 15');

  const duplicate = deliver(gapDest, counterBatch(sourceA, 'ae-gap-dst', 3));
  ok(duplicate.applied === 0 && duplicate.skipped === 1 && gapDest.sync.crdtRead('counter') === 15, '重复投递幂等：applied=0、读数不变');
  ok(gapDest.sync.crdtFullState().counter.counts['ae-src-a'] === 6 && gapDest.sync.crdtFullState().counter.counts['ae-src-b'] === 9, 'G-Counter 分量逐 origin 精确（A=6 / B=9）');

  // ═══════════ ③ 增量最小化 ═══════════
  section('③ 增量批次只含对端缺失操作');

  const partial = sourceA.sync.antiEntropyBatch({ 'ae-src-a': 1 });
  ok(partial.ops.length === 2 && partial.ops.every((op) => op.seq > 1), `对端已到 1：批次只含 seq 2/3（实际 ${partial.ops.map((op) => op.seq).join(',')}）`);
  const uptodate = sourceA.sync.antiEntropyBatch({ 'ae-src-a': 3 });
  ok(uptodate.ops.length === 0 && uptodate.fullState === false, '对端已追平：零操作且不降级全量');
  const self = dest.sync.applyAntiEntropy({ from: 'ae-dst', clock: {}, ops: [], fullState: false });
  ok(self.applied === 0 && self.skipped === 0 && self.stateMerged === false, '自发批次被忽略');

  // ═══════════ ④ 全量状态兜底（保留窗滑出） ═══════════
  section('④ 全量状态兜底仍收敛');

  const fallbackDest = makeNode('ae-fallback-dst');
  const fallbackA = fallbackDest.sync.applyAntiEntropy({
    from: 'ae-src-a',
    clock: { 'ae-src-a': 3 },
    ops: fullA.ops,
    fullState: true,
    state: sourceA.sync.crdtFullState(),
  });
  ok(fallbackA.stateMerged === true && fallbackA.applied === 0, '全量兜底标记 stateMerged（操作流不重复应用）');
  ok(fallbackDest.sync.antiEntropyClock()['ae-src-a'] === 3 && fallbackDest.sync.crdtRead('counter') === 6, 'A 全量状态合并后时钟 3、计数 6');

  const fallbackB = fallbackDest.sync.applyAntiEntropy({
    from: 'ae-src-b',
    clock: { 'ae-src-b': 2 },
    ops: [],
    fullState: true,
    state: sourceB.sync.crdtFullState(),
  });
  ok(fallbackB.stateMerged === true, 'B 全量状态合并');
  ok(fallbackDest.sync.crdtRead('counter') === 15 && fallbackDest.sync.antiEntropyClock()['ae-src-b'] === 2, '双 origin 全量兜底后总计数 15、水位 2');

  // ═══════════ ⑤ 收敛状态跨重启持久化 ═══════════
  section('⑤ 反熵水位/计数跨重启恢复');

  gapDest.sync.stop(); // 反熵状态为防抖持久化：stop 同步落盘后才能模拟重启
  const restarted = new DistributedSync('ae-gap-dst', gapDest.memory, gapDest.statePath, null, 'tenant-a');
  ok(restarted.antiEntropyClock()['ae-src-a'] === 3 && restarted.antiEntropyClock()['ae-src-b'] === 2, '重启后向量时钟恢复（A=3 / B=2）');
  ok(restarted.crdtRead('counter') === 15, '重启后计数恢复为 15');
  const afterRestart = restarted.applyAntiEntropy({ from: 'ae-src-a', clock: {}, ops: [fullA.ops[2]], fullState: false });
  ok(afterRestart.applied === 0 && restarted.crdtRead('counter') === 15, '重启后重复操作仍幂等（不双计）');
  restarted.stop();
} finally {
  for (const node of nodes) {
    try {
      node.sync.stop();
    } catch {
      /* 已停止 */
    }
    try {
      node.memory.dispose();
    } catch {
      /* 清理尽力而为 */
    }
  }
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* Windows 句柄延迟释放不阻塞结论 */
  }
}

console.log('\n' + '═'.repeat(60));
if (failed === 0) {
  console.log(`WP03-ANTI-ENTROPY RESULT PASS — assertions ${passed}, passed ${passed}, failed 0`);
} else {
  console.error(`WP03-ANTI-ENTROPY RESULT FAIL — assertions ${passed + failed}, passed ${passed}, failed ${failed}`);
  process.exit(1);
}