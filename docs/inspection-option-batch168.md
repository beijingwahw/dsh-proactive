# B168 证据获取选项升级

本批次把“是否购买一次观测”从启发式等待升级为可审计的保守选项证书。证书使用共享基线的下界分支价值减去当前上界、查询费、等待成本和储备成本。只有证书下界严格为正时才查询，否则等待。分支概率来自冻结的决策上下文，结果读取只能使用同一操作实例的已认证回执。

## 实测边界

| 策略 | 配对任务 | 查询次数 | 命中 | 逻辑回报 | 集成回报 |
| --- | ---: | ---: | ---: | ---: | ---: |
| early-reconcile | 640 | 2 | 516 | 3958.0 | 3949.6 |
| unpaid | 640 | 0 | 516 | 3958.8 | 3950.4 |
| delay-reconcile | 640 | 0 | 516 | 3958.8 | 3950.4 |
| delay-learn | 640 | 0 | 516 | 3958.8 | 3950.4 |
| delay-both | 640 | 0 | 516 | 3958.8 | 3950.4 |
| passive | 640 | 0 | 514 | 3937.8 | 3931.5 |

五个新来源、四个面板和 640 个配对任务均已评分。三个延迟观测策略在该预算下都没有触发查询，逻辑回报与不付费基线相同，比提前对账高 0.8。该结果证明了查询成本和共享基线被计入，不能证明付费观测已经产生正增量价值，因此本批次不晋升生产策略。

## 前沿依据

- [Reserve-Aware Contrast Certificates for Conservative Bandits with Uncertain Baselines](https://arxiv.org/abs/2609.39106) 将共享置信集合中的基线相对差值用于保守准入。
- [Safety by Design: Realized-Cost Constraints for Contextual Bandits with Continuous Actions](https://arxiv.org/abs/2608.26755) 强调按实际成本约束行动。
- [The Cost of Information: Phase Transitions in Contextual Bandits with Paid Observations](https://proceedings.mlr.press/v306/gong26i.html) 说明付费信息的价值必须与观测成本共同评估。
- [Cost-aware Stopping for Bayesian Optimization](https://proceedings.mlr.press/v306/xie26c.html) 将成本调整后的停止规则作为决策对象。
- [Decision-Focused Learning via Tangent-Space Projection of Prediction Error](https://proceedings.mlr.press/v306/lee26q.html) 支持只为改变决策的预测误差支付预算。

## 研究结论与下一代架构

近期理论把主动智能从“主动收集更多信息”推进为“在受限预算下选择能改变安全决策的信息”。[The Price of Knowledge: Optimal Algorithms for Costly Bandits](https://proceedings.mlr.press/v337/schur26a.html) 与 [Expert Advice with Costly Observations](https://proceedings.mlr.press/v337/reyzin26a.html) 将异质查询成本和可用观察预算纳入遗憾界。[Learning When Not to Learn](https://proceedings.mlr.press/v300/liaw26a.html) 则把 abstain 作为风险敏感的正式动作。对本项目的含义是，`wait` 必须和 `query`、低风险实验、人工确认一起进入同一动作空间，并报告每个动作的成本、风险上界和可识别性。

长期学习的前沿也从“记住多少”转为“哪些经验值得固化、能否迁移、是否可撤销”。[The Epistemics of Agent Memory](https://arxiv.org/abs/2609.33013) 直接测量记忆固化决策及其反泄漏、可逆和审计约束。[Remember When It Matters](https://arxiv.org/abs/2607.08716) 将记忆检索绑定到长程任务中的决策时刻。下一轮应把学习晋升拆成经验保留、规则抽象、技能发布和撤销四个账本，任何一项都必须连接原始结果凭据和未见任务迁移测试。

世界模型的可用标准正在从“生成看似合理的未来”提升到“预测干预后状态，并能改善规划、恢复和评估”。[World Models for Embodied Intelligence](https://arxiv.org/abs/2609.16697) 给出 plausible、controllable、actionable 的分层标准，而 [Current Agents Fail to Leverage World Model as Tool for Foresight](https://arxiv.org/abs/2601.03905) 显示仅提供模拟接口并不会自动带来收益。项目应把时间外预测、干预后反事实、规划改进和恢复成功率作为四个独立门，禁止以调用次数或生成质量代替验证。

因此下一阶段的最小理论闭环是一个带风险界的部分可观测决策过程。每次动作先冻结上下文、候选动作、概率、成本和证据版本，再由独立评分器结算实际结果。信息动作只有在保守增量价值为正、支持域充足、有效样本量达标且恢复路径已定义时才执行。否则保留 `wait` 或 `abstain`，并报告无法识别。该闭环比继续增加模型规模更直接地检验核心假设。

## 实现与验证

- `src/runtime/file-inspection-option.ts` 定义范围、单调性、共享基线和稳定动作检查。
- `src/runtime/file-inspection-option-controller.ts` 在同一操作账本内维护 pass/fail 分支，并在条件回放时强制历史选择，避免回放重算成另一动作。
- `benchmarks/proactive/evidence-upgrade/phase3-batch168/option_audit.py` 检查证书字段、支持概率、真实回执和查询判定。
- `option-regression.mjs` 覆盖正价值查询、不确定性等待、储备成本、非法范围和摘要往返。
- TypeScript 严格编译、延迟恢复、独立评分和 60 条延迟轨迹均通过。

注册前发现复制的上批次 `native.json` 会污染新批次，已在评分前移除并写入 `registration-amendment.json`。两个回放绑定也在评分前更新为实际修复后的摘要。该程序性修订保留了旧摘要、新摘要和原因，属于评分前的可追溯修订，不是结果后的调参。

已知限制是当前来源为离线合成轨迹，未接入目标服务，也没有观察到需要查询的正证书样本。历史完整审计中仍有 26/449 的旧不一致，未被本批次隐藏。下一步应构造具有真实付费观测增量的独立任务，并在相同模型、权限和总预算下比较完整学习、冻结学习、逐步重置、打乱反馈与静态策略。
