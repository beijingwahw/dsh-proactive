# 面向主动智能的下一步架构

本页把近期研究转成仓库内可验收的工程约束。它不把论文结果当成仓库性能证据。

## 研究判断

1. 主动系统的核心对象正在从保留更多历史转向维护可行动的信念状态。[Beyond Memory: Harnessing Long-Horizon Agents with Explicit Belief States](https://arxiv.org/abs/2610.01415)把长程任务中的关键问题表述为世界状态估计、证据一致性和 belief trapping。仓库因此保留原始收据、未知结果和时间有效期，让预测只能引用冻结凭据。
2. 信息获取应以决策增量和净收益定价。SynAFA 的结果提醒，信息量指标可能与固定决策器效用脱钩。[SynAFA](https://arxiv.org/abs/2609.32301) 与多步贝叶斯实验设计的研究共同支持把后续行动和损失写进报价。[MA-BED](https://arxiv.org/abs/2612.11654) [ARED](https://arxiv.org/abs/2612.11038)
3. 学习信号需要可执行且可核验。Verified Critical Step Optimization 只把策略自己能执行并得到正确结果的替代步骤作为训练信号。[CSO](https://arxiv.org/abs/2602.03412) 仓库采用相同的边界思想，工具完成、Promise 成功和代理自报分数不能直接成为策略收益。
4. 长时系统的主要风险在状态转移、上下文压缩和恢复边界。Self-GC、ProactMem 和状态转移审计都强调可恢复上下文、来源事实与执行状态的绑定。[Self-GC](https://arxiv.org/abs/2607.00692) [ProactMem](https://arxiv.org/abs/2610.36967) [State-Transfer Auditing](https://arxiv.org/abs/2611.23346)

## 当前闭环

```text
observation -> frozen decision receipt and action propensity
            -> tenant/operation/attempt ledger
            -> tool result or explicit unknown
            -> independently verified outcome
            -> original-forecast learning event
            -> time-split and support-checked score
            -> opt-in promotion envelope
            -> confirmed deployment or explicit rollback
```

`FilePolicyPromotionEnvelope` 是文件域的可选证据提供器。它不部署策略，也不改变默认 Cordis 路径。它要求独立评分器同时给出支持域、有效样本量、已知成本、有界回报、效果可识别标志和预注册设计摘要哈希。轨迹哈希、策略版本、任务身份、操作身份和尝试身份均会复核。缺少任一条件时结果是 `unidentifiable`。

## 下一轮实验边界

- 只在文件域使用一个预注册的随机化或明确支持域的比较设计。
- 把实际部署版本写入每条行动前凭据，结果只引用该凭据。
- 由独立评分器重算原始目标、过程成本、支持域、ESS 和回报界。
- 在时间切分的未见任务上检验世界模型预测，再考虑策略晋升。
- 先比较完整学习、冻结、重置、打乱反馈和静态策略。若学习消融无差异，报告静态策略结果并停止晋升。

当前文件域仍没有跨任务或自然部署的长期策略优势证据。该状态是研究结论的一部分。

