# 精确依赖声明能否跨发布复用

同一维护线的一次购买可以揭示消费包如何声明依赖。如果消费包把上游精确锁在自身版本，下一次消费包与上游发生补丁版本差异时，这条历史可能值得再核验。B104 将这个假设接入 Cordis 的发布审查工具。它改善了少量开发样本的预测，在两个预先指定的新流和一次独立复验中均未增加时间外净收益。策略保持显式启用。[原实验协议](../benchmarks/proactive/evidence-upgrade/phase3-batch104/protocol.json) · [主结果](../benchmarks/proactive/evidence-upgrade/phase3-batch104/results.json)

## 证据、动作和失效条件

`delivery-pin` 在同一租户、上游、消费包和消费包主版本内，统计已付费且可判读的历史清单数 n，其中依赖声明恰好等于当时消费包完整版本号的次数为 k。只有规范的裸版本字符串符合条件。缺少依赖、声明为范围或精确锁到别的版本都计为反例。未取回、不可判读和缺少来源版本的记录不参与这项估计。

预测器以 k/(n+2) 为权重，采用“候选完整版本与上游不同则会排除”的预测，余下权重沿用 B103 的条件预测。这是需要实测的混合预测。每次决策保存原始预测、每条来源凭据、匹配标志和权重，再按取回与判读概率得到最终报价。候选版本后来可能改变声明；本次告警始终要由当前购买的原始字节核验。[可执行规则](../src/runtime/release-review-pin.ts) · [运行入口](../src/runtime/release-review-runtime.ts)

`delivery-pin-probe` 还允许一次主动探测。原策略选择跳过、周期内至少尚有两次额度，且候选与上游同主版本但完整版本不同时，才考虑从未承诺审查的消费包。多个候选按包名排序。已承诺但尚未取得结果的操作也占用该包的探测资格。重启回归制造了“决策已入账、尚无读取”的故障，并核对下一周期仍由原决策负责这次购买。另一反例给出与历史预测相反的新清单，实际计为 −0.25。[故障回归](../benchmarks/proactive/evidence-upgrade/phase3-batch104/runtime-cases.mjs)

11 月的《Learning by Doing》讨论了如何由带验证强度的轨迹编译、审查和恢复技能。《Agent Skills Can Be Harmful》用匹配运行比较技能引入的功能退化和额外成本。本项目将预测规则、来源、适用范围与新任务验收分开保留，并让启用和关闭规则的代理各自实际付费。取证的训练支出也进入全程计分，与付费观测的研究问题一致。[Learning by Doing](https://arxiv.org/html/2611.01386v1) · [Agent Skills Can Be Harmful](https://arxiv.org/abs/2608.11888) · [ICML 2026 付费观测](https://proceedings.mlr.press/v306/gong26i.html)

## 同预算的自然发布流

每周最多读一份清单，每个租户和上游每八周最多承诺两次。每次读取 −0.25，当周声明经核验排除上游版本则 +1。所有实验臂使用相同权限，模型调用为零。推理、动作与整次网关墙钟分别记录为毫秒。分界日为 2024-01-07；收入衡量的是声明告警。五个原生实验臂包括主版本落后预测、该预测加探测、精确声明预测、精确声明预测加探测，以及跨分界日重启的最后一臂。各臂从空库独立运行。

| 发布流 | 精确声明加探测的时间外净收益 | 同样探测、关闭精确规则 | 精确声明加探测的全程净收益 | 同一预算下的时间外上限 |
| --- | ---: | ---: | ---: | ---: |
| TypeScript ESLint，新流 | 0 | 0 | 0 | 0 |
| Changesets，新流 | −0.50 | −0.50 | −1.00 | 0 |
| Angular DevKit，开发流 | 9.75 | 9.75 | 10.25 | 9.75 |
| TanStack Query，开发流 | 3.00 | 3.00 | 3.75 | 3.75 |
| AWS SDK，随后独立复验 | 0 | 0 | −1.00 | 0.75 |

两个新流共核验 821 份不同的原始发布清单，时间外均没有可核验的排除告警。Changesets 的探测使全程收益比同一规则关闭探测少 0.25。完整学习的时间外收益 −0.50，高于冻结的 −1.75，仍低于静态跳过的 0。两个新流都未取得一条能给精确声明规则正权重的历史。原先按维护线沿用旧声明的策略也作为事后对照单独从空库执行，两个新流的时间外收益均为 0。[独立计分](../benchmarks/proactive/evidence-upgrade/phase3-batch104/verify.py) · [可达上限与见证清单](../benchmarks/proactive/evidence-upgrade/phase3-batch104/ceiling.json.gz) · [旧策略对照](../benchmarks/proactive/evidence-upgrade/phase3-batch104/range-control.json)

在两个开发流，带正权重的时间外可判读候选分别只有 11 和 3 个，这些新清单都再次出现了同版本精确声明。在该子集中，Angular 对排除结果的条件 Brier 分数从 0.01585 降至 0.00587，TanStack 从 0.18750 降至 0.08741。TanStack 在相同历史上改变过一次选择，整条策略的净收益仍未提高。最初促成设计的 2025-01-05 漏报也未被修复。当周消费包为 5.62.12，上游为 5.62.15；此前实际买到的该包清单为 4.29.20 和 4.37.1。新规则正确地没有引用旧维护线，但按消费包终身一次的探测资格已在 4.x 用掉，5.x 缺少来源。[实际来源与覆盖率](../benchmarks/proactive/evidence-upgrade/phase3-batch104/coverage.json)

## 分别核算历史内容和购买价值

对每次实际探测，从当时的原始凭据一直运行到日历结束，比较付费并保留反馈、付费但遮蔽反馈、等待并保留额度。另做一支保留业务结论和工具交付反馈、仅遮蔽当次声明内容的回放。TypeScript 与 Python 分别计算分支选择和数值，原始可见路径逐周与 SQLite 回执核对。所有原实验及独立复验中的探测，保留该次声明文本相对仅保留判定结果，后续净收益增量都为 0。TanStack 有一笔购买相对等待带来 1 个单位的全程改善，遮蔽该次反馈未降低后续收益。各笔干预共享未来日历，不累加为策略收益。[完整路径](../benchmarks/proactive/evidence-upgrade/phase3-batch104/branches.json.gz) · [仅保留判定结果](../benchmarks/proactive/evidence-upgrade/phase3-batch104/verdict-only.json.gz)

只使用关闭精确规则、保留同样探测的行为日志时，两个新流与目标路径重合，终端权重 [1, 1]，流级有效样本量为 2。开发流出现零支持，终端权重 [1, 0]，有效样本量为 1；不能仅凭该行为日志识别两流的精确合计优势。各臂的定值来自独立执行。[日志支持域与界限](../benchmarks/proactive/evidence-upgrade/phase3-batch104/log-support.json)

## 用公开日历筛出可以复验的机会

新流出结果后，另行锁定四组未参与设计的包、准入条件与选择顺序。只读取发布索引中的包名、稳定版本和时间，在选择时屏蔽依赖声明。一个消费包维护线须在训练和评估两个阶段各自有至少相隔八周的同主版本差异机会；上游须有两个不同消费包满足条件。再按终身一次、每周期最多一次探测，计算消费包与周期的最大匹配作为探测数上界。这个上界允许挑选时机，实际策略还受定价和先前承诺约束。原始主结果保留。今后相同采集入口会先打印机会检查结果，单独执行 `--preflight` 只需公开版本元数据。[独立复验约定](../benchmarks/proactive/evidence-upgrade/phase3-batch104/replication-design.json) · [仅使用日历的准入结果](../benchmarks/proactive/evidence-upgrade/phase3-batch104/replication/admission.json)

只有 AWS SDK 通过筛选。538 份不同的原始清单另行校验，五个原生实验臂重新从空库运行。策略用掉四次训练探测。三份清单锁定了一个不同于消费包自身版本的精确版本，另一份缺少该依赖。训练成本 1.00，四次反馈对各自后续净收益的增量均为 0。时间外各学习臂和静态跳过均得 0，直接购买版本不等候选的静态策略得 −9.50。真实日历有一次可实现的告警，净收益上限 0.75。机会筛选解决了“无法触发”，清单结果则暴露了预测假设的适用边界。[独立复验结果](../benchmarks/proactive/evidence-upgrade/phase3-batch104/replication/results.json) · [实际清单声明](../benchmarks/proactive/evidence-upgrade/phase3-batch104/replication/coverage.json) · [付款与等待](../benchmarks/proactive/evidence-upgrade/phase3-batch104/replication/branches.json.gz)

AWS 的结果还提出了另一种解释。三份精确声明所用的版本，都恰好是消费包发布前当时已发布的最高稳定上游版本。为检验这条线索，另用 Python 做了事后回放，将“是否锁在自身版本”替换为“是否锁在发布时的上游版本”，保留原权重公式、探测方式、额度和价格。额外使用的公开发布时间尚未进入原始 Cordis 决策上下文；同一毫秒发生的上游发布按顺序未知处理。这个替换在 AWS 时间外买了三次，均未发现告警，收益从 0 降至 −0.75；在 TanStack 从 3.00 降至 0.50。两个最初的新流结果均未改善。解释已有三笔读取的机制，仍未通过后续任务的收益检验。[按发布时间回放的实现](../benchmarks/proactive/evidence-upgrade/phase3-batch104/timestamp-diagnosis.py) · [逐周预测与来源](../benchmarks/proactive/evidence-upgrade/phase3-batch104/timestamp-diagnosis.json.gz)

## 验收与回滚

~~~powershell
$b = 'benchmarks/proactive/evidence-upgrade/phase3-batch104'
python -B "$b/verify.py"
python -B "$b/verify-history.py"
python -B "$b/archive.py" --preflight
~~~

第一条离线核验原始预测、真实倾向概率、已付字节、独立分支、复验准入和业务结果。第二条使用归档的历史实现复跑此前批次。已有归档缓存时还可用 `archive.py --audit` 和 `replicate.py --audit` 复核上游 tarball。Node 22 和 24 上，两条原始新流的五个实验臂共 1,075 对决策逐项对照，重启臂也与连续运行一致。[跨版本对照](../benchmarks/proactive/evidence-upgrade/phase3-batch104/cross-version.json)

升级前可保存宿主数据目录，包括 SQLite、操作快照和网关日志。将 `releaseReview.reviewBudget.allocation` 从 `delivery-pin-probe` 改回 `delivery-pin` 可关闭额外购买；改回 `delivery-lag` 可恢复 B103 的纯定价策略。保留原周期与额度。旧决策按原凭据恢复，切换后的新决定使用新配置；降级二进制前先选择旧宿主可识别的配置值。
