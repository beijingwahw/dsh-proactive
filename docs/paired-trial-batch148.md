# B148 · 证据在什么时候值得读，读完后要留多久

2026 年 12 月 15 日，文件配置验收域。**训练后的持续更新有收益，付费核查与选择性保留没有通过预登记检验。** 后续原生对照找到一项局部改进。提前证明某些信息不可能影响行动和持久记忆后，付费披露从 94 次降至 62 次，评估命中仍为 992 次，净增 12.8 个逻辑工作积分，计入当次 CPU 和墙钟后净增 14.37。该优化在看到结果后设计，仍比仅使用执行反馈少 35.3 个逻辑积分。默认策略保持原样。

## 研究选择

[B147](paired-drift-batch147.md) 中，一次付费观测即使不改变紧接着的四次行动，也能通过后验影响更远的决策。要测试这一效应，需要把取证、证据试用和长期保留分开。

- [Gong 与 Zhang，ICML 2026](https://proceedings.mlr.press/v306/gong26i.html)联合考虑学习损失和付费观测。这里按工作积分单独结算读取，未采用其最坏情形遗憾保证。
- [Learning What to Remember](https://arxiv.org/abs/2609.37930)把一次记忆改写的贡献同旧记忆的价值分开。[Leto](https://arxiv.org/abs/2611.33005)关注记忆对回答效用的贡献。本实验用保留与不写入两个后验对照，只允许两者从随后相同的真实执行反馈学习。
- [Adaptive Bayesian Online Learning via Expert Aggregation](https://arxiv.org/abs/2607.20239)讨论用逐轮预测损失判断更新规则。这里用对数损失和 Brier 损失检验证据，但不假设预测改善足以证明行动收益。[DejaVuBench](https://arxiv.org/abs/2612.10884)报告了长程经验迁移对随机种子的敏感性。这里从训练起重抽，并将同源抽签与独立来源分开。以上四篇为预印本，本文没有复现其语言模型实验。
- [Su 等，ICML 2020](https://proceedings.mlr.press/v119/su20a.html)讨论离线估计的偏差与方差。[Karampatziakis 等，ICML 2021](https://proceedings.mlr.press/v139/karampatziakis21a)研究随时有效的离线评估区间。这里仅在固定样本终点使用已知随机化与有界回报，未用连续检验选择停止时机。

## 协议与入口

在获取 15 个新仓库的响应值前写入[协议](../benchmarks/proactive/evidence-upgrade/phase3-batch148/protocol.json)及 [188 项冻结清单](../benchmarks/proactive/evidence-upgrade/phase3-batch148/freeze.json)，包含策略、抽签、输入构建、判定条件和相关依赖。这是工作区内的事前记录，没有外部时间戳背书。事后分析、SQLite 日志与延迟读取均独立于冻结的主实验。先验沿用 [B147 拟合程序](../benchmarks/proactive/evidence-upgrade/phase3-batch147/fit.py)，输入是 B139 的 51 个仓库、102 条时间序列、2856 条观测，最晚到 2026 年 10 月 6 日。

每个新仓库按字母序取前两个合格历史文件，取截至 12 月 13 日最新 104 个共同正常且响应时间为正的 UTC 日期。前 8 天分别计算中位数，将此后毫秒值转换为相对中位数的千分数并向下取整。归一化值按原生配置格式写入，阈值 1000 表示不超过基准，不能解释为线上 1000 毫秒服务指标。接下来 32 个窗口训练，64 个窗口评估，评估开始须晚于 10 月 8 日。只研究经共同正常状态筛选过的日期，存在选择偏差。未访问被监测站点。[归档](../benchmarks/proactive/evidence-upgrade/phase3-batch148/)含各来源原始修订、提交索引和各自的 ODbL 许可。

| 合格来源 | 开始 | 试用相对免费 | 试用相对保留 | 试用相对到期 | 免费相对冻结多命中 | 延迟节省读取 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 0 [azuma](https://github.com/azuma-healthtech-public/uptime-pie) | 10-11 | −6.0 | −1.2 | −0.4 | 0 | 2 |
| 5 [hmu332233](https://github.com/hmu332233/upptime) | 10-11 | −26.6 | −42.0 | 0 | +10 | 9 |
| 8 [pmmmwh](https://github.com/pmmmwh/upptime) | 10-11 | +55.8 | +10.9 | 0 | +31 | 8 |
| 9 [SetCr4](https://github.com/SetCr4/cr4-upptime) | 10-10 | −26.2 | −21.0 | 0 | −2 | 2 |
| 10 [shirfan](https://github.com/shirfan/uptime2) | 10-11 | −13.3 | 0 | 0 | +5 | 0 |
| 13 [travnettech](https://github.com/travnettech/ncl_status) | 10-11 | −3.6 | −73.9 | 0 | −7 | 2 |
| 14 [UniSynTechnologies](https://github.com/UniSynTechnologies/Upptime) | 10-11 | −28.2 | −0.8 | −21.0 | 0 | 9 |

[BeltwayCloud](https://github.com/BeltwayCloud/status)、[bklo94](https://github.com/bklo94/upptime)、[gaplogic](https://github.com/gaplogic/gaplogic.com)、[mrvinceo](https://github.com/mrvinceo/ocaUptime) 没有共同有效日期。[MePhew](https://github.com/MePhew-GonteQ-Industries/zolza-hairstyles-uptime) 和 [tochimoreno](https://github.com/tochimoreno/upptime) 分别只有 66 和 68 个。[CS-METIS](https://github.com/CS-METIS/p2-status-page) 和 [stoamandl](https://github.com/stoamandl/upptime) 开始日期过早。未补选。

[主机重叠核查](../benchmarks/proactive/evidence-upgrade/phase3-batch148/scope.json)发现来源 8 与先验语料共享一个主机名，9 和 10 各有一部分地址无法解析。只保留主机名可核对且与训练无交叉的 4 个来源，试用相对免费为 −64.4，免费相对冻结从全样本的 +388.5 降为 +31.5。不同主机名也不能证明底层服务独立。

[原生入口](../benchmarks/proactive/evidence-upgrade/phase3-batch148/run.mjs)在同一来源使用两个角色顺序、两套共同随机数，共 28 条系列。策略只能看匿名角色、已核验的执行值和获准披露的历史值。宿主按 48 位整数抽签，规划时冻结模型、预算、顺序、联合预测、分支预测和观测随机数。FileChangeDomain 的 plan、prepareAction、execute、settle 依次经过目标、决策凭据、普通或前瞻入口、工具网关与共享操作账本。[宿主](../src/runtime/file-paired-trial-host.ts)在派发前绑定行动，结算时复核租户、操作、决策、产物和字节。达成仅计截止时间内实际产生对应产物且目标文件通过有效修订验收的窗口。工具完成未达标照常记录失败，证据不足中止结算。询问、忽略、延迟和 Promise 完成均不计命中。

[试用内核](../src/runtime/file-paired-trial.ts)在第 31、35、…、91 窗行动核验后，预测披露另一份文件对未来四窗的净增。先冻结停止及披露的各档预测，再按抽签决定。净增大于 1e−10 时读取概率为 7/8，否则为 1/8。后四窗锁定优先顺序，每次仍按原生约 95% 首选概率抽签。两个后验在看到每次结果前各自预测。被购买角色至少实际执行两次、累计对数和 Brier 改善均超过 1e−10 且有后续窗口时才保留写入。未达标恢复仅使用实际行动反馈的分支，已经发生的行动、费用及其间接影响仍然保留。到期裁决在新一轮购买前执行。

## 主实验

[独立评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch148/score.py)用[显式状态转移](../benchmarks/proactive/evidence-upgrade/phase3-batch148/reference.py)逐步重算选择和更新，核对原始抽签、操作和文件。评分使用储存的行动前预测。每次达成计 10 分，规划、等待、行动和核验各扣 0.2、0.1、1、0.4，失败另扣 0.5，每次披露扣 0.4。评估逻辑净值等于 10.5 × 命中数 − 2.2 × 评估窗口数 − 0.4 × 全部披露数。负值表示成本超出收益。共同训练行动在逻辑差值中抵消。计量净值另扣整条系列每毫秒 CPU 0.001 和墙钟 0.0001。总上限含训练为 320 分、90 秒 CPU、180 秒墙钟、96 次行动、16 次披露和零语言模型令牌。

| 策略 | 命中 / 1792 | 披露 | 逻辑净值 | 联合对数损失 | 计量净值 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 选择性保留 | 992 | 94 | 6436.0 | 1.33088 | 6350.52 |
| 仅用执行反馈 | 993 | 0 | 6484.1 | 1.33122 | 6399.46 |
| 全部保留至终点 | 1004 | 89 | 6564.0 | 1.33207 | 6477.17 |
| 四窗后放弃 | 994 | 93 | 6457.4 | 1.33002 | 6373.28 |
| 按正净增确定性读取 | 996 | 35 | 6501.6 | 1.32866 | 未计量 |
| 交换反馈角色 | 859 | 94 | 5039.5 | 1.38661 | 未计量 |
| 训练后冻结 | 956 | 0 | 6095.6 | 1.36768 | 未计量 |
| 逐步重置 | 864 | 0 | 5129.6 | 1.38629 | 未计量 |
| 静态 | 864 | 0 | 5129.6 | 1.38629 | 未计量 |

前四组各运行 2688 个原生窗口，后五组固定文件重放。[判定](../benchmarks/proactive/evidence-upgrade/phase3-batch148/decision.json)要求试用对三个原生对照在命中、逻辑和计量净值上均严格胜出，且各自过半来源净增、任删一个来源后仍净增。均失败。[64 轮重抽](../benchmarks/proactive/evidence-upgrade/phase3-batch148/sensitivity.json)从训练开始共用随机数，试用相对免费平均 −12.56，25 胜 39 负。原抽签表现最好的全部保留相对免费平均 −5.50。重复抽签不增加来源数。

[历史贡献](../benchmarks/proactive/evidence-upgrade/phase3-batch148/history.json)中，免费更新与冻结在 121 组四窗内给出不同排序，39 胜、15 负、67 平，多命中 37 次。重抽净增平均 377.51，61 胜 3 负。但在相同已观察历史上，比固定变化率为零的对照只多命中 1 次。不能将持续更新的收益归给变化率混合模型。

## 观测归因与失败

[逐次归因](../benchmarks/proactive/evidence-upgrade/phase3-batch148/credit.json)用同一前缀、未来文件与抽签，比较现在购买和跳过，之后不再购买。沿真实前缀逐次增加购买机会，差值相加精确还原试用相对免费的 −48.1。94 次购买中 76 次未改变下一组排序，18 次改变，仅 3 次增加命中。直接四窗净增合计 +4.4，计入后续影响变为 −48.1。62 次非正预测下的随机探索贡献 −45.8。94 次中 60 次支持不足、9 次对数损失未改善、5 次位于最后一组、20 次通过。对 20 次通过的保留单独比较不再购买的后续路径，18 次持平，1 胜 1 负，合计 −10.5。不同起点的后续区间重叠，此数不能与整体差值相加。

例如来源 9 的 006f6c53730bb645 在第 35 窗预测净增 −0.253，随机购买使四窗少 10.9 分，含后续少 21.4 分。虽然后来拒绝写入，已经执行的动作无法撤销。来源 8 的 752bd26898f725bb 在第 47 窗净增 41.6，但该来源存在主机重叠。

[局部离线估计](../benchmarks/proactive/evidence-upgrade/phase3-batch148/support.json)保存行为概率并关联原决策上下文，检查全支持、权重不超过 8、有效样本量至少 30 和四窗回报界。未读界为 [−8.8, 33.2]，已读两端减 0.4。未知概率拒绝评分。448 个机会只共享 224 次独立观测抽签。始终读取的原始 IPS 差为 +1.188 分，有效样本量约 70.73。按冻结预测作残差校正后为 −1.091。使用全部固定文件才可直接算得同一历史上相对行为分布的条件均值 −0.388。

[成对不确定性分析](../benchmarks/proactive/evidence-upgrade/phase3-batch148/uncertainty.py)为事后分析。按来源、重复、时点合并两个角色顺序。对同一历史，令 d 为目标与行为的读取概率差。用两种选择下预测的毛回报差减价格，加已选动作的预测残差除以带符号的行为概率，再乘 d。261 个所有分支都保持排序的机会直接计 −0.4d。其余使用有界回报给出范围，同时以固定指数参数和各组条件极差构造 Hoeffding 界。三组对比联合错误率预算 0.05，仅限固定终点、外生文件、独立抽签和锁定排序假设。随机化界很宽，未收紧回报范围。始终读的范围 [−6.92, 5.96]，始终停止 [−2.29, 2.36]，按正预测读 [−1.02, 1.17]，均跨零。不能从局部日志识别完整策略的优势。

## 事后改进与回退

[延迟读取](../src/runtime/file-paired-delayed.ts)先检查四类可能的结果是否都保持相同排序。若是，保留预算且传播四个假设，不把任何一个当成真实反馈。对外预测只用不写入分支。第三个未来行动后若支持数仍为零，最后一次行动最多提供一个样本，必然无法达到两次门槛。最后一组也无需持久化。此时跳过读取，到期核对分支收敛。其余情况先核对原始操作与决策 ID，再读取不可变的旧修订。未观察的分支不会进入下一个决策周期。

[最初方案](../benchmarks/proactive/evidence-upgrade/phase3-batch148/delay-check.json)等到第四窗再处理，表面节省 34 次。系列 752bd26898f725bb 第 47 窗和 ac6f82032e13acea 第 43 窗同时需要旧、新两次披露且行动失败，成本 3.0 超过 2.6，作废。[反例](../benchmarks/proactive/evidence-upgrade/phase3-batch148/delayed-counter.mjs)固定第一处冲突。改在第三窗处理后，[独立复算](../benchmarks/proactive/evidence-upgrade/phase3-batch148/paced-check.json)确认延后 41 次，最终读 9 次，省 32 次。64 轮重抽平均省 23.36 次，最少省 12 次。相对免费仍平均少 3.21 分，29 胜 35 负。

[重新原生执行](../benchmarks/proactive/evidence-upgrade/phase3-batch148/native.mjs)对立即与延迟两组使用同一个宿主、模型、权限和抽签，在每个系列交替运行顺序。另行运行的 [Python 评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch148/native.py)重建未披露期间的四组条件预测、读取请求与行动。[结果](../benchmarks/proactive/evidence-upgrade/phase3-batch148/native-score.json)显示，两组行动逐窗一致，计量净值为 6348.82 与 6363.19。单窗峰值 2.6，系列总成本最高 202.28 以内。联合对数损失为 1.33088 和 1.32965。额外计量差受机器噪声影响。原生核验本身已经存有两份文件，节省的是按模拟价格计费的学习器披露，没有证明减少远端调用、磁盘读取或推理时间。

在仓库根目录运行 `python -B scripts/verify-paired-trial.py`。需要项目依赖、Python 3.10 以上和 Node 22.18 或 24.11 以上。复验离线只读归档，不重新采集。37 个语义变异及概率缺失、无支持、重复决策、低有效样本量等测试覆盖评分器的拒绝路径。合成反例只检验机制。

[SQLite 日志](../src/runtime/file-paired-trial-journal.ts)为原始试用宿主提供独立的可选恢复层，每条系列一个专用数据库，最多 384 个事件。按计划、行动绑定、披露意图、结算四步持久化。写入结果不明时需重新打开，按已验证原生记录重放。拒绝旧写入者和破损记录，数据库丢失不授权重发。[派发重启](../benchmarks/proactive/evidence-upgrade/phase3-batch148/dispatch.mjs)和[写入中断](../benchmarks/proactive/evidence-upgrade/phase3-batch148/journal.mjs)独立于收益测量。日志不防整个数据库被替换为旧备份。延迟分支目前只在归档宿主中验证，未接入 SQLite 恢复层，不接受会过期或变动的读取。

回退时停止创建新实验系列。已开始的试用按原版本从账本对账，保留披露、费用、已知效果与原始凭据。不得以恢复旧记忆替代外部补偿。未修改默认 Cordis 注册、既有状态格式或旧实验，未签发技能、部署或跨任务迁移许可。下一次独立检验应在未见来源上直接比较延迟策略和免费更新，并将与训练共享的服务单独分层。
