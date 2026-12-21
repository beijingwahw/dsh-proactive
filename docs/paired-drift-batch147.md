# B147 当旧排序失效时，额外核查值得买吗

**不晋升。** 4 个符合条件的新来源中，持续使用免费执行结果更新的策略，在 1024 个评估窗口命中 572 次，比训练后冻结多 10 次。按预测价值再买 25 次证据，命中降至 565 次，扣除费用后相对免费更新少 83.5 个工作积分。预先要求至少 5 个合格来源，样本量也未达标。

## 为什么测量后续价值

[B146](paired-review-batch146.md) 发现，即使训练期的排序更准，评估期排序也可能反转。本轮从三项 2026 年 12 月预印本中选取可验证的设计问题。

- [Active sampling for change-point detection](https://arxiv.org/abs/2612.02773) 研究采样受限时如何定位变化。这里分别建模两份文件随时间改变的可能性，额外读取的触发量是下四个任务的预期净增。未知的变化分布不满足论文中的已知分布条件，没有沿用其误报和延迟保证。
- [Dissecting In-Context Continual Learning Under Passive and Active Non-Stationarity](https://arxiv.org/abs/2612.16519) 通过反事实区分历史干扰、变化检测和探索。这里固定同一段已核验历史，对照冻结、平稳和随时间变化的预测，另行检查付费历史写入是否损害未来选择。
- [ContextWorld](https://arxiv.org/abs/2612.01530) 研究如何单独测量交互历史的作用。这里逐次改变已获得证据的用途，固定未来文件与随机数。只检验外生修订上的本地文件任务，未检验视觉世界模型、远端动作或用户交互。

## 冻结、执行和权限

[训练数据](../benchmarks/proactive/evidence-upgrade/phase3-batch139/corpus.json)来自 B139 的 51 个历史库，最晚为 2026 年 10 月 6 日。每个历史库有两列，先用 8 个日期归一化，再取 28 个日期，共 2856 条训练观测。[拟合程序](../benchmarks/proactive/evidence-upgrade/phase3-batch147/fit.py)在 5 个可靠度水平上拟合 4 类观测的条件概率，并估计固定、1/64、1/16、1/4 四种每窗变化率的混合权重。每个角色在变化时重新抽取可靠度，未观测的角色只随时间传播。两列条件独立、固定危害率和四档划分都是待检验的建模选择，连续读取文件的权限没有开放给策略。

[实验协议](../benchmarks/proactive/evidence-upgrade/phase3-batch147/protocol.json)与[160 项冻结记录](../benchmarks/proactive/evidence-upgrade/phase3-batch147/freeze.json)在获取新响应值前生成，属于工作区本地记录。10 个未用历史库按修订日期、许可和路径选择。每个库取按名称排序的前两个合格文件，截至 12 月 13 日，选最新 104 个共同正常、正响应日期。前 8 天用各自中位数归一化，向下取整为千分数，接着 32 窗训练，64 窗评估。筛选依赖事后可知的正常状态，结论范围限于这类日期。

| 来源 | 评估开始 | 付费相对免费净差 | 免费相对冻结多命中 |
| --- | --- | ---: | ---: |
| 2 [JonathanBout](https://github.com/JonathanBout/upptime) | 10 月 11 日 | −3.6 | +1 |
| 4 [Krastanov](https://github.com/Krastanov/labservicesuptime) | 10 月 10 日 | −67.0 | +7 |
| 6 [mschneider82](https://github.com/mschneider82/upptime) | 10 月 11 日 | −33.1 | +5 |
| 9 [wouterplanet](https://github.com/wouterplanet/monitoring) | 10 月 11 日 | +20.2 | −3 |

[Flash1232](https://github.com/Flash1232/testuptime)、[josmiguel92](https://github.com/josmiguel92/upptime)、[mauribesson](https://github.com/mauribesson/upptime)、[smbcat16](https://github.com/smbcat16/uptime) 缺少足够的共同有效日期。[Dustplanet](https://github.com/Dustplanet/upptime)、[peterpicard](https://github.com/peterpicard/upptime) 的评估起点不晚于 10 月 8 日。未补选来源。[归档](../benchmarks/proactive/evidence-upgrade/phase3-batch147/)含各历史库的 ODbL 许可、修订索引与原始快照。未访问被监控站点。每个合格来源两个角色顺序、两组共同抽签，共 16 条系列。来源数仍为 4。

[原生宿主](../src/runtime/file-paired-drift-host.ts)在操作前保存角色顺序、抽签、联合预测、当前成功预测和预算。FileChangeDomain 在普通与前瞻入口交替执行。执行成功指标为截止时间内，最终操作产物确实对应本次有效修订，归一化值在 0 至 1000 闭区间内。核验后学习器只看到执行角色和该修订的数值，分为不超过 800、801 至 1000、1001 至 1250、超过 1250 四档。运行时按最初决策 ID、租户、任务实例、操作 ID 和文件摘要对账。

[决策内核](../src/runtime/file-paired-drift.ts)在第 31、35、…、91 窗结算后提供 16 次机会，窗口从零编号。先保存核查与停止的四窗预测和选择概率，再按需披露刚刚归档的另一份文件。下一组的四次行动都按同一角色优先，每次仍按 48 位原生概率独立抽签。比较两个选择下的四窗期望命中数，乘以 10.5 并扣除读取费 0.4，净增大于 1e−10 才购买。披露无法改变刚刚完成的行动。费用是已归档信息的模拟价格，工具核验本身已经保存两份文件。宿主按顺序重放已完成操作来恢复模型。单次核查没有发生远端调用。

## 独立重算

[Python 评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch147/score.py)与[显式转移矩阵](../benchmarks/proactive/evidence-upgrade/phase3-batch147/reference.py)从训练档案、固定任务和已执行凭据复算每次选择。原生组对数损失直接取行动前联合预测。每次成功计 10，规划、等待、行动、核验分别扣 0.2、0.1、1、0.4，失败另扣 0.5。评估逻辑净值为 10.5 × 命中数 − 2.2 × 评估窗数 − 0.4 × 全部购买数。负值代表成本超过收益。共享训练动作在逻辑差值中抵消。计量净值再扣整个系列每毫秒 CPU 0.001、墙钟 0.0001。原生总消耗上限每系列 320 积分、90 秒 CPU、180 秒墙钟、96 个行动、16 次核查、零语言模型令牌。最大实测总消耗 199.20 积分以内，含训练。所有策略采用相同可见范围和预算上限。

| 策略 | 命中 | 核查 | 逻辑净值 | 联合对数损失 | 计量净值 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 主动核查并更新 | 565 | 25 | 3669.7 | 1.3631 | 3619.11 |
| 仅用免费反馈更新 | 572 | 0 | 3753.2 | 1.3536 | 3702.92 |
| 每次核查 | 561 | 256 | 3535.3 | 1.3641 | 未实测 |
| 假设可靠度固定 | 553 | 3 | 3552.5 | 1.3711 | 未实测 |
| 只看是否通过 | 556 | 36 | 3570.8 | 1.3481 | 未实测 |
| 训练后冻结 | 562 | 0 | 3648.2 | 1.3624 | 未实测 |
| 逐步重置 | 550 | 0 | 3522.2 | 1.3863 | 未实测 |
| 随机交换反馈角色 | 550 | 34 | 3508.6 | 1.3847 | 未实测 |
| 静态 | 550 | 0 | 3522.2 | 1.3863 | 未实测 |

[评分](../benchmarks/proactive/evidence-upgrade/phase3-batch147/scores.json)前两组各执行 1536 个原生窗口。其他组的动作、反馈和费用由固定修订重放。重置和静态都使用对称先验，评估动作全部相同。只看是否通过的组对数损失最低，目标命中却少于免费更新。[64 轮重抽](../benchmarks/proactive/evidence-upgrade/phase3-batch147/sensitivity.json)包含训练排序和全部动作。付费相对免费平均 −18.16，30 胜 34 负。免费相对冻结平均 +87.28，51 胜 11 负 2 平。[主判据](../benchmarks/proactive/evidence-upgrade/phase3-batch147/decision.json)仅通过多项对照的合并检查。没有统计显著性或生产收益主张。

[日志支持检查](../benchmarks/proactive/evidence-upgrade/phase3-batch147/support.json)对 256 个完整前缀的四窗净回报检查原始决策概率。始终停止有 25 个未覆盖前缀，有效样本量 231。始终核查有 231 个未覆盖前缀，有效样本量 25。相对行为策略的每块净值区间分别为 [−1.81, 2.29] 和 [−21.69, 16.21]，IPS 留空。固定文件另行重放，无法从这些日志直接识别其他完整策略的回报。

## 核查为什么失效

[历史对照](../benchmarks/proactive/evidence-upgrade/phase3-batch147/history.json)仅在免费更新的原始执行历史上，更换下一组的决策模型。允许可靠度变化相对平稳模型改选 40 组，20 胜 10 负 10 平，四个来源分别多命中 4、3、1、2 次。每个前缀都回到原始历史，不能解释为两条完整策略的差。

[核查分支](../benchmarks/proactive/evidence-upgrade/phase3-batch147/credit.json)在 25 次购买上预测合计 +11.13，实际下一组净差 −20.5。逐次将完整策略切换为从此停止购买，核算直至最后一个窗口，所有增量合计 −83.5，恰好等于两条原生策略的总差。

[事后四分支分析](../benchmarks/proactive/evidence-upgrade/phase3-batch147/retention.json)单独改变下一组排序和付费证据的长期保留。在先改变行动的顺序下，后续执行反馈贡献 −10.5，保留付费证据贡献 −52.5。换序后分别为 0 和 −63，交互项无法唯一归属。17 次购买未改变下一组排序，仅扣费 −6.8，但留下证据又造成 −31.5。这 31.5 全来自同一条系列 a66fb4695d6f500e 的第 43 和 67 窗，因此不能概括成普遍规律。

[限时策略](../src/runtime/file-paired-transient.ts)允许额外证据只改变接下来四窗排序。长期模型仍接受所有真实执行反馈。[事后重放](../benchmarks/proactive/evidence-upgrade/phase3-batch147/temporary.json)命中 574，核查 33 次，净值 3761.0，原抽签比免费更新多 7.8。64 轮重抽平均比长期保留多 9.03，比免费更新少 9.12，25 胜 39 负。此策略在得知结果后设计，仅用于研究。进一步验证需要在新来源上检验哪些观测可以改变行动，以及哪些证据值得写入后续模型。

## 复验和回退

仓库根目录运行 `python -B scripts/verify-paired-drift.py`。需要 TypeScript 项目依赖、Node 22 或 24 及 Python 3.10 以上版本。命令离线执行，重建评分及分支，不改写归档。合成测试只检验反转、稳定、信息隔离和防重复消费，未参与泛化评分。原生恢复按完整历史复算，不提供任意窗口的独立增量快照。策略只在本实验宿主显式使用。回退时停止新实验系列，保留原生账本、核查凭据和已计费用。默认策略、Cordis 注册和旧档案保持原样。
