# 主动智能前沿研究映射

本页只记录设计依据和未完成的研究问题。它不把论文中的实验结果外推为本项目结果，也不把源码路径写成已通过的实证结论。

| 研究方向 | 代表论文 | 已进入本项目的可核验结构 | 尚缺的验证 |
| --- | --- | --- | --- |
| 任务导向实验设计 | [Action-BED](https://arxiv.org/abs/2606.23662) | `downstream-query.v1` 以紧接着的实际行动净收益为目标，保留 `admit` 与 `omit` 的共同世界和查证成本 | 真实归档、外部独立随机性和跨任务识别 |
| 目标导向与模型不确定性 | [GoBOED](https://arxiv.org/abs/2605.26093) | 目标函数只对行动价值和后续预算重规划求值，不把参数熵下降兑换为收益 | 多目标任务、稀有高损失分支和模型错设 |
| 外部行动者风险 | [Designing Experiments for External Decision Makers](https://arxiv.org/abs/2610.22032) | `omit` 固定行动表并在同一更新后验上计分，允许证据造成负收益 | 真实外部规则、非贝叶斯使用者和黑箱调用 |
| 风险稳健主动设计 | [Robust Bayesian Decision Making under Adversarial Uncertainty](https://arxiv.org/abs/2607.08590) | 评分保留逐分支上下界、边界见证和失败案例，不输出无法识别的点估计 | 把对抗变量纳入执行前规则并建立鲁棒安全门 |
| 观察数据与主动实验结合 | [Observationally Informed Adaptive Causal Experimental Design](https://arxiv.org/abs/2603.03785) | 结果只能引用原始决策凭据，面板和行动抽签独立封存 | 残差因果目标、支持域诊断和真实处理效应 |
| 多源工具选择 | [InfoMosaic-Bench](https://arxiv.org/abs/2510.02271) | 冻结工具响应、行动分布、费用、时间和结果状态，单独报告工具选择失败 | 跨域工具集、权限变化和真实远端错误 |
| 开放式信息寻求 | [On Open-Ended Information Seeking for Information Elicitation Agents](https://arxiv.org/abs/2610.07509) | 当前域只允许固定的两源查询，避免把自由提问能力混入首轮闭环 | 多轮问题生成、冗余识别和来源间交互 |

## 下一阶段的理论门槛

1. 把每条候选观测的效用表示为行动损失差、成本和失败风险的联合界。若支持域不足，返回不可识别，而不是用均匀概率填充。
2. 在同一冻结历史下加入最坏分支或 CVaR 约束，检查期望收益为正时是否仍有脆弱高损失世界。
3. 将“观测改变了行动表”和“观测改善了结果”分开。前者是机制指标，后者才是业务目标。
4. 让世界模型接受真实轨迹后通过时间外预测检验。模型更新不得覆盖原始决策凭据，也不得用事后结果重算行动前预测。
5. 只有在同域、未见任务和成本调整后的独立面板都通过时，才讨论策略晋升。当前源码明确 `promotionAuthorized: false`。

## 当前实现边界

`downstream-query.v1` 默认关闭，入口位于 `FileChangeDomainOptions.signalAllocation`。它复用时效信号、世界模型、行动抽签、轨迹账本和离线评分器。当前工作只做静态审阅和源码修改，没有运行测试、构建、采集或生成收益数字。`dist` 发布产物也没有在本轮重新生成，发布前必须用受控构建同步它，并重新审阅公共声明。

本轮源码审阅还修正了同一历史对照、旧信息比率逐日重算、隐藏分支边界见证、行动变化概率舍入和下游类型导出。上述修改没有经过运行时验证，因此仍不能写成收益改善。

首轮可复核反例集中记录在 [`correctness-counterexamples.md`](correctness-counterexamples.md)。本轮另外修复了远端取消回执的迟到回调保护、PlasticityLoop 回滚时的事件去重索引、PBVI 负奖励后继初始化、POMDP 视界与 QMDP 迭代上限校验，以及检查预算倒置。它们同样只经过静态审阅。
