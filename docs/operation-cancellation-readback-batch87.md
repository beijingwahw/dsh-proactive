# 取消和补查竞争中的已执行事实

2026-12-08。共享操作账本现在可以在本地尝试尚未返回时，接收适配器提供的操作级已完成、已生效或已验证收据。随后到达的传输超时仍会写入该尝试，操作级事实和原始收据继续有效。[账本实现](../src/runtime/operation-ledger.ts)

## 触发条件和修复

复现使用一个带租户和合法发生次数的操作，独占创建文件后从文件内容回读操作身份与数值 17。适配器在取消返回中提供由该内容得到的证据和收据。原实现只要看到操作还在执行，就跳过这次对账。执行方超时后，记录成了“结果未知”，而实际效果文件已经存在。另一个反例先开始补查，在补查返回前开启已获准的第二次尝试，同样会丢失随后到达的肯定结果。第三个反例中，普通状态轮询覆盖了此前同等强度、带原始收据的记录。[修复前的七项语义检验](../benchmarks/proactive/evidence-upgrade/phase3-batch87/before.json)

修复把肯定证据写入操作自身的 reconciled 字段。它可以独立于尝试状态推进；正在执行的尝试依旧由实际完成回调或重启恢复结算。相同强度的新结果仅在补齐既缺失的收据时替换旧证据。取消已受理、待定状态和负面查询都不能替一个仍在执行的尝试结算。适配器必须能提供与该业务操作绑定的可信观察；远端不提供查询或收据时，系统仍需保留未知。现有快照版本和公开方法签名保持兼容。

在 Cordis 初始化路径中，前瞻执行与工具网关持有同一 OperationLedger；修复落在这份账本及其公开 ESM 导出。此次故障注入通过该公开 API 和真实本地文件执行。线上远端适配器是否返回同等级收据取决于各工具能力。

## 验证和回退

七项故障回归从 1/7 提升至 7/7，构建后的 ESM 也是 7/7。回归分别检查实际文件、操作与尝试状态、持久化快照、重复派发次数，以及保存失败时保留的内存事实。原有共享操作回归、策略晋升回归、TypeScript、ESM 构建和公开 ABI 检查均通过。[源码结果](../benchmarks/proactive/evidence-upgrade/phase3-batch87/after.json) · [ESM 结果](../benchmarks/proactive/evidence-upgrade/phase3-batch87/dist-results.json)

```powershell
$b = 'benchmarks/proactive/evidence-upgrade/phase3-batch87'
node --import tsx "$b/cancel-races.mjs"
node --import tsx "$b/cancel-races.mjs" --dist
node --import tsx scripts/verify-shared-operations.mjs
node node_modules/typescript/bin/tsc --noEmit
node scripts/snapshot-public-abi.mjs --check
```

账本源码曾进入历史实验的不可变绑定。现在可在临时源码树加载当时绑定的字节并执行原始评分器，结束后丢弃临时树。批次 80、82、83、84、85 和 86 的原始评分均已重放。对批次 86 另重新执行了全部 18 条无中断流，并和此前保存的重启流做了逐决策比对。[历史入口](../benchmarks/proactive/evidence-upgrade/phase3-batch87/frozen.py)

```powershell
python -B "$b/frozen.py" 85 score.py
python -B "$b/frozen.py" 86 score.py
```

下列补丁只撤回本批账本修改。在隔离副本中已经验证，反向应用可逐字节还原原源码，同一套反例重新出现原有六项失败。必要时在与本批相符的工作树上先检查，再反向应用并重建 ESM；历史运营凭据和归档独立保留。[回滚补丁](../benchmarks/proactive/evidence-upgrade/phase3-batch87/rollback.patch)

```powershell
git -c core.autocrlf=false apply --reverse --check "$b/rollback.patch"
git -c core.autocrlf=false apply --reverse "$b/rollback.patch"
node node_modules/tsdown/dist/run.mjs src/index.ts --format esm --dts
```
