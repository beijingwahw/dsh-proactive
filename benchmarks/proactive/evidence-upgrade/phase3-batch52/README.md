# 主动取证与晋升方案研究

本批复核四项方法，并筛选两篇正式会议论文。完整结论见[研究报告](../../../../docs/proactive-budget-belief-review-2026-12-06.md)，阅读范围与版本见[来源](sources.json)。

[机制脚本](../../../../scripts/run-budget-belief-review.mjs)有六项有限数值检查，分别检验决策状态压缩、跨时间预算竞争、事后信息泄漏、截断概率归一化、样本最大权重及风险保证口径。它们不导入生产学习器、不调用 LLM 或执行新业务，不构成论文复现或业务改善。

- [Node 22 结果](mechanism-node22.json)
- [Node 24 结果](mechanism-node24.json)
- [研究前基线](baseline.json)
- [验收汇总](validation-summary.json)
- [后续工作](progress.json)

复现命令：`node scripts/run-budget-belief-review.mjs --report <新的结果文件>`。报告采用独占创建，避免覆盖历史证据。两个运行时按绝对误差 `1e-12` 比较，保留幂运算末位差异。

本批开始前已完成 [batch50 验收](../phase3-batch50/validation-summary.json)。其原生采集仍未闭合，失败进程费用和业务预约继续保留；本批没有重试或结清该预算。

撤回本批设计不改变生产状态。保留所有旧实现、操作事实、预算及研究记录；继续升级前先完成失败采集对账和原预算内的实际后继试验。
