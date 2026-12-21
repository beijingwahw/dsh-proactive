# B113　何时应当撤回一条证据对行动的影响

**结论**　配对复核修复了两个旧的合成反例。新留出的公开文件任务上没有一次主动读取，四倍组与被动学习同为 128/144，静态为 129/144。合成诱饵组的复核策略比保留标签少命中一次。维持原默认配置，禁止从本轮推出复核优于原策略。

[预先登记](../benchmarks/proactive/evidence-upgrade/phase3-batch113/protocol.json) · [独立评分](../benchmarks/proactive/evidence-upgrade/phase3-batch113/scores.json) · [后续行动积分](../benchmarks/proactive/evidence-upgrade/phase3-batch113/sensitivity.json) · [可用机会](../benchmarks/proactive/evidence-upgrade/phase3-batch113/opportunity.json) · [开发重放](../benchmarks/proactive/evidence-upgrade/phase3-batch113/development.json)

## 研究问题与实现

[DejaVuBench 的 2026 年 12 月预印本](https://arxiv.org/abs/2612.10884) 报告不同抽样带来的记忆差异可以持续影响任务表现。[Experience Rot](https://arxiv.org/abs/2611.20922) 研究工具变化后沿用历史经验产生的错误。[AgentCL](https://arxiv.org/abs/2606.02461) 将依赖历史、相互独立和迁移关系未知的任务分开评估。这些工作启发了配对复核、反转压力测试与分组报告。本轮未复现这些论文的大模型实验。

[B112](neglected-evidence-batch112.md) 的两次合成损失分别出现在读取后的第 3 和第 8 项。保留相同的读取资格、报价、当轮行动及其抽样，只改变额外证据影响后续决策的方式。报价仍估计原控制器的四步收益，不能解释成复核策略自身的净值预测。

[真实入口](../src/runtime/file-change-domain.ts) 通过 `acquisitionRule` 显式选择版本。[复核器](../src/runtime/file-read-review.ts) 从原凭据取出被读取文件的预测。只有独立复读字节一致、发生变化、按时完成且与实际行动不同的额外读取，才启动复核。

- 完整轨迹包含额外标签，一直写入原学习器。校准和审计保留全部事实。
- 对照轨迹只省略这一枚额外标签。两条轨迹都学习此后实际发生的行动及其验收。它无法还原从未读取时本会采取的其他行动。另设独立的付费屏蔽和被动运行来估计策略差异。

每次决策冻结两条轨迹的条件概率。对被读取文件接下来四项任务内的实际条件验收，成功时分别乘以各自的预测概率，失败时乘以一减预测概率。没有该文件的条件验收时只推进时间，似然不变。四次以内的乘积用来比较预测表现，未提供显著性保证。

| 版本 | 如何使用额外证据 |
| --- | --- |
| `neglected-evidence.v1` | B112 保留额外标签的全部后续影响 |
| `expire-read.v1` | 从第五个后继任务开始采用对照预测 |
| `validate-read.v1` | 在到期规则之上，首次完整似然落后时从下次决策起永久采用对照预测 |
| `audited-read.v1` | 在以上规则之上，若无有利的独立反馈，且完整预测会降低再次选择该文件的概率，本次采用对照预测 |

停用只撤回额外标签的直接影响。已经执行的行动、由此取得的后续反馈与已花费用始终保留。回放从历史凭据重建对照状态，控制器沿用同一个 48 位抽样值。旧配置、默认入口和历史状态格式保持原样。

## 实验边界

[登记脚本](../benchmarks/proactive/evidence-upgrade/phase3-batch113/register.py) 在取值前固定十个实验组、50 条任务路径和抽样。[上游 Upptime](https://github.com/upptime/upptime/tree/8296c1fea03c274018e3393478aee99f8a82c442/history) 的 216 个[历史快照](../benchmarks/proactive/evidence-upgrade/phase3-batch113/upptime/snapshots.json) 按 [ODbL](../benchmarks/proactive/evidence-upgrade/phase3-batch113/upptime/LICENSE) 保存。2025-05-22 至 2025-08-01 共 72 个共同可用日，快照和 B107 至 B112 不重叠。分三个时段，每段选择三个站点中的任意两站，以响应时间或四倍响应时间构造本地配置文件。每条路径先训练 8 项，随后评估 16 项。不同文件对共用站点和日期，不能将各窗口当作独立样本。这是历史信号投影任务，不能推断上游实际业务收益。

同一跟踪模型、半衰期 8 项、相同本地文件权限和随机抽样带。每组每条路径上限为零模型令牌、24 次行动、1 次读取、30 秒 CPU、60 秒墙钟和 64 工作积分成本。每日修订版变化，已执行且按时验收通过的 0 至 1000 毫秒配置记 1 次目标达成。每次命中加 10，每步扣规划 0.2、逻辑等待 0.1、行动 1、验收 0.4，未达标再扣 0.5，每读扣 0.4。实测还扣每毫秒 CPU 0.001、墙钟每毫秒 0.0001，运行负载会影响这两项。训练成本计入上限。

[运行器](../benchmarks/proactive/evidence-upgrade/phase3-batch113/run.mjs) 保存行动前凭据、费用和产物。[独立评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch113/verify.py) 从训练起点重放验证过的行动与文件，复算双轨后验、校准、事件、操作、原始概率及净值。查询选择为确定性，跨查询策略的行为支持不足，不能单凭一组日志估计另一策略。下列对照均实际独立运行。

| 组别 | 复核 | 仅到期 | 原保留 | 被动 | 静态 | 复核读取 | 复核相对被动实测净差 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 公开原尺度，144 项 | 144 | 144 | 144 | 144 | 144 | 0 | −0.516 |
| 公开四倍，144 项 | 128 | 128 | 128 | 128 | 129 | 0 | −1.057 |
| 合成交替，64 项 | 42 | 42 | 42 | 42 | 39 | 1 | −4.115 |
| 合成交替反转，64 项 | 35 | 35 | 35 | 35 | 36 | 1 | +3.171 |
| 合成诱饵，64 项 | 37 | 38 | 38 | 37 | 38 | 4 | −2.547 |
| 合成恢复，64 项 | 55 | 55 | 55 | 49 | 39 | 1 | +65.699 |
| 合成偏好反转，64 项 | 47 | 47 | 47 | 46 | 33 | 3 | +7.353 |
| 合成稳定，64 项 | 56 | 56 | 56 | 56 | 56 | 1 | −5.984 |
| 合成反复切换，128 项 | 59 | 61 | 59 | 60 | 67 | 4 | −4.093 |

四倍组冻结也为 129，重置 105，打乱反馈 88。被动与复核的逻辑净值完全相同，实测差来自机器计时。合成恢复的提升同样出现在保留组，不能算作复核贡献。合成诱饵路径 `3bddcec4edd688db` 保留为 8 次，复核仅为 7 次。固定读取时刻和当轮行动后，[枚举后续抽样](../benchmarks/proactive/evidence-upgrade/phase3-batch113/sensitivity.py) 得到诱饵组复核相对保留预期少 0.775 次命中。新样本各组行动前双候选 Brier 均未优于保留组。

## 机会与失败边界

[开发重放](../benchmarks/proactive/evidence-upgrade/phase3-batch113/development.mjs) 在 B112 原抽样上把 `8661c246a3a11b92` 从 7 提到 8，`8b2454a5dd8b1c40` 从 4 提到 5。两条旧公开增益路径仍为 9 和 10。旧样本不参与新验收。强制在 B113 四倍组首次具备资格时购买，九条路径各读一次，合计仍达标 128 次，逻辑净值因费用少 3.6。

[事后机会分析](../benchmarks/proactive/evidence-upgrade/phase3-batch113/opportunity.py) 固定训练与外生文件，精确积分评估期 48 位随机行动。九条路径出现读取资格的概率之和为 8.9992。即使额外允许调度器知道未来文件序列，保持读取资格、锁定当前行动、一次额度和复核消费规则不变，最优读取时机相对被动也至多增加 0.0797 逻辑积分。原保留规则上限为 0.7209。首次具备资格就读分别为 −3.5997、−2.2110。这里不计硬件开销，未给调度器未来抽样。上限只约束这批文件及指定规则，无法外推到新任务。下一步应验证报价与实际反馈消费的一致性，并考虑当前选择仍可调整时的证据价值。

## 复核与回退

[修改前](../benchmarks/proactive/evidence-upgrade/phase3-batch113/red.json) 原有 49 项通过，新加 4 项不支持。实现后源码和打包版 53 项通过。两版 Node 各从 500 个检查点恢复 12,000 个窗口，无重抽。[29 项篡改](../benchmarks/proactive/evidence-upgrade/phase3-batch113/faults.json) 被拒绝。最初替换字节测试碰到两文件同内容，已改用确认不同的旧修订。类型、公开 ABI、655 项长时域检查以及 B96 至 B112 的原版评分通过。

```powershell
$b = 'benchmarks/proactive/evidence-upgrade/phase3-batch113'
python -B "$b/verify.py"
python -B "$b/sensitivity.py"
python -B "$b/opportunity.py"
python -B "$b/faults.py"
node "$b/development.mjs"
node "$b/recover.mjs"
node --import tsx scripts/verify-file-task-memory.mjs --dist
python -B "$b/verify-history.py"
```

撤回时先对账并关闭在途任务，用当前版本号作为 `expectedPreviousId` 调用 `activateInformationPolicy`，以新版本激活 `information: 'none'` 禁用后续购买。已有复核仍按原凭据继续生效。要彻底回退消费规则，在新任务流使用旧配置。历史状态继续由对应版本审计，不能直接删除标签或重提已执行操作。
