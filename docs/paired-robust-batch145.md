# B145 主动核查能否提高后续收益

在 5 个未使用过的来源上，训练后冻结得到最多后续命中。完整策略较评估期禁读多命中 58 次，其中 53 次在核查机会所在窗口，5 次在共同的后续窗口。完整策略与冻结策略相比少命中 8 个后续目标。**主检验未通过，保持默认策略。**

## 为什么重构购买决策

[Calibration Is Not Control](https://arxiv.org/abs/2606.21399) 讨论了相同失败风险下干预效果不同的问题。[Policy Learning with Abstention](https://proceedings.mlr.press/v300/sawarni26a.html) 研究证据不足时保留基线选择。[Cheap Retrieval and Observation Credit Assignment](https://arxiv.org/abs/2610.40030) 将获取观测和稍后检索的价值联系起来。这里从这些研究中借鉴问题设定。下述有限模型比较没有继承论文中的统计保证。

B144 将两种核查方向的命中差与购买成本比较，且校准样本与拟合样本重叠。B145 只比较同一历史下核查相对跳过的四窗净值，单位统一为工作积分。访问原生文件之前，系统保存各项预测、七个转移模型的逐项结果、抽签和概率。每个模型面对同一棵按可见反馈行动的决策树，不能用隐藏的模型身份重新规划。对每个方向取七个预测的最小值，选其中严格为正且较大的一项，平局等概率，两个方向都未通过时确定跳过。数值容差为 1e-10。没有为离线评估虚构未执行方向的概率。

[协议](../benchmarks/proactive/evidence-upgrade/phase3-batch145/protocol.json) 与[冻结清单](../benchmarks/proactive/evidence-upgrade/phase3-batch145/freeze.json)在读取响应数值前生成。8 个新候选来源中，3 和 5 的共同可用日期不足，6 的评估起点过早。其余 5 个来源的评估从 2026 年 10 月 10 日或 11 日起，到 12 月 13 日止。每个来源两个角色顺序、两组共用随机数，独立来源数仍为 5。开头 8 天按站点中位数归一化，接着 32 窗训练，64 窗评估。上游公开历史的路径、修订、日期及各自的 ODbL 许可随[数据](../benchmarks/proactive/evidence-upgrade/phase3-batch145/)归档。原始数据来自 [heartbeat.oau](https://github.com/artefaritaKuniklo/heartbeat.oau)、[chrisbergeron](https://github.com/chrisbergeron/upptime)、[cityssm](https://github.com/cityssm/upptime)、[DariusStClair](https://github.com/DariusStClair/Uptime)、[icroptec](https://github.com/icroptec/uptime-monitor)、[swiftdevelopers](https://github.com/kishikawakatsumi/status.swiftdevelopers.jp)、[svilaa](https://github.com/svilaa/websites-status) 和 [timbze](https://github.com/timbze/upptime-sword-repos)。

## 独立评分

使用公开文件修订构造本地任务，运行 PairedFileStream 和 FileChangeDomain，普通与前瞻入口交替执行。每次先定策略，再写入目标修订。Python 从固定任务、决策、操作、执行产物与实际反馈逐窗复核。核验目标为最终执行文件修订有效，数值为 0 到 1000 含两端，沿用文件契约的 ms 字段，数值已归一化，不能解读为真实站点的毫秒延迟。预测按行动前原始概率计分。后续命中按每组四窗的后三窗聚合，共 960 窗。评估期共 1280 窗。每次成功计 10，规划、等待、行动、核验分别扣 0.2、0.1、1、0.4，失败另扣 0.5，读取另扣 0.4。计量净值还扣每毫秒 CPU 0.001、墙钟 0.0001，负值表示成本超过收益。每系列上限为 96 个行动、24 次读取、320 积分、90 秒 CPU、180 秒墙钟。所有组均为相同文件权限和本地模型，零语言模型调用。

| 策略 | 后续命中 | 总命中 | 核查 | 逻辑净值 | 计量净值 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 完整在线更新 | 550 | 787 | 294 | 5329.9 | 5286.75 |
| 模型均值 | 548 | 788 | 320 | 5330.0 | 5285.53 |
| B143 风险门槛 | 543 | 780 | 256 | 5271.6 | 5230.76 |
| 行动改变概率 | 542 | 782 | 302 | 5274.2 | 5231.94 |
| 评估期禁读 | 545 | 729 | 0 | 4838.5 | 4797.50 |
| 付费时只留核查标签 | 546 | 784 | 297 | 5297.2 | 5253.26 |
| 打乱反馈 | 479 | 717 | 316 | 4586.1 | 4543.76 |
| 训练后冻结 | 558 | 797 | 320 | 5424.5 | 5381.47 |
| 逐步重置 | 470 | 709 | 320 | 4500.5 | 4456.48 |
| 静态 | 470 | 709 | 320 | 4500.5 | 4457.13 |

[评分](../benchmarks/proactive/evidence-upgrade/phase3-batch145/scores.json)中，完整组相对冻结组在 46 个后续改选中多成功 6 次、少成功 14 次，26 次打平。时间外联合对数损失 1.2895，高于冻结的 1.2760。五个来源中没有一个在后续命中上超过冻结。保持训练历史不变，[16 轮重抽](../benchmarks/proactive/evidence-upgrade/phase3-batch145/sensitivity.json)相对禁读平均多 2.75 个后续命中，逻辑净增 360.24，相对冻结每轮均落后，均差为 −7 和 −110.26。[晋升结果](../benchmarks/proactive/evidence-upgrade/phase3-batch145/decision.json)保留各来源及留一来源检查。

[四窗分支](../benchmarks/proactive/evidence-upgrade/phase3-batch145/forks.json)从 320 个完整组前缀各自强制跳过、查左、查右。640 个行动前净值预测的均方误差为 27.70，零预测为 30.60。294 次购买中，242 次实际净值低于模型最低期望。最低期望无法保证单次回报。将相同前缀下的首个选择换为均值策略时有 167 处不同，完整策略在这些局部分支合计少 31.6 积分。它和整条策略轨迹之差有不同的随访范围。[离线支持检查](../benchmarks/proactive/evidence-upgrade/phase3-batch145/support.json)只使用已执行结果和原始概率。均值、禁读分别有 167、294 个前缀缺乏支持，IPS 优势都为空。只有固定外生文件允许另行分支检验，不能推广到会改变环境的远端工具。

## 历史贡献及失败案例

冻结和静态的评估期 320 次核查时点、方向完全相同。静态与重置的所有评估行动也完全相同，二者都从均匀先验出发。冻结比静态多 88 个后续命中，五个来源都为正。训练阶段在固定时点核查，因此这项对照支持保存历史的价值，单独无法证明付费采集的贡献。

[事后训练消融](../benchmarks/proactive/evidence-upgrade/phase3-batch145/history.json)保留相同原始抽签和评估核查，比较训练期付费与训练期只观察免费行动。20 条系列中有 5 条改变了最终排序，付费方案多 27 个后续命中，来自来源 2 和 7。扣除 160 次训练读取费用后净增 219.5。进一步取消全部评估读取，并按共同训练抽签每来源重抽 256 轮，精确积分后续行动抽签。[结果](../benchmarks/proactive/evidence-upgrade/phase3-batch145/training-draws.json)按来源等权，按单条系列计算，排除训练期目标收益、扣除训练期读取费用。付费训练相对免费训练均值为 +7.19，五个来源分别为 −0.99、+2.52、−1.08、−0.87、+36.37。去掉来源 7 后为 −0.10。事后结果只用于定位原因。下一项应独立检验何时停止更新历史排序，并用免费训练对照验证付费证据能否跨来源获益。

## 复验及回退

在仓库根目录执行 `python -B scripts/verify-paired-file-upgrade.py --robust`。离线复算不会改写证据。Node 24.24 与 22.18 分别恢复 19,200 窗、600 个检查点，没有重抽。日志重启另查 60 次中断、1,920 次提交和 2,900 次原始结果重读。故障测试涵盖旧凭据多写字段、核查与行动对象不同、抽签与后验篡改。旧 B144 成绩见[勘误](paired-horizon-batch142.md)。

新策略仅适用于显式指定 `paired-robust.v1` 的成对文件系列。回退时停止新准入，恢复原先系列配置。已准入系列继续按存档版本恢复并结算，保留原生账本和检查点。无自动金丝雀切换，无远端执行保证。
