# 下一次决策能从这条证据中赚回多少

**研究假设**　在相同的模型、任务、权限和查证额度下，把有限的提前读取机会分给更能改善下一次实际决策的文件，能提高扣除计算与等待成本后的整段净收益。

**状态**　`downstream-query.v1` 是双文件字节变化域的可选源码，默认关闭。尚未构建、运行、评分或证明资源达标。没有新增的实测收益、晋升或跨任务迁移结论。

## 为什么动分配规则

[Action-BED](https://arxiv.org/abs/2606.23662)把实验设计写成下游行动的期望损失问题。[GoBOED](https://arxiv.org/abs/2605.26093)讨论模型不确定性下如何让实验针对决策目标。[Designing Experiments for External Decision Makers](https://arxiv.org/abs/2610.22032)进一步指出，使用数据的人有自己的行动规则，更多信息也可能导致更差的结果。[Observationally Informed Adaptive Causal Experimental Design](https://arxiv.org/abs/2603.03785)则把预算集中到与目标因果残差相关的方向。这些预印本提供了可检验的思路。这里用有限枚举实现本域的目标，不引入新的训练模型，也不沿用论文实验的效果数字。

一个具体风险是提前信号让系统更确信某个文件可靠，却使下次决策多花了一次查证费，最终仍选择同一文件。旧版[信息导向分配](directed-query.md)会衡量决策分歧减少了多少。新版直接给下一次实际使用这条证据带来的净收益标价，允许负值。

## 查证前冻结两种决定

[业务入口](../src/runtime/file-change-domain.ts)继续使用 `full`、`value`、`joint-pair.v1`、`adaptive-window-budget.v2`、`renewing-channel.v1` 与 `paired-query.v1`。设置 `signalAllocation` 为 `downstream-query.v1`，不同时启用 `signalGuard`。只有评估序号从零起为偶数、存在下一项且仍有额度时才重分配。第二项按普通规则决策。一次机会只买一份文件的早期变化位，或跳过。

[时效后验](../src/runtime/file-signal-persistence.ts)随每个任务前进，只有可核验的早期信号和终态配对才更新来源可靠性。两份文件的最终变化都免费可见，进入共同的世界模型。模型假设每个来源的观察误差由它自己的最终变化位和当前分段决定，过滤器对不同时效假设进行加权。

[后续决策估值](../src/runtime/file-downstream-query.ts)在读取和抽签前，对每个可购来源枚举四种最终变化及两种早期信号，共 16 条分支。每个来源的八条分支质量之和为 1。每个分支都扣掉一次相同的读取额度，纳入同一份免费终态，再调用[实际规划器](../src/runtime/file-adaptive-signal.ts)两次。

- `admit` 用核验配对更新来源后验。
- `omit` 只推进来源的时间，不让本次配对进入决策。

两条路径都从下一任务的剩余额度和视界出发重新定价。普通规划器展开两项，再对尾部日期作固定安排。下一次决策的查证来源及看到 0 和 1 后的首选行动分别冻结。使用同一个已更新的预测分布评价两张行动表，计入下一次读取成本和实际的行动随机化。忽略信号的策略不能用较少的信息决定自己生活在哪个世界。

用 `V` 表示相对不读取的单项净收益，`z` 表示当前提前信号，`y` 表示免费终态。

```
gain(i)  = Σ P(y,z | history,i) · [V(admit | y,z,i) − V(omit | y,z,i)]
total(i) = immediate(i) + gain(i)
```

`immediate` 已扣当前查证费。对信号求平均后，`omit` 必须恢复只推进时间的预测，两个来源的这一项也必须相同。故固定购买概率后，可以直接按 `total` 比较两种付费方案。该结论限定在这对任务和当前预测模型内。原有多步学习估值继续决定通常的推荐，不能再加进 `total`。

[分配器](../src/runtime/file-directed-query.ts)保留同一历史下原配对规则的跳过概率。付费来源各有 2/16 的下限，多余份额给总分更高的一方。按 10⁻⁹ 精度并列或只余一次读取时保留原配对分配。后一种情况下下一次无法再查证，学习项为零。48 位抽签只选中一个实际分支。未购信号保留在发布宿主一侧。

行动前的 `adaptiveWindow.downstream` 和查证凭据的 `windowPlan.directed.downstream` 保存同一组分支、预测和改变行动表的概率。`windowPlan.directed.allocation` 是实际分配，`recommended` 仍是原始推荐。新分配规则与旧信息比率规则分别绑定到策略版本、定义摘要、[轨迹重建](../src/runtime/file-trajectory-world-model.ts)与[独立序列审计](../scripts/lib/score-guard-sequence.mjs)。暂停购买时可保留预测，不产生分配抽签。

## 让结果反驳预测

[独立重建](../scripts/lib/score-downstream-query.mjs)只读决策前历史，用另一种分段推断与按信号条件化的期望重算分支。核对通过后，[预测评分器](../scripts/lib/score-downstream-forecast.mjs)从原始凭据取预测，按实际的最终文件和可行的早期信号计算目标。不能用事后模型替换行动前预测。

每次查证成本为 0.4 work-credit。命中和未命中的净差为 10.5，包含失败费用。两条路径共有的行动、推理、核验和等待成本在差值中抵消，整段计分保留这些成本。预测误差按任务对等权，单来源指标在两个来源间等权。行动抽签按真实概率求平均。平方误差按 work-credit 的平方计，行动表改变的 Brier 分数无量纲。`gain` 的目标只覆盖紧接着的一项任务。

| 问题 | 归档内的结果 | 判读 |
| --- | --- | --- |
| 预测有用吗 | `excursions.downstreamForecasts` | `improvementOverZero` 比较学习增益与零预测，`advantageImprovement` 比较两来源分差与仅看当下的预测。正值代表平方误差减少 |
| 去掉学习项会怎样 | `allocation.informationAblation` | `reference` 为 `immediate-only`。保持跳过率、探索下限和抽签，移除下一项增益。这是模拟对照，没有实测成本 |
| 同一历史下会选得更好吗 | `allocation.sameHistoryVsDirected` | 只替换当前分配法，保留同一前缀和剩余额度，报告支持域、权重、有效样本量、即时与后续差值 |
| 两种策略各自走完整段后怎样 | `downstreamVsDirected` | 独立采集新版与信息导向版。分开记录首次分配概率不同和首次真实选择不同，报告分歧前、当次及之后的计费差 |
| 整段差异来自哪一次改选 | `excursions.panel.suffix.ratioSwitches` | 按日期逐次替换，余下任务各自重算信念与配额。首尾逐日对回独立记录，检查来源、行动、目标和净差 |
| 原配对规则是否更好 | `downstreamContrast`、`allocationContrast` | 新旧两版各自对原配对规则，二者之差要还原直接比较，含实测费用 |

前三项及逐次替换位于 `results["full/value/downstream-trial"]` 下。整段策略差按任务求和。把每次局部变化各自追到日历末尾会重复计算同一任务，只报告局部后续差的均值。

`downstreamVsDirected.diagnostics` 在有完整实测成本时并列报告同历史均值和整段总差。整段分解按时间顺序，`immediate` 是改选当日的贡献之和，`learning` 是各次改选通过后续历史产生的贡献之和。`quota` 是同一历史下当次购买额度变化的贡献，应为零。`computeCost` 为评估期两策略 CPU 和耗时的计费差，正值表示新版更贵。报告明确标记预测未胜零基准、分配改变但未换来源、计算开销抵消收益等情形。

**证据不全时**　每对任务最多有 16 种早期信号组合。只用已购信号排除不相容的组合。两条路径必须共享同一组文件，先相减再取上下界。每个指标的 `lowerWitness` 和 `upperWitness` 逐对给出能实现边界的假设，编码为两天各自的 `2 × 第一份文件变化位 + 第二份文件变化位`。不同指标的边界可能对应不同假设。两天一组互不重叠，因此可逐组拼接同一指标的极端情形。缺少及时终态时不做这项估算。外部固定的完整面板可用于评分，不向行动端提供未购买的文件。

**推断限制**　[条件随机化分析](../scripts/lib/score-query-design.mjs)先用全部可能情况确定中心与范围，再按真实选择概率计入观测。新归档把 0.05 等分给四组随机策略，在各组内分别分给 6、6、9、10 个比较。单组日志按单组报告。无法从记录证明抽签独立性。面板缺失、统计区间与结构边界冲突或没有有效分歧时，方向保持未确定。支持域仅适用于已到达历史上的局部干预。整段策略的总体价值仍不可识别，不触发晋升。

## 运行边界、失败判据与回退

[采集入口](../scripts/run-file-adaptive-window.mjs)的 `--downstream-query` 自动包含旧定向分配、时效学习与配对策略。仅适用于 `staggered-eslint-late` 与 `staggered-webpack-late`。每个面板含 10 项训练和 21 项评估，最多查证 10 次。共 17 组，另开独立的 `--guarded-query` 时共 18 组。每任务 CPU 上限 500 毫秒、耗时上限 3000 毫秒、一次行动、零模型令牌。[归档评分入口](../scripts/score-file-adaptive-window.mjs)的 `--require-downstream-query` 要求新旧两种分配同时存在，`--panel-sha256` 可绑定事先外部留存的声明摘要。实测口径用 CPU 与耗时费用替换模拟等待费。

下列情形预先视为失败线索，尚无本轮实测案例。

- `noPossibleEffect` 表示所有正概率分支都不改变下一次行动表，改进可能只来自当前任务。
- [InfoMosaic-Bench](https://arxiv.org/abs/2510.02271)显示工具选择和使用本身会造成大量失败，因此本实现把工具调用规则、响应表、成本和行动抽签一起冻结，不能只用“查到更多”作为改进证据。
- `falseGains` 标记原先预测学习收益为正、面板后续收益却非正的来源。`worseThanImmediate` 和 `worseThanRatio` 保留败给两种对照的任务对。
- 即使局部分差为正，整段实测费用可能吃掉全部收益。若概率变化没有改变选择，或冻结、重置、打乱反馈与静态策略无差异，学习贡献尚未建立。已研究过的发布日历不能证明未见任务迁移。

回退时停止新分配，保留原目录、决策凭据、操作账本和抽签表。用原配置和对应程序恢复在途任务。新目录将 `signalAllocation` 设回 `directed-query.v1` 可恢复信息导向版，去掉该字段可恢复原时效配对规则。不要重标旧事件或将未完成的操作重新提交。
