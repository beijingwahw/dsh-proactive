# Batch55：实际版本的运行结果投递

本批修复文件域缺少可持久化运行结果投递的路径，复用原 `policyOutbox`；没有新增第二套结果队列。能力和回滚契约见[设计文档](../../../../docs/file-outcome-delivery.md)。

- [原始反例](before.json)：12 次真实文件操作、展示尾部 10 条、原待投递队列 0 条。
- [第一次完整检查](after-source.json)：保留发现查询子策略具有独立版本身份时的失败记录。
- [最终源码检查](after-source-v4.json)和[最终 Node22 构建检查](after-built-node22-v2.json)：各 11 项；包含实际目标门禁、消费者提交后失去确认、重复投递和迟到结果。
- [费用完整性检查](cost-integrity-source.json)：同时篡改展示尾部与待投递费用仍被原执行记录核对拒绝。

所有故障夹具保留，用于重启时重算模型、校准、事件、操作与队列状态。新检查使用真实本地文件与固定合成任务/时钟；其中发布夹具的 OS 报告为合成数据，不能用来宣称原生费用或学习收益。

宿主应先开启未来运行的投递，持久化幂等消费结果，确认后再编译后继；查询与业务子策略、试验与线上流量分别保留实际身份。工具完成不会自动晋升为目标收益。

检查命令（夹具目录与报告文件必须尚不存在）：

```powershell
node --import tsx scripts/verify-file-outcome-delivery.mjs --fixtures <new-fixtures> --report <new-report.json>
node --import tsx scripts/verify-file-outcome-delivery.mjs --dist --fixtures <new-built-fixtures> --report <new-built-report.json>
node scripts/replay-file-delivery-batch55.mjs <new-recovery.json>
```

关联回归共 195 项。跨 Node 22/24 共恢复 408 个域状态、5,513 条记录和 97 个发布日志；其中新增投递夹具 114 个状态、487 条记录，保留 83 个待投递事件和 234 个确认锚点。另恢复 5 个真实目标门禁消费者及 10 个已去重业务事件。

新增状态以 [Node24 最终恢复](delivery-recovery-node24-final.json)与 [Node22 恢复](delivery-recovery-node22.json)为准；较早的 `delivery-recovery-node24.json` 在最后一组夹具生成前运行，只覆盖当时的 76 个状态。所有中间报告保留，不把部分清单当完整验收。

最终 `validation-summary.json` 汇总上述结果。全验证注册表未执行。本批没有策略晋升，也没有新的同预算收益结论。
