# 预读一次清单能支持多少次有效判断

在四组预先选定的依赖上，11 种策略各自正确验收了全部 30 次评估期发布。按历史验收结果学习的策略花费 5 个单位，总是预读花费 6，按需读取花费 8。冻结学习、打乱反馈、只看公开发布的策略也各花费 5。完整策略保留在研究入口。实验采用真实历史发布和脚本化的依赖声明审查，等待价格是实验设定。[冻结协议](../benchmarks/proactive/evidence-upgrade/phase3-batch83/protocol.json) · [独立评分](../benchmarks/proactive/evidence-upgrade/phase3-batch83/results.json)

## 一份清单的两种预测

现有执行器会复用同一消费方版本的清单。版本有效期内可能产生多份验收文件，而提前读最多只能节省首次被动读取的等待成本。新策略在每次周初选择前同时估计清单能产生几次已核验判断，以及推迟到各个候选周再读的预期成本。前者以任务数为单位，后者以读取和等待成本为单位。对 2026 年 11 月的主动特征获取论文，本批采用了原始结果可验时计算动作代价的思路。该论文使用训练期完整特征构造教师，本实验只能在历史窗口完整结束后纳入已观察到的结果。[Meng 等，原始预印本](https://arxiv.org/abs/2611.26598) · [策略实现](../src/runtime/revision-yield.ts)

学习器只收到本次执行已购买的清单、已公开的发布和本次执行落盘的验收文件。它逐条核对来源、版本、声明范围和验收结论。允许和拒绝都算有效判断，缺失单独计数。在当时仍可能发生首次需求的起点中，只取已经完整经历对应预测时域的样本，即使某一版本提前失效也要等到统一的入样时间。每次最多取最近 32 个起点，分别计算预读推迟 1 至 8 周的代价。验收数量通过上周反馈进入上下文，成为下一次决策可用的信息。[执行入口](../benchmarks/proactive/evidence-upgrade/phase3-batch83/actor.mjs) · [独立时间顺序评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch83/score.py)

## 新时间窗与失败案例

新窗口为 2023-11-12 至 2025-05-25，每组前 40 周训练、后 40 周评估。它与上一批在一个截止日相接。所有策略每阶段最多读取 80 次，外部模型调用为零。每次读取计 1 单位，发布到达后才读取另计 1 单位等待。独立提取核验覆盖 8 个包、1,082 个注册表版本和 111 个原始包归档。下表的事后最低成本假定事先知道全部发布，在相同训练缓存上对每个确有需求的新版本预读一次。[输入与程序绑定](../benchmarks/proactive/evidence-upgrade/phase3-batch83/binding.json) · [成本下界与选择机会](../benchmarks/proactive/evidence-upgrade/phase3-batch83/feedback-results.json)

| 消费方 | 验收／发布 | 完整学习 | 只看公开发布 | 冻结学习 | 总是预读 | 按需读取 | 事后最低 |
|---|---:|---:|---:|---:|---:|---:|---:|
| css-minimizer-webpack-plugin | 2/2 | 1 | 1 | 1 | 1 | 2 | 1 |
| webpack-dev-middleware | 14/14 | 1 | 1 | 1 | 1 | 2 | 1 |
| terser-webpack-plugin | 13/13 | 3 | 3 | 3 | 3 | 4 | 2 |
| copy-webpack-plugin | 1/1 | 0 | 0 | 0 | 1 | 0 | 0 |
| 合计 | 30/30 | 5 | 5 | 5 | 6 | 8 | 4 |

在 terser-webpack-plugin 上，策略于 2025-03-02 对 5.3.12 版预读时预计会产生 3.25 次有效判断，该版本实际产生 0 次。3 月 9 日预读 5.3.14 版预计产生 3.29 次，实际产生 2 次。前一次未使用的读取解释了完整策略高于事后下界的全部 1 单位差距。按组计算的风险周验收数量平均绝对误差分别是 1.66、0.25、1.44、0.19 次，分母分别为 9、4、19、12 个周初，窗口之间可能重叠。[原始决策与验收文件](../benchmarks/proactive/evidence-upgrade/phase3-batch83/runs/terser-webpack-plugin-yield.json.gz)

## 历史反馈有没有改变选择

主实验的 57 次训练发布与 30 次评估发布全部生成有效判断，上周有效判断数始终等于上周公开发布数。完整策略和公开发布策略同时可选预读的周初共 17 个，选择全部相同。额外的事后诊断在上一批四组归档上为两种策略各执行了一遍。在 eslint-webpack-plugin 中，4 次结果缺失使 3 个后续周初的上下文出现差异，2 个评估周初的数量预测改变。上述 3 周中两种策略都能选择预读的周数为零。四组回放的实际选择均未改变。确定性行为的未选动作没有概率支持，本批收益数字均来自独立执行。[诊断程序](../benchmarks/proactive/evidence-upgrade/phase3-batch83/feedback-replay.mjs) · [诊断结果](../benchmarks/proactive/evidence-upgrade/phase3-batch83/feedback-results.json)

另设一个明确需要历史结果的合成机制测试。在三个已完成周内只公开发布一次，改变其声明能否验收，观察第四周的选择。只看公开发布的策略给出 0.55 的一周需求概率并预读。带反馈的策略在历史结果缺失时给出 0.44 并等待。令未来需求与该历史信号同向时，两条任务合计成本从 2 降到 1。将关联方向反转，成本从 2 升到 3。16 次独立子进程执行复用了实际读取、操作账本和验收文件链。这组数字仅验证机制及失败边界。[可执行对照](../benchmarks/proactive/evidence-upgrade/phase3-batch83/history-control.mjs)

## 复现与回滚

44 次主运行在新进程中重跑，剔除三项实测耗时后全部指标一致。14 类篡改记录被独立评分器拒绝。从已完成前缀重建的 2,240 份预测、逐期成本与历史来源同原始凭据逐项相符。主运行单次最高 CPU 为 687 毫秒，最高宿主墙钟约 748 毫秒。类型检查、ESM 构建、公开 ABI 检查、执行事实和结果投递定向回归通过。[验证记录](../benchmarks/proactive/evidence-upgrade/phase3-batch83/verification.json)

从仓库根目录可离线核验已保存的执行结果。重新执行可将记录写入新的目录。

```powershell
$study = 'benchmarks/proactive/evidence-upgrade/phase3-batch83'
python -B "$study/score.py"
python -B "$study/score-feedback.py"
node --import tsx "$study/mechanism.mjs"
node --import tsx "$study/recovery.mjs"
node "$study/history-control.mjs"
node "$study/run.mjs" .verifier-tmp/yield-repeat
python -B "$study/score.py" --runs .verifier-tmp/yield-repeat --out .verifier-tmp/yield-repeat/results.json
```

复核原始 tar 包时，下面的命令校验本地缓存并按冻结 URL 补取缺失归档。研究策略通过独立入口启用。回滚研究运行只需使用上一批入口，原有 Cordis 配置和状态格式可继续使用。上一批的原始结果已重新评分。[上一批回放与回滚](world-read-interventions-batch82.md)

```powershell
python -B benchmarks/proactive/evidence-upgrade/phase3-batch82/audit-sources.py --study $study --fetch-missing
```
