# 付费核验能否教会系统判断版本号何时有用

在预先选定的 Angular DevKit 发布流上，策略用 13 次时间外读取发现 13 个排除告警，净收益 9.75。只依据消费包主版本落后就购买的规则读取 38 次，发现 7 个，净收益 −2.50。TanStack Query 上，两种策略都以 4 次读取发现 4 个告警。训练历史在 Angular 上值钱；为未来信息单独加价，在两个新流的时间外评估中都没有提高收益。两项策略都保留为可选配置。[冻结约定](../benchmarks/proactive/evidence-upgrade/phase3-batch103/protocol.json) · [原始评分](../benchmarks/proactive/evidence-upgrade/phase3-batch103/results.json)

## 策略实际看见了什么

每周的免费输入包括候选消费包、版本和清单摘要。策略在同一租户、上游和消费包内，分别估计“消费包主版本落后”和“没有落后”时，付费清单会排除上游版本的概率。两组分别采用 Beta(1,1) 和 Beta(1,9) 先验，仅由同组可判读的购买更新。再乘以成功取回和可判读的概率，得到当前可实现告警的事前概率。Cordis 的 `review_release` 在执行前保存这些预测、后验来源、候选集、真实选择概率和预算承诺。每个告警需要当前购买的原始清单支持。[运行时入口](../src/runtime/release-review-runtime.ts) · [条件概率与信息估价](../src/runtime/release-review-lag.ts)

`delivery-lag` 按上述收益和剩余额度定价。`delivery-lag-info` 还估计取证能给下一次选择带来多少收益。还可购买至少两次时，假设同一组包名和落后标志在本周期内再次出现，分别计算此次核验命中、未命中后最好的下一步，与未获知结果时的选择比较。再按能取到可判读结果的概率、相同候选再次出现的概率折算。最近 24 周的实际日历用于估计重复概率。这个模型只看一次重复，且固定其他候选与交付概率。[分配实现](../src/runtime/release-review-allocation.ts)

12 月 5 日修订的 DIVA 预印本区分了只估下一次取证的决策价值与在给定模型内规划多步取证。12 月 6 日发布的 LHCA 预印本从已知结局估计过去行动的贡献。本项目的本地发布清单能够在不同选择下重新读取，因此直接在同一事前状态比较付款、遮蔽反馈和等待的后续结果。这里的权衡也与 ICML 2026 关于付费观测的研究一致，所有训练和探测支出都进入全程计分。[DIVA](https://arxiv.org/html/2610.32181v2) · [LHCA](https://arxiv.org/abs/2612.09361) · [ICML 2026](https://proceedings.mlr.press/v306/gong26i.html)

## 全程开支和时间外成绩

每个租户、每条流每八周最多两次承诺，每个候选周最多一次读取。每次付费 −0.25，当前稳定版本的直接依赖声明经核验确实排除上游时 +1，跳过为 0。各臂权限相同，模型调用为零。预算单位计量清单读取；推理、动作和整次网关墙钟以毫秒单独记录。新流固定在 2023-01-08 至 2026-12-06，评估从 2024-01-07 之后开始。1,349 份不同清单从 npm 原始归档校验提取。指标仅涉及版本声明，未计量真实安装事故或用户价值。[归档入口](../benchmarks/proactive/evidence-upgrade/phase3-batch103/archive.py) · [独立评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch103/grade_study.py)

| 发布流 | 时间外非空周 | 主动策略全程净收益 | 主动策略时间外 | 冻结学习时间外 | 公开规则时间外 | 关闭信息加分时间外 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Angular DevKit，新流 | 143 | 10.00 | 9.75 | 9.75 | −2.50 | 9.75 |
| TanStack Query，新流 | 122 | 3.75 | 3.00 | 3.00 | 3.00 | 3.00 |
| Sentry，开发流 | 134 | 8.50 | 8.50 | 6.25 | 6.25 | 8.50 |
| OpenTelemetry，开发流 | 45 | −1.00 | 0.75 | 0.75 | −8.75 | 0.75 |

在 Angular，逐步重置学习得到 −2.50，打乱评估反馈得到 9.75，静态跳过为 0。主动策略比关闭加分的策略在训练期多花 0.25，全程也少 0.25。TanStack 连逐步重置也得到 3.00。两条新流都未超过冻结学习，三项预先约定的晋升条件均未通过。时间外涉及 17 次实际购买，关闭加分在原前缀上没有改变一次选择。[完整对照](../benchmarks/proactive/evidence-upgrade/phase3-batch103/results.json) · [逐决策对照](../benchmarks/proactive/evidence-upgrade/phase3-batch103/matched-decisions.json.gz)

按原训练前缀已占用的额度，评分器还计算了知道所有后续清单时的精确时间外上限。每周最多获得一份告警，周期内最多购买两次。评分器保存能达到该上限的周、候选包、版本和摘要，并枚举每个周期所有可行的购买周组合复核总收益。Angular 的 15 个可发现周中最多可购买 13 周，净收益上限 9.75，冻结策略已经达到上限。要求严格超过冻结策略的门槛在这条实际日历上不可能通过。TanStack 的上限为 3.75，仍有 0.75 空间。这项事后诊断保留原门槛和两条完整发布流。[逐周期上限与可行购买清单](../benchmarks/proactive/evidence-upgrade/phase3-batch103/ceiling.json.gz)

## 收益来自哪一段历史

以下是看过主结果后增加的诊断。所有分支从相同训练承诺、公开日历和原始训练报价开始。四个开关分别控制训练期的业务标签、训练期交付反馈、评估期新业务标签、评估期新交付反馈。每条分支只读取自己买到的后续清单。保存的 16 种组合按上述顺序编码，1 表示可见。[分支执行](../benchmarks/proactive/evidence-upgrade/phase3-batch103/split-diagnosis.py) · [逐周行为](../benchmarks/proactive/evidence-upgrade/phase3-batch103/split-diagnosis.json.gz)

* 在 **Angular** 上，四种反馈全部遮蔽时，花 40 次读取发现 7 个告警，净收益 −3.00。只开放训练业务标签，变成 13 次全中，净收益 9.75。若清空训练反馈再允许在线重学，花 15 次读取发现同样的 13 个，净收益 9.25。历史帮助系统避开了两次无效购买。
* 在 **TanStack** 上，16 种组合均为 3.00，公开版本号已足以取得观察到的收益。
* 在 **Sentry** 上，训练期没有购买。只开放评估期新业务标签得到 8.50；只开放新交付反馈得到 3.25；两项皆关闭得到 6.25。此开发流中，持续学习的增益来自业务标签。

另对全部 11 次训练购买逐笔回到原时点，执行至日历结束，各分支保留自己的预算与后续反馈。Angular 在 2023-02-19 受信息加分驱动购买了一份 `@angular-devkit/architect` 清单，结果为允许。看到这条反馈比付费后遮蔽它节省了后续 0.25；与当时直接等待相比，全程差额为 0。单独遮蔽任一原始训练购买，都没有降低该流的时间外净收益；后续允许重新购买使单条证据可以被替代。逐事件干预的区间重叠，收益不可相加。[完整训练购买干预](../benchmarks/proactive/evidence-upgrade/phase3-batch103/training-credit.json.gz)

## 跳过的读取是否值得补买

对两个新流所有符合条件的时间外跳过，额外执行一次本来报价最高的候选，然后恢复原策略。条件为至少两次剩余额度、本周期还有后续周，且可观察完整的八周后续。在 Angular 的 88 个起点中，补买的全程净收益全部低于等待；在 TanStack 的 91 个起点中，90 个低于等待，1 个增加 0.75。该次是 2025-01-05 的 `@tanstack/vue-query`，收益来自当周发现告警。在这 179 个起点上，付费后开放反馈相对遮蔽反馈，对之后八周的净收益增量均为 0。这里只枚举每次的最高报价候选；各起点共享未来日历，不能视作 179 个独立试验。[事后诊断约定](../benchmarks/proactive/evidence-upgrade/phase3-batch103/skipped-probe-protocol.json) · [强制购买与等待的逐周轨迹](../benchmarks/proactive/evidence-upgrade/phase3-batch103/skipped-probe.json.gz)

重复机会也直接接受了时间外检验。评分器读取原始回执中已冻结的重复概率，然后用此后真实的公开日历判定本周期内是否再次出现相同包名和落后标志。只看额度和剩余周数允许为未来信息付费、且视界完整的窗口，Angular 有 96 个，其中 92 个确实重复，Brier 分数 0.0277；按剩余周数匹配训练重复率的基线为 0.0640。TanStack 有 98 个，其中 79 个重复，分数为 0.0441 对 0.1806。两条开发流的同项分数则略差或明显差于基线。能预测机会重现，仍须另外检验新证据能否改变下一次选择。[世界模型评分与每周原预测](../benchmarks/proactive/evidence-upgrade/phase3-batch103/recurrence.json.gz)

## 支持域、复现与回滚

只给评分器关闭信息加分的决策日志，Angular 在训练期第七个非空窗口即出现目标动作概率为零。该流目标时间外收益的可识别界为 [−10, 30]。TanStack 的完整行动重合，固定日历可识别值为 3。两条轨迹的终端权重为 [0, 1]，有效样本量为 1。上表的点值来自各臂分别执行 Cordis 工具入口的账本。[日志支持与边界](../benchmarks/proactive/evidence-upgrade/phase3-batch103/log-support.json)

~~~powershell
$b = 'benchmarks/proactive/evidence-upgrade/phase3-batch103'
python -B "$b/verify.py"
python -B "$b/verify-history.py"
node --import tsx scripts/verify-release-lag.mjs
~~~

第一条从原始清单、SQLite 与网关回执重算预测、真实选择、成本、恢复、干预和时间外收益。第二条在临时副本中用对应版本重跑 B102 到 B96 的历史验收。Node 22 与 24 在新流、四个实验臂上有 1,404 对决策。评分分别核对原始来源，再比较预测、选择、业务结果和可用额度。合成反例可以强制触发一次值得为未来学习付费的购买，其正结果单独列在机制回归中。[跨版本决策数](../benchmarks/proactive/evidence-upgrade/phase3-batch103/cross-version.json) · [机制反例](../benchmarks/proactive/evidence-upgrade/phase3-batch103/runtime-cases.mjs)

配置入口为 `releaseReview.reviewBudget.allocation`。从 `delivery-lag-info` 切到 `delivery-lag` 会关闭信息加分，继续利用已核验历史。恢复上一批策略可设为 `delivery-major`，保留周期长度、配额和校准截止日。已冻结的决策按原策略版本回放。降级二进制前保存宿主数据目录、操作快照、SQLite 和网关日志，并切换到旧版本支持的配置。
