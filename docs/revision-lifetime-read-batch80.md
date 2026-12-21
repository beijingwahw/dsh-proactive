# 修订有效期内的主动读取与反馈恢复

2026 年 12 月 8 日。四组新依赖对的结果没有达到策略晋升门槛。autoprefixer 的有效期规划成本为 8，低于静态预读的 10 和按需缓存的 14，但打乱已完成反馈后仍为 8。webpack-dev-server 上它比两个静态对照都贵。另已在实际结果账本修复了确认顺序导致的重启丢反馈问题。[注册协议](../benchmarks/proactive/evidence-upgrade/phase3-batch80/protocol.json) · [评分](../benchmarks/proactive/evidence-upgrade/phase3-batch80/results.json)

## 决策怎样从历史得到

每个 UTC 周初，执行器知道当前已发布消费方修订的身份。过去一周的首次上游需求、修订更换、无需求继续存活形成三个互斥观察。同一修订首次出现需求后退出预测风险集，直到出现新修订。模型用已结算风险周估计与修订年龄有关的三类概率，稀疏年龄组用全体观察平滑。面对一条未缓存的声明，执行器可提前读取，也可在未来的某周重新决定。

设本周发生需求的概率为 D，无需求且保持同一修订的概率为 S，读取成本为 c，到达后再读额外等待价为 w。推迟一周的期望成本为 D(c＋w)＋S·V(下一周)。提前读需付 c，两者中较低者为 V。本批视界最多八周，到实验终点截断，终值为零。代码走的是实际读决策和原始操作收据。在解析反例里，有效期内出现需求的概率超过一半，最佳动作仍是再等一周。独立测试枚举了四个视界的停止计划。[规划器](../src/runtime/revision-read-planner.ts) · [数学反例](../benchmarks/proactive/evidence-upgrade/phase3-batch80/check-planner.mjs) · [执行器](../benchmarks/proactive/evidence-upgrade/phase3-batch80/actor.mjs)

这项设计结合了三种不同的研究问题。ATRBench 要求当期获取证据，再用以后的任务检验价值；本域允许等到发布后再读，因而计入了延后获取信息的机会。Ma 与 Tzamos 研究付费购买信息与停止规则，其理论前提没有直接移植到本项目。Chen 与 Cheng 的 12 月 5 日修订稿把未来决策损失作为记忆的价值尺度，并报告了依赖分布改变后未能复现的增益。这里同样保留可执行的静态策略和预注册失败条件。[Wu 等，EMNLP 2026](https://aclanthology.org/2026.emnlp-main.1505/) · [Ma 与 Tzamos，ICML 2023](https://proceedings.mlr.press/v202/ma23g.html) · [Situated Memory，v2 预印本](https://arxiv.org/abs/2611.37601v2)

## 任务、成本与时间外成绩

四个消费方与上游的身份、窗口、动作、估计式、八个策略及门槛在收集发布数据前冻结。使用 2025-05-25 至 2026-12-06 的 80 个完整周，前 40 周训练，后 40 周评估。所有策略使用同一个声明解释器，每阶段有 80 次读取额度，无外部模型调用。训练阶段都在发布到达后按需读取。相同不可变身份可跨阶段复用原声明，每次新答复要落独立验收文件。每次读取计 1 单位，到达后再读另计 1 等待单位，CPU、墙钟、字节和身份检查次数另存。周初采用已发布的最大稳定消费方版本；一周内发生的消费方发布从下一个周界生效。[数据采集](../benchmarks/proactive/evidence-upgrade/phase3-batch80/collect.py) · [独立评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch80/score.py)

| 消费方 | 发布任务；已验证 | 有效期 | 冻结 | 重置 | 打乱 | 周预测 | 静态预读 | 按需缓存 | 每次重读 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| electron-builder | 24 / 24 | 17 | 17 | 32 | 17 | 22 | 17 | 32 | 48 |
| autoprefixer | 15 / 15 | 8 | 9 | 14 | 8 | 14 | 10 | 14 | 30 |
| webpack-dev-server | 16 / 16 | 7 | 6 | 6 | 7 | 5 | 5 | 6 | 32 |
| eslint-plugin-import | 3 / 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 6 |

独立核对 8 份 registry 响应中的 2,426 条版本记录，以及 156 个不同归档内声明文件的 SHA-512 和原始字节。四个面板一共 58 个评估任务，每个策略产出 55 个可验收答复。electron-builder 的 24 项均不满足其固定版本；autoprefixer 的 15 项均满足；webpack-dev-server 的 16 项包含 11 项满足和 5 项不满足。eslint-plugin-import 的原始清单没有直接声明 resolve，三项都保留为未验收。缓存命中或零新增读取都不产生目标收益。面板和解释器没有在看到数据后更换。[原始归档核查](../benchmarks/proactive/evidence-upgrade/phase3-batch80/audit-archives.py) · [分项计数](../benchmarks/proactive/evidence-upgrade/phase3-batch80/results.json)

**历史反馈改变了一些预测，没改变打乱对照的任何动作。** 在两臂均可读取的周里，electron-builder、autoprefixer 和 webpack-dev-server 分别有 15、6 和 2 次有效期概率发生变化。160 个评估周中，完整学习和打乱反馈的提前读取选择始终相同。autoprefixer 用 8 次提前读取消除了冷读，其中 1 次读到的声明在评估结束前没有被用于验收。webpack-dev-server 多付了 1 次始终没用上的预读，仍需 3 次冷读。固定这些已执行的动作后，它的成本对任何非负等待价都比按需缓存多 1 个单位。当前数据支持精确缓存与有条件的静态预读，为学习历史排序支付额外成本的依据仍不足。[逐周动作差异](../benchmarks/proactive/evidence-upgrade/phase3-batch80/action-differences.json)

每次实验产生 3,320 份行动前决策收据。独立 Python 评分器从完整发布索引重建需求，并按可能的首次购买时点枚举成本。Brier 分数只用原收据上的预测，对处于风险集的周计算。九类篡改均被拒绝，包括改写未来标签相关字段、成本、时间、行为概率、验收文件及操作状态。原实现和下述账本修复后的实现均从空进程独立运行，语义指标一致。行为选择是确定性的，未选动作在单条轨迹上没有支持；各策略结果来自分别执行的回放。

## 世界模型的时间外预测

另用仓库导出的 `WorldModel.forecastScopeWindow` 逐周预测上游需求与下个周界的修订更换。两个事件允许在同一周发生。只有当前修订尚未出现首次需求的周才进入风险集。独立子进程先提交预测，再收到该周真实结果。每个面板在七个边界重启并重投最后一条观测，全部预测及来源与连续运行一致。独立 Python 评分器用源发布时间核对了每条预测涉及的窗口、计数、时间戳和两个边际概率。[世界模型回放](../benchmarks/proactive/evidence-upgrade/phase3-batch80/world-holdout.mjs) · [独立评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch80/score-world.py)

| 消费方 | 评估风险周 | 需求 Brier，持续更新 / 冻结 | 更换 Brier，持续更新 / 冻结 |
|---|---:|---:|---:|
| electron-builder | 40 | 0.2451 / 0.2401 | 0.2451 / 0.2401 |
| autoprefixer | 26 | 0.2088 / 0.2034 | 0.1575 / 0.1553 |
| webpack-dev-server | 14 | 0.1831 / 0.1846 | 0.1282 / 0.1256 |
| eslint-plugin-import | 0 | 无样本 | 无样本 |

Brier 越低越好。持续更新只在 webpack-dev-server 的需求预测上改善。此项事后诊断没有更改任何策略选择。另按已发生的需求计算，在三个可完整验收的面板上，若预先知道未来，最低评估成本分别为 16、7 和 3 个单位。有效期策略比这三个下界多付 1、1 和 4 个单位；最后一项由一次未使用的预读和三次冷读构成。下界仅衡量可改善的空间。[预测评分](../benchmarks/proactive/evidence-upgrade/phase3-batch80/world-scores.json) · [成本分解](../benchmarks/proactive/evidence-upgrade/phase3-batch80/opportunities.json)

## 反馈确认与故障恢复

实际入口是结果账本的学习投递、策略投递和文件域批量确认。此前，所有者检查点还没确认，账本就可能已经从磁盘队列删除待投递结果。最小反例在确认第 1 条期间追加第 2 条，随后令外部检查点失败；重开账本只找回第 2 条。另两个先行反例复现了异步确认被当作成功，以及预检回调可重入同一次投递。[修复前](../benchmarks/proactive/evidence-upgrade/phase3-batch80/delivery-before.json)

现在，所有者看到拟确认的状态，在它同步确认以前，并发追加写出的本地快照仍带原待投递前缀。确认后才提交本地删除。错误或中断后的重投保留原决策 ID 与顺序，消费端仍需按稳定身份去重。异步检查点、异步持久化和可调用 thenable 均不能作为同步确认。新增进程中断测试在检查点内部直接退出，重启后按序收到了原来的两份结果。原有快照格式、独立学习队列和公开 ABI 均保留。此变更直接运行在已有投递链，新的有效期规划器只启用于研究回放。[核心实现](../src/runtime/counterfactual-decision-ledger.ts) · [18 项投递验证](../benchmarks/proactive/evidence-upgrade/phase3-batch80/delivery-after.json)

## 复现和回滚

在仓库根目录运行如下命令。对已有记录评分无需联网。采集器保留原始响应和归档于专用临时目录，归档审计可接受该目录的路径。回放脚本从冻结的研究版本或本批修复后的指定版本恢复源代码，不会改写工作树。输出目录须为空。

```powershell
$study = 'benchmarks/proactive/evidence-upgrade/phase3-batch80'
node --import tsx "$study/check-planner.mjs"
python "$study/score.py"
node "$study/world-holdout.mjs"
python "$study/score-world.py"
python "$study/opportunities.py"
python "$study/replay.py" .verifier-tmp/lifetime-repeat --repaired
python "$study/score.py" --repaired --runs .verifier-tmp/lifetime-repeat --out .verifier-tmp/lifetime-repeat.json
node --import tsx scripts/verify-attempt-learning-delivery.mjs
```

撤回本批生产投递变更可在对应源版本上反向应用补丁，再重建 ESM。研究程序独立保留。已在隔离副本反向应用，在还原的运行时上验证五项新增回归失败，并重建出与上一批相同的 ESM。回滚重新引入反馈丢失风险。[回滚补丁](../benchmarks/proactive/evidence-upgrade/phase3-batch80/rollback.patch)

```powershell
git apply --reverse --check benchmarks/proactive/evidence-upgrade/phase3-batch80/rollback.patch
git apply --reverse benchmarks/proactive/evidence-upgrade/phase3-batch80/rollback.patch
node node_modules/tsdown/dist/run.mjs src/index.ts --format esm --dts
```
