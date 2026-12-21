# 第 78 批 · 一次付费读取应该放在哪一周

在两个已有 npm 发布历史面板上，每两周允许读取一次文件。原生工作进程在执行前记录选择概率，获取文件证据后决定是否派发，独立评分器依据发布包字节、实际尝试和终态结算。静态策略相对自己的无读取对照分别增加 **29.1 和 66.6 工作积分**。在相同的随机读取时机下，持续更新模型相对冻结和静态策略的实际增益均为 **0**。此次保留实验接口，线上策略没有晋升。[主协议](../benchmarks/proactive/evidence-upgrade/phase3-batch78/protocol.json) · [独立结果](../benchmarks/proactive/evidence-upgrade/phase3-batch78/study-results.json)

## 观测如何影响后续动作

沿用第 76 批的模型、两种文件读取权限、发布包、派发随机数和时间切分。每个面板含 21 个训练窗口和随后的 42 个评估窗口，每个评估窗口最多尝试一次业务动作。模型使用最多 32 个已验证窗口更新联合预测，无外部语言模型调用。第一周决策的候选为等待或读取当时模型选中的文件，各占一半概率。第二周依据首周操作账本中的真实尝试确定是否还有读取额度。恢复时使用原收据，训练、耗尽和第二周均不抽取新的时机随机数。[运行时](../src/runtime/file-paired-read.ts) · [端到端边界与恢复反例](../scripts/check-randomized-read-pairs.mjs)

主实验包含 16 条实际运行轨迹。读完主结果后，另登记 4 条无读取轨迹，分别运行同一构建的完整学习与静态模式。共 1,260 个模式内任务执行，来自两个面板各 63 个窗口。各比较共享窗口和派发随机数，不能把这些重复执行当作 1,260 份独立样本。下表是同一时间段内 42 个任务的累计工作积分。[补充协议](../benchmarks/proactive/evidence-upgrade/phase3-batch78/no-read/protocol.json) · [补充评分](../benchmarks/proactive/evidence-upgrade/phase3-batch78/no-read/results.json)

| 发布包面板 | 静态无读取 | 静态付费读取 | 付费读取带来的额外达标数 | 完整学习付费读取 | 完整学习相对静态 |
|---|---:|---:|---:|---:|---:|
| ESLint / Prettier | 103.6 | 132.7 | 3 | 132.7 | 0 |
| webpack / stylelint | 68.1 | 134.7 | 6 | 134.7 | 0 |

每个付费组实际读取 21 次，共扣 8.4 分。每个任务计推理 0.2、等待 0.1、验收 0.4 分，尝试派发再扣 1 分，执行未命中再扣 0.5 分。错过经核验的变化扣 2 分，命中得 10 分。评分器逐窗口核对凭据和读取字节，未购买证据的窗口在相应无读取对照中派发和收益均相同。CPU 和实耗时单列在结果中，这些积分价格是协议约定值。[评分器](../scripts/verify-randomized-read-pairs.mjs)

两个面板中，完整学习与静态策略都有 41 个窗口的行动前预测不同。ESLint 面板最终派发完全相同。webpack 面板有 3 个派发不同，三个窗口的收益均相同。webpack 的逐步重置与打乱反馈组实际得分分别为 147.2 和 159.7，均高于完整学习的 134.7。仅凭 Brier 分数变化或读取后预测更准，无法给历史学习结算额外收益。[逐项消融](../benchmarks/proactive/evidence-upgrade/phase3-batch78/study-results.json)

## 有支持的离线比较仍可能给错方向

预先指定的时机规则是上一周第一个包安静时先读，否则第二周读。参照策略固定在第一周读。目标量是同一面板 21 对任务的净收益差。首周真实概率和当时上下文已冻结，次周为条件确定性动作，每对只加权一次。估计器以每对可能回报区间的中点作中心化，用逆概率权重求和。每对回报界为 [−8.8, 16.2] 分，对不同时机的任务对使用有界 Hoeffding 区间，两个面板合计错误率至多 5%。推断以固定窗口、相同派发随机数、全窗口验收使以后模型状态与时机无关为条件。[实验协议](../benchmarks/proactive/evidence-upgrade/phase3-batch78/protocol.json)

| 面板 | 目标 / 参照有效样本量 | 离线估计 | 同时覆盖区间 | 两策略分别执行所得差值 |
|---|---:|---:|---:|---:|
| ESLint / Prettier | 11 / 10 | +12.0 | [−327.16, 351.16] | −12.5 |
| webpack / stylelint | 12 / 11 | +25.0 | [−197.03, 225.00] | 0 |

另用两份固定时机的实际轨迹作事后校核。整数枚举得到，ESLint 的 2,097,152 种有效分配中约 39.7% 会给出正估计，均值恰为 −12.5。webpack 的 512 种分配中约 47.1% 会给出正估计，均值为 0。每对总要读一次，因此仅凭这份时机日志评估“两周都不读”的策略时返回空值。表一的收益来自单独执行的无读取轨迹。两个包面板已在第 76 批使用，这两组数据只用于机制诊断。新包的预登记检验见下一节。[数值与原始决策索引](../benchmarks/proactive/evidence-upgrade/phase3-batch78/study-results.json)

## 先冻结条件再检验未见包

在查询 registry 前，另行登记了 Jest / Mocha 和 Sass / Less 两组包、三项验收条件及全部抽样序列。这四个包均未进入此前登记的发布包面板。每组从 2025 年 9 月 21 日起取 64 个周界快照，前 21 个窗口用于预热，此后 42 个窗口评分，终点为 2026 年 12 月 6 日。两组包分别代表测试工具和 CSS 预处理器，属于人工选取的两个任务组；其日历与开发数据有重叠。每组 12 个方案均经原生入口独立执行。系统 tar 对 52 个唯一发布包独立提取了 256 份成员字节。[预登记协议](../benchmarks/proactive/evidence-upgrade/phase3-batch78/transfer/protocol.json) · [发布包核验](../benchmarks/proactive/evidence-upgrade/phase3-batch78/transfer/member-audit.json)

| 未见包面板 | 静态不读 | 静态付费读 | 完整学习付费读 | 静态读取增益 | 持续更新相对静态 |
|---|---:|---:|---:|---:|---:|
| Jest / Mocha | −32.4 | −13.8 | −37.8 | +18.6 | −24.0 |
| Sass / Less | 42.6 | 55.2 | 46.2 | +12.6 | −9.0 |

静态策略在训练期和其他组使用相同历史，评估期保持模型固定，并可按当次购买的证据改变派发。两组各花 8.4 分购买 21 次读取。Jest / Mocha 的失败派发从 34 次降至 16 次，达标始终为 6 次，仍然净亏损。Sass / Less 的失败派发从 28 次降至 14 次，达标始终为 14 次。每避免一次失败派发节省 1.5 分，逐项解释了两个面板的全部增益。固定这些已执行动作，单次读取的盈亏平衡价分别为 27/21 和 1.0 分。把最终派发按其冻结概率积分后，静态读取相对无读取的增益仍为 +18.9 和 +14.475 分。[独立评分结果](../benchmarks/proactive/evidence-upgrade/phase3-batch78/transfer/results.json)

完整学习在 Jest / Mocha 比静态少达成 3 个目标。两者在 Sass / Less 达标数相同，完整学习多做 6 次失败派发。事先登记的三项条件中，仅静态付费读取相对静态不读的收益在两组都通过。持续学习和按上一周安静程度选时机均未通过。对每组各 42 个评估窗口，完整学习付费读和完整学习不读的四格联合模型先验计数逐窗完全相同。窗口结束时，两组都收到两份文件的完整验收结果，购买信息的独有作用止于当前派发。[逐窗重算程序](../benchmarks/proactive/evidence-upgrade/phase3-batch78/transfer/score.mjs)

Wu 等在 EMNLP 2026 的 ATRBench 将信息获取与收益置于不同会话。本项目下一项可检验的任务可以取实际声明了依赖关系的包，对后来任务验收兼容性，在第一项任务留下付费取得的依赖范围及其有效期。独立评分器保存完整真值，学习器按真实可见时间读取证据。Lee 与 Kosorok 的 2026 年预印本讨论动作后按廉价代理信号决定是否获取主结果。其理论假设与当前的行动前文件读取不同，可借鉴的做法是在决策、可见信号、付费核验和最终收益之间分别留凭据。下一轮须先证明有两项当下观察相同、因历史证据不同而应采取不同动作的真实任务，再比较后续收益。[ATRBench，EMNLP 2026](https://aclanthology.org/2026.emnlp-main.1505/) · [主结果获取的序贯设计](https://arxiv.org/abs/2610.06610)

已用这两组包的原始发布字节做了第一项可识别性检查。固定同一个上游版本 chokidar 5.0.0，在其发布后的 54 个周界，Mocha 和 Sass 都曾改变声明的兼容范围。以包名复用上周结论会在这两次切换时给错答案。按消费者清单与候选清单的双重摘要复用时，108 次查询中有 81 次命中较早的确切证据，其余 27 次需要首次读取。该检查只验收声明范围，前提是宿主已提供可信的内容身份。它说明后续学习试验必须加入精确缓存对照，并为身份守卫、读取与后续验收计费。实测安装兼容性和持续学习带来的额外收益仍待检验。[数值与切换版本](../benchmarks/proactive/evidence-upgrade/phase3-batch78/dependency-history/results.json) · [可重跑诊断](../benchmarks/proactive/evidence-upgrade/phase3-batch78/dependency-history/score.mjs) · [npm 版本范围语义](https://docs.npmjs.com/cli/v6/using-npm/semver/)

## 论文与下一项可证伪预测

MemoryArena 将后续行动设计成依赖先前任务的反馈。对应到本域，可以直接计数历史究竟改变了哪些预测、派发与达标结果，本次 41 个预测差异给出了可检验的反例。Huang、Dinh 和 Oliva 的 TAFA 把联合有用的观测组合整理成有限模板，式 2 对训练样本采用已知结果下的最佳模板。实际部署还需依据行动前信息选择模板。下一项预测是，学习“在什么可观测条件下，付费证据会跨过派发阈值”比仅学习发布频率更可能增加净收益。应在早期包上确定模板与价格，在按时间和包名双重隔离的新序列中逐项验收。当前两个面板可用作开发数据。[MemoryArena，ICML 2026](https://proceedings.mlr.press/v306/he26am.html) · [TAFA 原文 §3](https://arxiv.org/html/2508.18380)

π-Bench 将持续工作流中的主动发现与任务完成分别评估，前者的提升不能直接充当后者的结果。本批分别发布抽样、派发、达标和净收益。Waudby-Smith 等研究了可提前停止的上下文赌博机离线推断。本批样本数与目标策略事先固定；线上连续查看直至晋升需要与该停止方式匹配的推断。[π-Bench](https://arxiv.org/abs/2605.14678) · [Anytime-valid off-policy inference](https://arxiv.org/abs/2210.10768)

## 历史评估、复验与回滚

上轮全仓运行有 9 个失败。两份预测校准归档以各自绑定的源码各通过 32,727 项，可变文件系统归档通过 110,794 项。当前构建重新生成并评分了 696 个干预场景、240 个信任仲裁场景及长视界轨迹，长视界 531 项通过且解压后的轨迹字节完全相同。信任仲裁允许协议按仓库相对路径定位，并核对协议内容摘要。[可重跑的独立复算](../benchmarks/proactive/evidence-upgrade/phase3-batch78/replay-controls.mjs)

合成影子试验的旧测试曾把空修改计为一次成功拒绝。现在分别把未更改输入和实际篡改输入交给同一验证函数。归档环境 Node 22.18.0 精确重放 16,132 个检查点。Node 24.22.3 在旧归档第一站点的第 6 个检查点首次出现浮点差异，用该版本重新生成的证据同样通过 18 项校验。[合成验证器](../scripts/verify-synthetic-natural-shadow-pilot.mjs) · [逐项复核记录](../benchmarks/proactive/evidence-upgrade/phase3-batch78/verification.json)

当前审计逐个核对 328 个默认验证器与 10 个归档验证器，并绑定实际读取的目标清单内容。12 项检查通过 11 项，余下一项如实报告当前工作树有 25 份文件不同于历史目标索引。已找到这 25 份文件的原始字节，在独立目录复原全部 449 项索引，7 项历史目标审计通过。早一版安全报告绑定 212 个验证器时期的源码，后来的目标索引绑定 213 个验证器时期的源码。两份记录不能共同证明当前版本通过。最终在隔离副本重建并执行全部 328 项，319 项通过，9 项失败，零超时，源工作区零漂移。失败项与上一版相同，新时机验证器通过。历史环境单独通过的项目保留在复算表中。[可复原的历史材料](../benchmarks/proactive/evidence-upgrade/phase3-batch78/replay) · [当前审计](../benchmarks/proactive/independent-safety-evidence-audit.mjs)

还复现了零预算时重新打开已完成轨迹会报错的情况。主机预留了一个随机数，运行时没有消费它。运行器现在按实际剩余额度检查收据，第二次打开后读取次数仍为零，原轨迹逐字节保留。[运行器](../scripts/run-native-file-history.mjs)

```powershell
node node_modules/tsdown/dist/run.mjs src/index.ts --format esm --dts
node scripts/verify-randomized-read-pairs.mjs
node benchmarks/proactive/evidence-upgrade/phase3-batch78/transfer/score.mjs
node benchmarks/proactive/evidence-upgrade/phase3-batch78/replay-controls.mjs
git apply -R --check --ignore-space-change benchmarks/proactive/evidence-upgrade/phase3-batch78/rollback.patch
```

新时机规则显式启用。已在独立副本逆向应用补丁并重建，得到第 77 批的 ESM。旧版固定时机策略在首周计划后升级，能执行该次付费读取；随后带着第二周凭据切回旧版，两周共有一次真实读取尝试。使用新时机规则的在途操作需要由能识别该收据的版本结算，切换新任务时另开状态目录。[代码回滚补丁](../benchmarks/proactive/evidence-upgrade/phase3-batch78/rollback.patch)
