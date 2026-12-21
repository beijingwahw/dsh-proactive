# 同样是 90% 的一致率，哪次查证值得买

这是一条默认关闭的双文件实验路径，版本为 `age-guarded-query.v1`。本轮只改源码，尚无运行、独立评分或部署结论。

**预算限制**　现有跨周档案每轮只允许读取 10 次，保留最后一次额度后，首个正下界之前最多积累 9 次抽查。即使同一来源、同一延迟档的读数全部吻合，也至少需要 11 次才有可能排除随机猜测。[三组对照说明](signal-release-trial.md)给出推导和另一条依赖变化率模型的路径。

## 一个会改变决策的反例

假设 A、B 两文件的终态依次为均未改变、仅 B 改变、仅 A 改变、均改变，预测概率分别为 0.4、0.1、0.1、0.4。原本首选 A。提前读 A 之后，读到改变仍首选 A，否则改选 B。最终动作保留原来的探索概率。假设两种动作都能及时生成有效清单，未来名额的机会成本为零。

| 提前读 A 和终态不一致的 10% 落在哪里 | 改选 B 的后果 | 相对不读的期望净增量 |
| --- | --- | --- |
| 全部落在仅 A 改变的任务上 | 错失 A 的损失抵消了抓住 B 的收益 | −0.4 |
| 全部落在均未改变的任务上 | 错误没有影响选择的收益，仍抓住了仅 B 改变的机会 | 约 +0.545 |

第二行按 `10.5 × 0.9 × 0.1 − 0.4` 近似计算。10.5 包含达标奖励 10 和避免失败的 0.5，0.9 是两套抽样规则选择 A 的概率差的近似值。实现使用 48 位整数区间的真实概率。两行都是推导，不能当作实测收益。

## 运行时的决策

1. [文件域](../src/runtime/file-change-domain.ts)在观察前冻结来源、原动作分布、联合终态预测、计划延迟、剩余任务和读取预算。每个来源按计划延迟分为 1–50、51–250、251–1000 毫秒三档。测量的是早读变化标记与宿主终态变化标记的一致率。它不能给出精确的物理失效时间。
2. [读数模型](../src/runtime/file-adaptive-signal.ts)用已核验历史推断每个来源在不同终态下会返回什么。其他延迟档和没读的任务只推进漂移模型的时钟。用于查证的一致率只吸收在当前窗口开始前严格可见的结果。过期核验留下未决项，不能充作零或成功。某档少于四次核验或仍有未决项时，不能凭该档的收益下界付费改选。
3. [决策边界](../src/runtime/file-age-guard.ts)对每个来源冻结读到 0 和 1 时各自的动作规则。令终态概率为 p，终态与读数相符的联合概率为 x。对每一项要求 0 ≤ x ≤ p，且 x 的总和落在一致率区间内。[求解器](../src/runtime/active-information-value.ts)按收益差排序，求所有相容的错误分布中净增量的最小值和最大值。每次减去 0.4 的读取成本，以及保留名额的估计价值。后者仅用于决策，结算不重复收费。
4. 下界按十亿分之一工作积分取整后为正时，通常选下界最大的来源。无正下界时，在前八个评估窗口以及此后从零计数的每三个窗口，优先补测有效样本少的来源。即使当前选择有利，每十二个窗口也会考虑已至少十二个窗口没有配对证据的另一个来源。两类抽查都要求至少还剩两个任务和两次读取，跳过仍有未决项的来源。抽查保留原动作分布，使用最终动作的同一次抽签作对照，记入实际成本，不能把未来可能学到的东西提前记成收益。
5. 宿主按原始字节、操作、尝试、决策凭据和截止时间核验。每个唯一任务以工作积分计，累计达标奖励减推理、等待、读取、行动、核验和失败成本。负值表示成本和处罚超过奖励。已确认效果与达标分别留存。工具返回、人工备注、放弃、结果未知都不能单独产生达标奖励。

## 接入与暂停

已有宿主提供独立的本地目录 `root`，其中有 `input/a.txt` 和 `input/b.txt` 两个不超过 65536 字节的普通文件。下面的读取额度 24 仅为示例，所有对照使用相同的预登记总预算。

```ts
const domain = new FileChangeDomain({
  root, tenantId, seed: 7, scopes: ['a', 'b'],
  mode: 'full', objective: 'change', forecast: 'task-window',
  byteChangeModel: 'joint-pair.v1', actionSampling: 'epsilon-uniform-48.v1',
  trainingInformation: 'none', information: 'value', informationBudget: 24,
  acquisitionRule: 'adaptive-window-budget.v2',
  signalPersistence: 'renewing-channel.v1', signalGuard: 'age-guarded-query.v1',
})
```

宿主在窗口开始前调用 `plan(task)`。窗口长 1000 毫秒，关闭后立即调用 `prepareAction(task.id)`，在预定延迟结束前完成必要的查证和动作冻结。到达 `windowEnd + dispatchDelayMs` 后调用 `execute(task.id)`，再调用 `settle(task.id)`。给执行和核验留足时间，截止时间最多晚于窗口关闭 1000 毫秒。每项任务都要提供延迟，评估段的 `remainingTasks` 包含本次且逐项减至 1。训练和评估合计最多 128 项。

轨迹归因可显式开启双向反馈。使用完整日志和新游标，持久化回调应原子保存消费位置与归因状态。人工记录会改变日志分类，只有宿主另行核验的原始结果才能进入这条通道。

```ts
const attribution = new FileTrajectoryPolicyAttribution({
  tenantId, includeVerifiedFailures: true,
  verifyGoal: record => domain.verifyTrajectoryGoal(record),
  persist: saveAttributionSnapshot,
})
domain.syncTrajectoryAndLearn(journal, attribution.bridge)
```

原有只收成功的消费位置不能切换为双向口径。重启时同时恢复对应日志和归因快照。重复投递按稳定事件身份与修订号处理，按实际执行的策略版本汇总。归因数据本身没有发布权限。

暂停查证时，等待本次任务结算落盘，保留原策略 ID，调用 `domain.activateInformationPolicy({ id: 'pause-reads-v1', information: 'none', expectedPreviousId: domain.currentInformationPolicy().id })`。恢复时用已保存的原 ID、原信息策略和当前暂停版本 ID。需要退回旧算法时，归档整套状态和日志，在新目录中使用原配置和固定延迟。不得改写历史凭据、把未决操作重发，或将已有检查点直接换成另一种门控配置。

## 独立评分与证据边界

[独立评分器](../scripts/score-file-trajectory.mjs)的入口是 `scoreFileTrajectory(exportFileTrajectory(domain.snapshot()), { timeSplit: { trainUntil, evalFrom } })`。[独立计算](../scripts/lib/score-age-guard.mjs)用二项系数重算区间，枚举所有角点和单个自由坐标的边界解。它按历史顺序重建采购决定，核对是否沿用原动作分布，并用原始结果重算收益。

- `scheduledReads` 分来源和延迟档报告一致、分歧、未核验、抽查、回访、改选、费用与失败案例。局部差值区间固定终态、截止时间、最终抽签及其他费用。没有执行另一动作时，不能凭文件改变就假设另一份清单必然达标。
- `goalOpeStatus()` 和 `goalOpeDataset()` 使用全部登记评估任务。未走完预定任务、缺少标签或行为概率时拒绝出数。给独立评分器指定 `targetAction` 后，还要满足动作支持、有效样本量至少 30、最大归一化权重不超过 0.2、最大可能重要性权重不超过一百万等要求。该估计只涉及已记录历史上的最终动作。确定性的查证策略缺少另一种查证动作的支持，不能从这里推断改换整套查证策略的长期收益。
- 区间使用 Beta 混合似然，两个来源各分配 0.025 的错误预算，再均分给三档。覆盖解释依赖每档被选中时的一致率稳定。快速漂移、选择偏差、联合终态预测错误或未来预算估价错误都会削弱决策依据。短批次可能只有付费抽查，永远没有正下界。回访间隔是设计参数，尚未经过实证优化。

研究依据包括 Kerrigan 等人的 [ARED 预印本](https://arxiv.org/abs/2612.11038) 和 Howard 等人的[时间一致置信序列](https://arxiv.org/abs/1810.08240)。这里固定响应动作规则和终态预测，单独优化未知的读数错误分布。没有复现 ARED 的联合训练，也没有得到跨环境收益保证。
