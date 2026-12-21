# Batch57：独立学习生命周期原生试验

完整说明见[计量与恢复文档](../../../../docs/file-finite-lifecycle-experiment.md)。

- `native-lifecycle-v1/study.json`：事前冻结的六臂、配对任务带、代码摘要、预算及顺序。
- `native-lifecycle-v1/arms/`：每臂自己的训练与评估、原始文件、原始决策、结果消费者、独立业务验收和冻结执行代码。
- `native-lifecycle-v1/budgets/`：六个独立预算，原生请求和 OS 进程树报告，均已关闭。禁止再次启动。
- `independent-node22-final.json`、`independent-node24-final.json`：最终独立重算，全部数值一致；`v1` 报告是加固评分器前的结果。
- `audit-node*-final.json`：各 8 项消费者检查；`audit-node*-v1.json` 保留初始夹具选择错误，`v2` 为修复后的首次通过。
- `score-faults-node*.json`：各 9 项原生评分故障检查，仅使用内存读取覆盖，不修改历史实测文件。
- `recovery-node*.json`：六组的完整状态、费用、原始文件恢复以及重复启动拒绝。
- `validation-summary.json`、`progress.json`：最终验证和下一步边界。

独立复算须使用新的输出文件：

```powershell
node scripts/score-file-finite-lifecycle.mjs --study benchmarks/proactive/evidence-upgrade/phase3-batch57/native-lifecycle-v1 <fresh-report.json>
node scripts/run-file-lifecycle-score-faults.mjs benchmarks/proactive/evidence-upgrade/phase3-batch57/native-lifecycle-v1 <fresh-fault-report.json>
node scripts/replay-file-lifecycle-batch57.mjs <fresh-recovery-report.json>
node scripts/verify-file-lifecycle-audit.mjs --report <fresh-consumer-report.json>
```

新实验需先 `--prepare <new-study-root>` 再 `--launch <new-study-root>`，不得对旧根重启。准备过程和外部测量器不在当前生命周期计量内，不能据此宣称总系统费用已完整覆盖。当前只包含完整、冻结、重置、打乱、静态和禁止查询；禁止查询不是缓存。

此轮的 15/16 对 8/16 及净收益差是单条合成任务流上的实际文件结果。没有模型调用、总体区间、跨任务泛化或自动晋升。所有运行和故障费用保留。
