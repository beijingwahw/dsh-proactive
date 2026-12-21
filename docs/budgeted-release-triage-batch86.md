# 在一个读取名额下，旧声明能找出更多版本冲突吗？

2026-12-08。针对一次上游发布，预算只允许审核一个近期发布过新版本的消费者。旧声明改变了检查对象，但两个留出流中，按消费者名字排序的静态策略已经达到所有可行策略的发现上限。两个流均未通过预注册覆盖门槛。后续审计发现，本批的擦除组把不可见标签计为零。修正对照在 minimatch 和 semver 上仍分别得到 6 和 0 个排除，与主动策略的不同选择分别为 3 和 6 次。下文保留原注册结果。[修正复验](selective-review-and-feedback-value-batches88-90.md)候选保留在研究入口。[协议](../benchmarks/proactive/evidence-upgrade/phase3-batch86/protocol.json) · [独立评分](../benchmarks/proactive/evidence-upgrade/phase3-batch86/results.json)

## 实验根据

ICML 的主动搜索研究把目标定义为固定标注预算下找出尽可能多的目标。2026 年关于工具获取的研究进一步把继续获取信息的决策与实际收益、成本联系起来。这里用一个只读工具、固定名额和可重新提取的清单实现这类比较。论文中的算法保证或实测优势均需在本任务上单独检验。[Efficient Nonmyopic Active Search](https://proceedings.mlr.press/v70/jiang17d.html) · [Scores Are Not Decisions](https://arxiv.org/abs/2607.27083)

实验先固定两组依赖、日历选择、历史估计式、九种策略、预算及两流验收门槛，再采集原始发布记录。2021 年初至 2025 年初用相同轮换策略训练，2025 年初至 2026 年 12 月 6 日留出。每次上游发布，从每个消费者在上一个上游发布后、当前发布时已发布的稳定版本中选最新一个。只公开候选身份与内容摘要，选定后才给对应清单字节。触发条件为直接声明的精确、caret 或 tilde 完整三段范围排除上游版本。缺失和不支持的声明各自记账。这个指标衡量声明层面的不兼容，实际安装与用户采用不在本次观测范围。[采集器](../benchmarks/proactive/evidence-upgrade/phase3-batch86/collect.py) · [独立归档审计](../benchmarks/proactive/evidence-upgrade/phase3-batch86/audit.py)

## 执行、核验和结果

工作进程先用项目现有决策账本冻结每个候选的排除概率、实际选择概率、原始上下文、成本预算和历史凭据，再取得操作租约。读取后从字节重算摘要，核对包名、版本及范围，独占写入带决策、操作和尝试身份的判定。一次已完成读取可以获得零条发现。见到某个消费者的新版本时，策略会把此前买到的声明应用到当前上游版本。探索项只影响选择，总收益按读取后可验证的排除计数，每次读取另扣 0.25 个示例效用单位。[运行时策略](../src/runtime/release-triage.ts) · [执行入口](../benchmarks/proactive/evidence-upgrade/phase3-batch86/actor.mjs)

| 留出流 | 非空发布窗口 | 多候选窗口 | 主动 / 擦除声明 / 静态的排除数 | 所有候选可达到的上限 | 擦除后选择改变 |
| --- | ---: | ---: | ---: | ---: | ---: |
| minimatch | 15 | 7 | 6 / 6 / 6 | 6 | 5 |
| semver | 11 | 8 | 0 / 0 / 0 | 0 | 7 |

主动策略共读 26 次，得到 6 个排除、15 个允许、5 个未声明，净效用为 −0.5。轮换策略在 minimatch 上只发现 4 个，其他七种对照均发现 6 个。两流的多候选窗口都少于预注册的 10 个，semver 另缺任何可发现的排除。预测、选择和业务收益可在同一批数据上得到不同结论：历史内容改变了 12 个选择，但改变选择带来的排除数差为零。

新增的收益上限检查支持逐任务带符号的行动回报区间。只有一个行动时，重复选择该行动的增量严格为零；另一个行动的回报不确定时，保留上下界。本批按相同的可行读取名额枚举了所有候选，静态策略的可改进空间在两个流中都是精确的零。这个上限约束固定历史上的任何策略，未提供部署后的收益保证。[通用检查](../benchmarks/proactive/decision-headroom.py) · [逐任务上限](../benchmarks/proactive/evidence-upgrade/phase3-batch86/verification.json)

## 故障、复现和回退

首次在训练边界重启时，零次选择的排序分数为 JavaScript 的负零，JSON 回读还原为正零，导致恢复拒绝原决策。先固定独立反例，再将该分数归一到正零，保留原协议和初次运行的绑定记录。修复后，18 对有重启和无中断的执行逐笔匹配了 549 个选择、预测、付费清单和结果。独立评分器拒绝六种篡改，其中包括重哈希并重写账本的错误判定，以及把未购买的候选字节写入结算。原始归档审计覆盖 18 个包、297 个 tarball 和 145 次上游发布。全研究流单臂最高约 498 毫秒 CPU、615 毫秒宿主时间。这里验证的是已结算边界重启，未覆盖每一个写文件间隙。[恢复与篡改核验](../benchmarks/proactive/evidence-upgrade/phase3-batch86/verify.py)

在冻结的实验源码版本，可从仓库根目录运行以下命令。使用已升级的账本时，应通过批次 87 的隔离入口运行需要核验源码绑定的步骤。示例命令为 `python -B benchmarks/proactive/evidence-upgrade/phase3-batch87/frozen.py 86 score.py`。[账本升级与历史重放](operation-cancellation-readback-batch87.md)新执行目录应为空。原始归档缓存缺失时先运行采集器；已有归档和协议用于独立评分。

```powershell
$b = 'benchmarks/proactive/evidence-upgrade/phase3-batch86'
python -B "$b/collect.py"
python -B "$b/audit.py"
node --import tsx "$b/mechanism.mjs"
python -B "$b/headroom-cases.py"
python -B "$b/score.py"
node "$b/run.mjs" .verifier-tmp/triage-uninterrupted --uninterrupted
python -B "$b/verify.py" .verifier-tmp/triage-uninterrupted
```

该研究没有发布生产策略。回退运行时选择可使用同一审核入口的 static 或 rotation 对照，保留全部操作和判定凭据。对下一批任务，先固定候选和门槛，再由独立评分者报告静态策略的收益上限；已公布的这些标签只适于开发和回归。
