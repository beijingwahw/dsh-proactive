# 完整业务后的采集失败

规范原生故障为 `native-failed-complete-v1`，外层进程退出码 7；所有已完成操作保留，费用对账后策略仍拒绝。原生预算为 `native-budget-v1`。

两个 `native-score-node*.json` 独立重算 10 项操作及其费用，`independent-audit-node*.json` 各拒绝 10 种篡改。它是实际 OS 计量下的合成任务故障试验，没有策略收益或持续学习优势声明。

`before-semantic.json` 记录两个失败反例及一个已通过的保护条件。最终回归为 `after-source-final.json` 与 `after-built-node22.json`，每个环境 10 项；较早八项报告保留。`scorer-assumption-counterexample.json` 区分工具完成、合法效果产物与目标失败，保留了独立评分器先失败再修正的证据。

Node 22 与 24 的恢复值逐项相同：222 个状态、4,738 条记录、43 个发布日志及 27 个采集预算根；183 项相关回归通过。恢复、相关回归及最终文件清单见 `validation-summary.json`。契约和回滚见仓库 `docs/file-failed-collection-reconciliation.md`。部分完成／未知收集仍保留预留并禁止自动重试，整体目标仍未完成。
