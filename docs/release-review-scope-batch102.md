# 同一个包的 7.x 历史能否指导 8.x 的取证

已知 Babel 开发流上，按消费包的主版本选择历史，在相同的 8 次付费读取中把核验告警从 6 个提高到 8 个。两个事先指定的新发布流上，这一改变影响了全部 179 个时间外窗口的预测，却没有改变一次购买。策略未达到晋升条件，继续显式启用。[实验约定](../benchmarks/proactive/evidence-upgrade/phase3-batch102/protocol.json) · [独立评分](../benchmarks/proactive/evidence-upgrade/phase3-batch102/results.json)

## 进入决策的历史

每周审查一个上游包时，策略能看到当周发布的消费包版本和清单摘要。历史记录来自同租户、同上游发布流的付费读取。新策略在同一消费包、同一主版本内查找最近一次可判读的声明，用它预测本次上游版本是否会被排除。只有同一维护线内的相邻已核验读取参与两档信号的校准。缺少本线历史时，使用全流平滑基准率。缺少版本的旧记录可以贡献全局标签数；本线的凭据引用保持为空。这是一项明确可证伪的复用假设，单个主版本内更新声明也可能使旧证据失效。[策略实现](../src/runtime/transported-release-review.ts)

Cordis 工具入口先冻结候选、预测、选择概率、成本、校准计数与所用来源凭据，再由工具网关执行获准的清单读取。读取、可判读及业务排除的概率分别保存在原决策中。只有实际付费字节通过身份、摘要和依赖范围核验后，才可产生本次告警。故障回归覆盖了旧宿主购买、删除原清单文件后重启、新版本给出相反结论、租户隔离，以及将合法的 8.x 旧凭据伪装成 7.x 来源并重算摘要的情况。最后一种篡改被独立评分器拒绝。[运行时](../src/runtime/release-review-runtime.ts) · [迁移反例](../benchmarks/proactive/evidence-upgrade/phase3-batch102/migration-cases.mjs) · [评分反例](../benchmarks/proactive/evidence-upgrade/phase3-batch102/grade-cases.py)

2026 年 11 月的 *Recall or Recheck?* 在持续变化的环境里把既有记忆与当前可观测事实分开。本实验将这个区别落实在旧声明预测和新清单验收之间。ICML 2026 的付费观测研究把取证支出纳入总损失，因此这里同时衡量训练开支、时间外净收益以及取证给未来决策带来的增量。论文中的遗憾界有各自的环境假设，本项目的收益由下列固定发布流独立计量。[Recall or Recheck?](https://arxiv.org/abs/2611.37136) · [The Cost of Information](https://proceedings.mlr.press/v306/gong26i.html)

## 相同预算下的结果

每个租户、每个上游发布流每八周最多承诺两次读取，每个有候选的周最多一次。没有模型调用。每次读取记 −0.25，核验一份当周消费包清单确实排除当时的上游版本记 +1，跳过记 0。净收益按流求和。这项指标衡量声明排除，运行时故障、用户影响和跨周唯一事故另需证据。思考、工具动作耗时和整次网关墙钟分别实测，以毫秒报告；整次延时包含内部步骤。时间窗口为 2022-01-09 至 2026-12-06，2024-01-07 之后进入时间外评估。Babel 与 acorn 是已研究的开发流。Sentry 与 OpenTelemetry 在查看清单标签前锁定，共 1,505 个不同的原始发布清单。各实验臂从独立空库按同一日历执行。[数据收集与校验](../benchmarks/proactive/evidence-upgrade/phase3-batch102/corpus.py) · [独立评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch102/score.py)

| 发布流 | 时间外窗口 | 原策略 | 按主版本 | 训练轮换＋原策略 | 训练轮换＋按主版本 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sentry，新任务 | 134 | 0 | 0 | 0 | 0 |
| OpenTelemetry，新任务 | 45 | 0 | 0 | 0 | 0 |
| Babel，开发流 | 95 | −0.50 | 3.50 | 4.00 | 6.00 |
| acorn，开发流 | 48 | 0 | 0 | 0 | 0 |

训练轮换按已付费次数优先读取最少观测的候选，仍然受周期额度约束。Sentry 和 OpenTelemetry 分别为 28 和 21 次训练读取付费，均未得到一次排除告警。与从一开始按价格决策的同一主版本策略相比，轮换在两条新流的全程净收益分别少 6 和 4。Babel 开发流上，轮换内采用主版本使时间外和全程收益各增加 2；固定主版本策略后，新增训练轮换的时间外收益增加 2.50，全程反而减少 4.25。[分阶段成本与收益](../benchmarks/proactive/evidence-upgrade/phase3-batch102/results.json)

把每个时间外决策固定在原前缀，重新比较它当时能看到的两套预测。Sentry 有 111 周出现“最近一次购买来自另一主版本”，OpenTelemetry 有 21 周。原始事前联合预测的 Brier 均值在 Sentry 从 0.06565 降至 0.06181，在 OpenTelemetry 从 0.02375 升至 0.02390。两流最高的主版本联合报价分别为 0.13315 和 0.14113，均低于 0.25。查看评分器持有的完整清单，Sentry 有 13 个可发现告警的周，OpenTelemetry 有 1 个。即便事先知道全部结果，扣除同周期已占用额度，可取得的时间外净收益上界也分别只有 9 和 0.75。这个事后上界没有进入决策。Sentry 的 43 个排除候选中有 24 个已经有本线付费来源，单纯增加版本覆盖仍会漏报。[逐窗口原前缀](../benchmarks/proactive/evidence-upgrade/phase3-batch102/local-decisions.json.gz) · [机会普查](../benchmarks/proactive/evidence-upgrade/phase3-batch102/opportunities.json)

## 哪些学习贡献可识别

完整、冻结和打乱反馈在两条新流均取得时间外净收益 0，与静态跳过相同。逐步重置反馈后的收益分别为 −7.50 和 −8.75。Babel 上完整、冻结、打乱均为 6，重置为 −5.50，静态跳过为 0。可核验的开发流收益支持训练历史具有价值，持续在线更新的额外收益尚未识别。[五种策略的逐阶段结果](../benchmarks/proactive/evidence-upgrade/phase3-batch102/results.json)

对主版本轮换臂的每一次时间外购买，用相同的真实策略分别执行四种后续路径，比较完整可见、仅保留交付反馈、付费后遮蔽反馈、等待并保留额度。开发流 Babel 的 8 次购买中，按固定规则仅有 1 段完整且不重叠的八周干预。其反馈内容给之后决策增加的收益为 0，本次购买及后续合计相对等待增加 0.75。新流没有购买，因此信息内容效应留空。日志单独评估时，两条新流的行为与目标完整路径重合，权重为 [1, 1]，流级有效样本量为 2，固定日历上的实现收益为 0。在 Babel 首次出现目标动作支持为零后，目标时间外收益仅能界于 [−2, 6]。开发流表中的 6 来自独立执行该策略的原账本。[八周干预约定](../benchmarks/proactive/evidence-upgrade/phase3-batch102/credit-protocol.json) · [逐干预轨迹](../benchmarks/proactive/evidence-upgrade/phase3-batch102/credit.json.gz) · [日志支持与回报界](../benchmarks/proactive/evidence-upgrade/phase3-batch102/log-support.json)

## 公开版本号能解释多少收益

主实验结束后又固定了一条无需历史标签的规则。在当周候选中，只考虑消费包主版本号小于上游主版本号的候选，按包名排序读第一个。额度相同，训练期也付费。评分器先从公开日历产生完整行动序列，再打开原始清单。这是事后诊断，单独报告。[对照实现](../benchmarks/proactive/evidence-upgrade/phase3-batch102/public-rule.py) · [训练及时间外结果](../benchmarks/proactive/evidence-upgrade/phase3-batch102/public-rule.json)

| 时间外发布流 | 公开规则读取 | 核验告警 | 公开规则净收益 | 主版本轮换臂净收益 |
| --- | ---: | ---: | ---: | ---: |
| Sentry | 15 | 10 | 6.25 | 0 |
| OpenTelemetry | 35 | 0 | −8.75 | 0 |
| Babel | 34 | 7 | −1.50 | 6.00 |
| acorn | 26 | 0 | −6.50 | 0 |

在 Sentry，公开信号已经能找到 10 个确实值得付费的窗口；在 OpenTelemetry，按同一信号购买 35 次全部落空。这把下一轮问题缩小到能否用少量付费证据辨别两个包的版本号何时有可比性。下一项验收需要在新发布流上预先固定规则，并同时与静态跳过、上述公开规则、冻结学习比较。Babel 的主版本轮换臂计入训练费后全程为 −1，静态跳过为 0，全程经济性仍须单独验收。

## 复现与回滚

~~~powershell
$b = 'benchmarks/proactive/evidence-upgrade/phase3-batch102'
python -B "$b/verify.py"
python -B "$b/verify-history.py"
~~~

首条命令从原始 SQLite、工具回执和清单离线重算，并逐决策比较 Node 24.22.3、Node 22.22.1 及跨时段重启后的预测、选择、预算和业务结果。第二条命令在独立临时目录使用历史版本重跑此前的验收。若需重新核对上游归档，可先运行 `python -B "$b/corpus.py"` 填充缓存，再运行 `python -B "$b/corpus.py" --audit`。用 `node "$b/replay.mjs" rotation-scope <新目录>` 可从空库运行主实验臂。[跨版本对照](../benchmarks/proactive/evidence-upgrade/phase3-batch102/cross-version.json)

新策略使用 `releaseReview.reviewBudget.allocation = 'delivery-major'`。回滚时改回 `'delivery'`，保留既有周期额度和训练截止设置。旧凭据按其原版本恢复。降级宿主前保存完整数据目录，包括 SQLite、操作快照和网关日志，并先恢复旧宿主支持的配置。
