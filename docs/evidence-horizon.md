# 一次查证究竟能改善哪一轮行动

后续[跨组实验](evidence-renewal.md)保留这里的训练与验收口径，加入反转、恢复、关联消失和未知切换率，原有四轮策略仍可单独复验。

**结论**　在两份配置文件的合成任务里，第一轮的信息有时对第二轮没有预测力，却能改变第三轮行动。四种固定顺序中，只有两种触发了付费查证。规律反转会让查证亏损。保留为可选实验，生产默认策略不变。

## 先看收益来自哪里

每行含 32 个训练窗口和 16 组全新的三轮任务。每个训练源只计费一次。评估时每组从同一源启动，角色、窗口、字节、费用、行动抽样和一次查证上限在各策略间相同。普通训练也可主动查证，这四行均未买。两种训练使用同一预测模型，区别是如何选取训练动作。下表中达成数的顺序均为普通训练 → 配对采集。

| 顺序 | 训练达成 /32 | 评估达成 /48 | 配对采集后禁查达成 /48 | 购买次数 | 普通训练总净收益 | 配对采集总净收益 | 差值 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 原始 | 18 → 17 | 25 → 27 | 27 | 0 | 275.5 | 286.0 | +10.5 |
| 轮转 1 | 22 → 18 | 24 → 31 | 28 | 16 | 307.0 | 332.1 | +25.1 |
| 轮转 2 | 15 → 18 | 24 → 27 | 27 | 0 | 233.5 | 296.5 | +63.0 |
| 轮转 3 | 19 → 17 | 23 → 32 | 28 | 16 | 265.0 | 332.1 | +67.1 |

四行加总差值 **+165.7 工作积分**。训练少达成 4 个目标，损失 42。禁用付费查证后，改进采集带来的评估增量为 14 个目标，增加 147。允许查证再多达成 7 个目标，花费 32 × 0.4，增加 60.7。购买的 32 组中只有 7 组净赚，25 组只多付了费用。若收益不对称或失败代价更高，应重新报价。

这是固定样本的顺序敏感性检查。训练将 B 的四轮块循环左移 0 到 3 块，评估将 16 组任务依次左移 0、5、10、15 位，保持抽样序列按位置固定。四行重用相同的任务模板，不能当作 320 个独立样本。数据由测试程序生成，走真实文件、工具网关、账本与验收流程，无外部模型调用。工作积分遵循文件域现有成本表，模拟等待 1000 ms，未以实测 CPU 或生产延迟结算。固定抽样用于共同条件重放，不能据此证明宿主提供独立均匀随机数，或识别真实部署的因果效应。

## 设计和边界

[Timely Communications for Remote Inference](https://arxiv.org/abs/2404.16281) 讨论非马尔可夫数据下误差随信息年龄非单调变化的情形。[Adaptive Sensing for Cooperative Multi-Agent Reinforcement Learning](https://arxiv.org/abs/2612.14359) 的 SCOPE 与 CASA 分开处理任务行动和观测，并在相同上下文比较观测选择。本实验借鉴这两个问题设定，算法和以下验收数据来自本仓库。

1. **补证。** 可选的 `paired-coverage.v1` 在已完成的四轮块中，对每个角色、6 对位置和起点的两种标签，分别计算距 2 个真实样本还差多少。优先选总缺口更大的角色，平局按声明顺序，缺口都为零时退回原有收益排序。保持原有 48 位行动分布，抽样仍能改变动作。原始顺序下普通训练看到了 12 个 B，却没有同时看到第一、三轮的 B。改进后取得 3 对，起点为 0 和 1 的样本分别为 2 和 1，仍不足以支持这对位置。
2. **学习。** `evidence-horizon.v1` 每个角色维护 16 个四轮有效性序列的权重，每格伪计数 1/8。对有观测的训练块做 12 轮固定迭代，部分观测只在相容序列之间分摊质量。空块跳过。仅真实配对计入支持，分摊质量不能补足门槛。预测各位置时分别屏蔽支持不足的历史位。未观测角色用对称先验。这里学到的是最多四个固定位置之间的条件关系，不能外推到任意时间间隔。
3. **报价。** 文件改变概率复用最近 32 个同类窗口的 Beta 平滑预测，乘以条件有效率得到达成预测。决策树对两个角色的改变、可观测标签和行动概率求和。当前动作在查证前锁定，查询和行动命中同一文件只能得到一个标签。保留额度的 `returns.none` 可以在后续节点再查，`never` 全程禁查，差额是等待的选择价值。`policyReturn` 是实际策略的模型期望，禁查时等于 `never`。报价和已验收收益分开。假设角色独立、变化与有效性独立、观测及时且版本稳定。按位置屏蔽后是逐步条件预测，有限树只对这个拟合模型和固定行动规则求值。
4. **验收。** 每个唯一任务按绑定任务、决策、操作、文件摘要且按时完成的清单核验。改变且符合配置规范才得 10 分。推理、等待、行动、验收分别扣 0.2、0.1、1、0.4，未达成另扣 0.5，查证每次扣 0.4。负值表示成本超过已验证收益。缺失结果不填零，拒绝给不完整序列出具完整评分。未改变、过期或被替换的查询内容不能用作有效性标签。前瞻规划不读取未来的文件内容。
5. **复算。** 宿主另行保管完整训练导出和技能。独立评分器从这些记录复算采集偏好、行动概率、训练分布、预测、预算和各项报价，再从文件与清单计算收益。单有摘要不能证明来源可信。若缺失来源、前后时间矛盾、动作抽样或预算遭替换，评分被拒绝。固定行动的查询没有当前行动收益，不能用单步换臂估值代替跨轮对照。

## 单独的机制测试

这些反例刻意安排训练采样覆盖，不能和上表合并。B 的训练块为 0000、0101、1010、1111 各两次。看到第一位为 1 后，第二至第四位的条件预测依次为 0.5、0.9、0.5。只剩两轮时不买，剩三轮时第一轮买。把关系改成第二位预测第四位，策略第一轮等待，第二轮再买，等待相对永不购买的模型估值为 1.2431 分。

| 评估任务 | 四轮规划 | 同模型禁查 | 旧版单步前瞻 | 相对禁查净差 |
|---|---:|---:|---:|---:|
| 规律延续，24 个 | 14 达成 | 12 | 13 | +17.8 |
| 第三位反转，24 个 | 10 达成 | 12 | 未测 | −24.2 |
| 两角色均覆盖，48 个 | 31 达成 | 27 | 23 | +35.6 |

反转场景的 8 组全部亏损。行动前 Brier 误差从禁查的 0.250216 升到 0.335689。训练时若已见反相关，则能从首位为 0 预测第三位为 1 的概率为 0.9。当前方案没有在跨组变化时自动撤销旧技能，不允许据此自动晋升。

## 复验、接入和回滚

[逐组独立评分结果](../benchmarks/proactive/evidence-upgrade/evidence-horizon-v1/summary.json) 包含每种顺序的配对数、支持条件、查证次数、行动前预测误差及两阶段的净收益。文件是结果摘要，不能代替原始凭据。下面的命令会在全新的临时目录从训练开始复验。

```sh
node --import tsx scripts/verify-file-evidence-horizon.mjs
node --import tsx scripts/verify-file-evidence-horizon.mjs --rotations
node --import tsx scripts/verify-file-evidence-horizon.mjs --dist
node --import tsx scripts/verify-file-coupled-learning.mjs
```

[可运行实例](../scripts/verify-file-evidence-horizon.mjs) 使用 `FileChangeDomain`、`compileFileChangeSkill` 和 `exportFileTrajectory`。训练与评估使用不同的租户、根目录和任务 ID。两边的角色名称和语义相同。时间窗起点相隔 3000 ms，训练最多 32 条。评估须在技能有效期内覆盖全组起点，逐轮递减 `remainingTasks`，范围 1 到 4。

```ts
const common = {
  mode: 'full', objective: 'valid-config', forecast: 'task-window',
  scopes: ['a', 'b'], seed: 11, actionSampling: 'epsilon-uniform-48.v1',
  conditionalMemory: { version: 'coupled-task-evidence.v1', halfLifeTasks: 4 },
} as const
const trainingOptions = { ...common, scopes: [...common.scopes], information: 'none',
  horizonTraining: 'paired-coverage.v1' } as const
const evaluationOptions = { ...common, scopes: [...common.scopes], information: 'value',
  informationLookahead: 'evidence-horizon.v1', informationBudget: 1 } as const
```

构造域时补入各自的 `root` 和 `tenantId`，评估域另传 `skill`。评估前保存 `training = exportFileTrajectory(skill.source)`。调用 `scoreFileTrajectory(exported, { horizonSource: { skill, training } })`，配对使用 `compareFileTrajectories` 的 `strictPairing: true`，训练另由 `scoreHorizonTraining(skill, training)` 核算。源码见[规划器](../src/runtime/file-evidence-horizon.ts)、[训练审计](../scripts/evidence-horizon-source.mjs)、[轨迹审计](../scripts/file-evidence-horizon-score.mjs)和[独立枚举](../scripts/evidence-horizon-oracle.mjs)。

回滚时保留原目录和账本，用原配置恢复并结清已接收任务。组内不可替换策略。新组可设置 `information: 'none'` 停用查证。完全回退时移除训练选项，使用原技能与原前瞻配置启动新组，保留旧任务的身份和执行事实。
