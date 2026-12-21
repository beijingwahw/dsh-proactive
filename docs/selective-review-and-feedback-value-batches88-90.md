# 哪些读取值得做，哪些经验值得保留

2026-12-08。在预先固定的第二组 npm 任务中，按消费者分别统计训练期的已核验结果，足以改善 commander 的后续审核。在每次读取花费 0.25 个告警单位时，这条冻结规则读了 15 份清单，找到全部 13 个可发现的声明排除，净收益 9.25。相同训练预算下，始终读取排在首位的消费者花了 31 次读取，找到 8 个，净收益 0.25。另一条 chalk 任务流没有可发现的排除，冻结规则多花了四次读取。综合两流的晋升条件未通过。[独立复验协议](../benchmarks/proactive/evidence-upgrade/phase3-batch90/protocol.json) · [逐决策结果](../benchmarks/proactive/evidence-upgrade/phase3-batch90/results.json)

## 从论文到可证伪问题

《Not All Information Is Worth Asking For》把一次取证的价值与它改变决定的概率及成本联系起来。《Scores Are Not Decisions》把停止与继续获取工具的差额作为训练信号。《Benchmarking Continual Learning in Orchestration Agents》进一步表明，过去有用的记录在环境变化后可能失效。由此得到三个可以分开检验的问题：是否应该跳过一次读取、按对象保留历史结果是否比只知道总体频率有用，以及一次额外探索是否提高了后续净收益。本文的定期探索是一个可证伪对照；没有把它当作上述论文算法的复现。[决策导向的信息获取](https://arxiv.org/abs/2610.32181) · [有成本的停止决策](https://arxiv.org/abs/2607.27083) · [持续编排](https://arxiv.org/abs/2612.00604)

## 任务、收益与证据

一个周日窗口是一项任务。候选是当周发布过稳定版本的消费者，每个消费者取截至周界最近发布的版本；上游目标是截至同一周界语义版本最高的稳定版本。工作进程可以跳过或读取一个候选。它在看到清单前用已有决策账本写下候选、预测、选择概率、成本、策略版本和所用历史收据。选择后，宿主才交付该候选的原始清单字节；工作进程核对内容摘要、包名和版本，按原始收据写入专属判定文件。每个经营操作及其尝试沿用已有操作账本的身份。[工作进程](../benchmarks/proactive/evidence-upgrade/phase3-batch88/actor.mjs) · [独立评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch88/score.py)

一次可验证的排除获得 1 个告警单位。排除的含义是：消费者的直接声明属于支持的精确、caret 或 tilde 三段范围，并排除了该上游版本。允许、无直接声明、不支持的声明分别记录；每次已付费读取都扣除固定读价。跳过没有清单、尝试或目标收据，记录为未执行。未选候选仅在独立评分时取出标签，以计算上限和校准误差。净收益按窗口相加，负值表示读取成本超过发现收益。这是单周声明判定，不代表安装失败、真实告警损失或货币回报。

每个任务流观察 152 周，起始边界为 2024-01-07，训练截至 2025-07-06，之后 74 周留出至 2026-12-06。所有方法训练时都按相同轮换规则购买，同一批中模型调用均为零。每个非空周至多读一次，每份最多 65,536 字节；每臂 5 秒 CPU、60 秒宿主墙钟上限。存档涵盖实际运行时的推理、交付等待、读取和核验时间。高价 0.5 是另一次实际执行；主价预先定为 0.25。[第一组协议](../benchmarks/proactive/evidence-upgrade/phase3-batch88/protocol.json)

## 第一组结果与一个会夸大收益的缺陷

在 ajv 的 44 个留出机会中，带定期探索的策略以 41 次读取找到 35 个排除，主价净收益 24.75。去掉探索后仍是 24.75，冻结内容估计也是 24.75。picomatch 的 15 个机会都没有可发现的排除，一次主动探索花去 0.25。原始实验有 36 对独立执行、2,214 个对齐决策。评分器拒绝包括伪造跳过奖励、购买记录和重写预测在内的八种篡改。[初始评分](../benchmarks/proactive/evidence-upgrade/phase3-batch88/results.json) · [恢复与篡改检验](../benchmarks/proactive/evidence-upgrade/phase3-batch88/verification.json)

代码审查发现，原来的擦除对照把每条被遮蔽的声明计入“未发现排除”的分母，导致即使没有得到任何可见结果，预测也随购买次数下降。修复让内容估计停在预先声明的 1/3 先验，同时保留公开的购买次数及其对探索分配的影响。实际读到的无直接声明仍是一次真实的零告警观察。六个合成机制反例从 1/6 提升为 6/6。为保留实验记录，修复后的对照使用单独的源码绑定，在原任务上实际重跑。ajv 主价下对擦除组的优势由 23 降至 **3.75**。[修复实现](../src/runtime/release-triage.ts) · [修复后实际运行](../benchmarks/proactive/evidence-upgrade/phase3-batch89/runs/results.json)

事后诊断将每条历史声明替换为其原始二值判定，在两种价格、两条流上复现了每个行动前预测和选择。随后实现了一条只在训练期更新的规则。对每个消费者独立估计排除率为（1 + 已核验排除数）/（2 + 已付费判定数），选最大估计值，仅当它严格超过读价才读。该规则在 ajv 以 39 次读取找到 35 个排除，主价净收益 25.25；在 picomatch 全部跳过，净收益为零。这两条流参与了规则发现，另设独立复验。[二值诊断](../benchmarks/proactive/evidence-upgrade/phase3-batch88/diagnosis.json) · [冻结规则](../src/runtime/frozen-review-frequency.ts) · [事后规则实际执行](../benchmarks/proactive/evidence-upgrade/phase3-batch89/frequency-runs/results.json)

## 新依赖对的独立复验

在下载第二组清单前固定 chalk 和 commander 的 16 个消费者、公式、两种读价、11 种策略和门槛，保持第一组的时间切分及付费方式。pooled-frequency 在相同训练记录上只学总体排除率。myopic 用后来实际买到的声明继续学习，只有预期收益超过价格才读。probe 使用相同规则，在预期不足时每逢第八个非空评估机会尝试一次低风险读取，最后四个日历周停止额外探索。所有训练轨迹都逐笔核对了选择、字节及判定。[冻结和汇总对照](../benchmarks/proactive/evidence-upgrade/phase3-batch90/policy.ts) · [验收实现](../benchmarks/proactive/evidence-upgrade/phase3-batch90/analyze.py)

| 主价 0.25 | 训练期排除 / 读取 | 留出机会 | 有发现的最高可行窗口数 | 按消费者冻结的排除 / 读取 / 净收益 | 仅学总体频率 | 持续更新，无额外探索 | 定期探索 | 始终读取 / 始终跳过的净收益 |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | --- |
| commander | 20 / 41 | 31 | 13 | 13 / 15 / **9.25** | 0.25 | 9.25 | 9.00 | 0.25 / 0 |
| chalk | 0 / 13 | 21 | 0 | 0 / 4 / **−1.00** | 0 | −0.50 | −1.00 | −5.25 / 0 |

2025-09-07，commander 14.0.0 同时遇到 mocha 11.7.2 和 terser 5.44.0。训练时 terser 的 18 份付费清单全部排除过相应上游版本，mocha 的 17 份均未排除。冻结规则给两者的预测分别为 0.95 和约 0.053，选择 terser 并验证排除；按名称选 mocha 得到无直接声明。这个差异可以从两个独立执行取得的清单复核。chalk 中则有消费者只积累过一份零发现的清单，平滑估计 1/3 仍高于主读价，这会触发没有收益的读取。

读价升到 0.5 时，冻结规则在 commander 用 13 次读取找齐 13 个排除，净收益 6.5，达到该固定流的事后上限；chalk 的冻结规则全部跳过，达到零收益上限。主价下的 commander 通过了针对始终读取、始终跳过、擦除反馈和总体频率四项对照的门槛，与无额外探索的持续更新策略打平。chalk 缺少可超越始终跳过的空间，两流共同晋升的门槛没有通过。与 myopic 配对，probe 在两个流和两种价格下的非探索窗口净收益增量均为零，差额全部是探索当周的净损失。[逐臂净收益、预测与选择](../benchmarks/proactive/evidence-upgrade/phase3-batch90/results.json)

第一组独立核对 18 个包、166 个 tarball，第二组核对 18 个包、145 个 tarball。第二组每臂最高 545 毫秒 CPU、约 690 毫秒宿主墙钟。修正对照与事后规则的 10 对运行核对 553 个决策；第二组的 44 对重启和不中断运行核对 2,332 个决策。第二组首次运行后，临时核验目录缺少旧评分器载入的协议文件；补入该依赖，重新绑定并执行所有方法，协议、数据和策略没有变动。以上均为有真实发布及清单的历史任务，未采集在线用户指标。[修正复验](../benchmarks/proactive/evidence-upgrade/phase3-batch89/verification.json) · [独立批恢复结果](../benchmarks/proactive/evidence-upgrade/phase3-batch90/verification.json)

共享操作账本更新后，长视界报告仍绑定旧的 ESM。重新执行后，完整轨迹压缩包逐字节一致，逐世界评分、汇总和比较一致。新报告记录当前运行时代码绑定，独立长视界校验通过 655/655。可塑性回归通过 70/70，POMDP 回归通过 46/46，前瞻执行事实、操作账本、金丝雀和公开 ABI 检查也通过。[当前长视界报告](../benchmarks/proactive/long-horizon-report.json) · [此前报告归档](../benchmarks/proactive/evidence-upgrade/phase3-batch90/prior-long-horizon-report.json.gz)

## 重放与回退

在仓库根目录运行。重新执行整组时使用新的输出目录，以保留原始收据。缓存缺失时先运行相应批次的 collect.py 以取回并验证原始归档。历史入口会还原绑定的研究源码到临时目录；当前工作树的遮蔽处理可独立检验。

```powershell
$b = 'benchmarks/proactive/evidence-upgrade'
python -B "$b/phase3-batch87/frozen.py" 88 score.py
node --import tsx "$b/phase3-batch89/mask-cases.mjs"
python -B "$b/phase3-batch89/replay.py" score
python -B "$b/phase3-batch89/replay.py" score --control frequency
python -B "$b/phase3-batch90/study.py" score
python -B "$b/phase3-batch90/study.py" audit
python -B "$b/phase3-batch90/study.py" run --runs .verifier-tmp/review90-new --uninterrupted
python -B "$b/phase3-batch90/study.py" compare --repeat .verifier-tmp/review90-new
```

两种读取策略均由显式研究入口运行，未启用为 Cordis 默认策略，也未修改公开 ABI。研究运行可切回始终跳过或既有读取对照并保留原始记录。若需复现错误遮蔽行为，在匹配源码版本上反向检查并应用修复补丁；这会恢复对不可见结果的错误计数。用于科学比较应优先采用上面的隔离重放入口。[遮蔽修复回滚补丁](../benchmarks/proactive/evidence-upgrade/phase3-batch89/rollback.patch)
