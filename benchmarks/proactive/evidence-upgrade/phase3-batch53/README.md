# Batch53：未执行业务的证据对账与原生后继试验

本批完成限定构造失败的对账，保留失败费用，并在原 batch50 总预算内完成独立新操作。契约、范围与回滚见[设计文档](../../../../docs/file-collection-nonexecution.md)。

| 证据 | 内容 |
| --- | --- |
| [原反例](before-port.json) | 原实现缺少已证明零业务的结算能力 |
| [源码回归](after-source.json) / [构建回归](after-built-node22.json) | 各 11 项状态与费用断言 |
| [Node24 构造证明](constructor-proof-node24.json) / [Node22 构造证明](constructor-proof-node22.json) | 固定归档构造失败，证明未进入业务路径 |
| [构造故障](constructor-faults.json) | 14 项拒绝错误证明或重建检查 |
| [实际对账](native-failure-reconciliation.json) | 原失败费用 2.3306073 保留，已证实零业务结算 |
| [冻结协议](native-generations-v2.protocol.json) | 同一预算，新操作 generation-study-v2 |
| [独立评分 Node24](independent-native-node24.json) / [Node22](independent-native-node22.json) | 原始预测、概率、物理产物、实际版本及费用独立重算 |
| [评分故障](scoring-faults/results.json) | 8 项：不读取自报评分，篡改产物/预测/概率/世界后验/费用/谱系均被拒绝 |
| [关联回归](related-summary.json) | 16 个脚本、207 项检查 |
| [恢复 Node24](nonexecution-recovery-node24.json) / [Node22](nonexecution-recovery-node22.json) | 新预算及四个原生状态恢复，原始内容不变 |

后继组后续目标 2/2，冻结组 1/2。共享前缀分摊净值分别为 −10.126970165 和 −19.035617735 work-credit，差值 +8.90864757。全部两次采集费用 59.1625879，含第一次失败。此结果是合成机制上的条件分支比较，尚未比较独立预算的完整学习过程，且外层启动器和最终认证未计量；不构成生产优势、总体统计结论或自动晋升依据。

以下命令只读现有证据并写入一个不存在的输出文件；不要重复启动原业务操作：

```powershell
node scripts/score-file-generation-native.mjs benchmarks/proactive/evidence-upgrade/phase3-batch53/native-generations-v2 <new-score.json>
node scripts/audit-file-generation-construction.mjs benchmarks/proactive/evidence-upgrade/phase3-batch50/native-generations-v1 <new-proof.json>
node scripts/replay-file-nonexecution-batch53.mjs <new-recovery.json>
```

历史状态与世代状态恢复另见 `historical-recovery-node22.json`、`historical-recovery-node24.json`、`generation-recovery-node22.json` 和 `generation-recovery-node24.json`。最终汇总由 `scripts/finalize-nonexecution-batch53.mjs` 验证后生成，原 batch50 的失败报告保持不变。
