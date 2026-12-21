# B132　何时有证据改变两个文件的优先顺序

**结论**　同一天核查、同一次抽样且支出相同时，新规则在 768 个共同不核查任务上比冻结多命中 15 次，比直接使用七种转移模型的预测少 18 次。四个核查位置重抽的均值都呈现同样的方向。提前固定的主要判据和稳健性判据均失败，不晋升。

## 研究依据和反例

- Wang 等在 [2026-12-10 的持续学习预印本第 3.1 节](https://arxiv.org/pdf/2612.16519#page=3)用反事实区分过时历史干扰和环境变化检测等因素。这里拆开真实执行、同历史的当前动作替换、以及后续历史变化。任务流由外部固定文件驱动，没有验证会被行动改变的环境。
- [Peng 的 DRFC](https://arxiv.org/abs/2609.16824)关注局部变化是否改变最优动作。[Gulati 等 12 月 10 日修订的 e-ATS](https://arxiv.org/pdf/2610.03646#page=2)区分许可和当前相关性。这两篇预印本提供了比较对象。本实验没有使用分布式通信或汤普森抽样，也不声称继承其遗憾界和误报界。
- [JRSS B 的模块化贝叶斯推断框架](https://academic.oup.com/jrsssb/article/87/4/1171/8096422)讨论模型错设时限制模块间反馈。在这里，单个标签可更新联合预测，但不能改写单独的胜负记录。两个预测来自同一轨迹，统计上相关，不把概率相乘。

[反例](../benchmarks/proactive/evidence-upgrade/phase3-batch132/counter.mjs)先给两个角色建立固定先验。训练时仅左边通过的概率是 0.268，仅右边通过为 0.088。左边连续失败八次而右边未观察时，B130 对仅右边通过的预测升至 0.4164，右边成为首选。如果两边同步变差，这个改选并无收益。但同一可见历史也允许右边一直合格，拒绝改选同样有代价。这里检验两种错误的净后果。

## 运行路径

[宿主](../src/runtime/file-paired-stream.ts)增加显式规则 `paired-ranking.v1`，沿用 B125 训练和 [B130 联合状态转移](../src/runtime/file-paired-retention.ts)。[排序模块](../src/runtime/file-paired-ranking.ts)接收已经验证并按固定角色还原的标签。每四个评估窗的第一窗进行一次公平角色核查，后面三个窗口都不核查。禁读对照在评估期间从不核查。没有额外模型令牌或额外执行权限。

设 H 与 L 是原生第一位优先或第二位优先时选择第一位的概率，按 48 位格点向下取整。核查合格时倾向执行被核查角色，失败则倾向另一角色。只在核查位与最终执行位不同且两者均经独立验收时可见双标签。对固定的不同标签对，公平抽签下两个方向的双标签可见概率均为 1−(H+L)/2，实际为 0.5000000000000018。只有一项合格且两位均可见时才记录胜者。这个对称性要求独立公平角色抽签、稳定文件和完整验收。选择性缺失或不同的工具策略会破坏它。

排序模块的时间单位是已观测胜负的次数。训练阶段用联合预测的右独胜质量除以两种独胜质量之和，得到 p。初始分布为 Beta(1+3p,1+3(1−p))。每次新胜负前以 1/8 的先验概率重新从 Beta(1,1) 开始，其他权重沿原段延续。按各段的预测似然更新，最多保留 17 项。这个风险率和初始强度是预先选定的实验参数。单标签、同结果、过期或未执行时不推进这个时钟。七种转移模型仍按任务时间更新。缺失时只传播状态，不引入标签。

`guard` 只在两套预测都支持另一角色时离开训练排序。失去一致时回到训练排序。付费时始终沿用预定的公平抽签。准入中的 `retention.preferred` 是原模型提议，`ranking.preferred` 是实际未核查选择，`ranking.first` 是本次传给域的第一位。两者的区别影响定价。付费增益使用 B131 的真实无核查基准。原始时机、操作凭据、胜者、段权重及完整状态经同步日志复原。禁止事后重算或补填缺失概率。

[执行器](../benchmarks/proactive/evidence-upgrade/phase3-batch132/run.mjs)沿原生 FileChangeDomain 交替使用普通与前瞻入口，检查实际操作与产物。文件域只取得当时开放的数据，宿主学习逻辑只见已结算的证据。运行器和评分器有原始文件，隔离靠接口和时序，不是独立安全进程。Cordis 和生产默认行为保持原样。

## 数据、成本与预先固定的比较

[本地登记](../benchmarks/proactive/evidence-upgrade/phase3-batch132/protocol.json)在取数前写入，SHA-256 为 `28a97e93b711be05cedf07923b7e0910ab3c0c43bd21f48653d640136c375e5f`，没有第三方时间戳。先在按星数排序的 Upptime 候选索引页筛选。CityScope 只有一个文件，51sec 只有 78 个共同日期。其余七个登记后按固定版本取数。可用来源按登记编号为 [0 24HeuresINSA](https://github.com/24HeuresINSA/upptime)、[2 beaglesecurity](https://github.com/beaglesecurity/uptime)、[3 hackclub-community](https://github.com/hackclub-community/community-services-status)、[6 purrbot-site](https://github.com/purrbot-site/Status)。[ajinghami](https://github.com/ajinghami/uptime) 和 [Initial-heart-1](https://github.com/Initial-heart-1/upptime) 没有共同有效日期，[KimuSoft](https://github.com/KimuSoft/uptime) 只有 70 天。保留七个来源的快照、提交索引与相邻 ODbL 许可证，衍生数据沿用该许可。

[数据构造](../benchmarks/proactive/evidence-upgrade/phase3-batch132/data.py)取每个仓库按名称排序的前两个历史 YAML，按 UTC 日取最后发布版本，保留截至 2026-12-13 最新 104 个都在线且延迟为正的日期。原始毫秒除以前 8 天各自中位数后乘 1,000 向下取整。文件格式保留 ms 字段，任务数值是千分比。接下来 32 个训练日、64 个评估日。变更后数值在 0 至 1,000 内且截止前有匹配的可验证产物才算命中。只评估有效日，不能推断对停机和真实站点可用性的影响。

每源两种角色顺序和两次抽样。所有实验共 16,896 个原生任务，每策略评估 1,024 个任务，独立来源只有四个。每序列总上限 96 次行动、24 次核查、零令牌、90 秒 CPU、180 秒墙钟和 320 成本单位。命中收益 10，规划 0.2，等待 0.1，行动 1，验收 0.4，失败 0.5，核查 0.4。逻辑净值为 10.5 × 命中 − 2.2 × 任务数 − 0.4 × 核查次数，负值表示支出超过所得。实测净值另扣每毫秒 CPU 0.001 和墙钟 0.0001。重放只能核算已存计时器的增量。

| [独立复算](../benchmarks/proactive/evidence-upgrade/phase3-batch132/scores.json) | 评估命中 | 后三窗命中 / 768 | 后三窗积分命中 | 逻辑净值 | 实测净值 |
|---|---:|---:|---:|---:|---:|
| guard 两种预测一致 | 562 | 404 | 399.6 | 3545.8 | 3512.11 |
| direction 只看成对胜负 | 536 | 378 | 378.0 | 3272.8 | 3238.95 |
| fresh 排序先验不含训练计数 | 567 | 409 | 404.1 | 3598.3 | 3564.51 |
| adapt 直接跟随世界模型 | 580 | 422 | 415.8 | 3734.8 | 3700.41 |
| masked 核查时只学被查标签 | 547 | 389 | 386.1 | 3388.3 | 3354.25 |
| frozen 冻结训练结果 | 547 | 389 | 386.1 | 3388.3 | 3352.81 |
| reset 评估时重置 | 500 | 342 | 342.0 | 2894.8 | 2860.86 |
| shuffle 打乱反馈角色 | 514 | 356 | 354.6 | 3041.8 | 3007.40 |
| static 静态 | 500 | 342 | 342.0 | 2894.8 | 2860.59 |
| noRead 禁读并要求一致 | 510 | 389 | 386.1 | 3102.2 | 3069.35 |
| adaptNone 禁读并直接更新 | 538 | 420 | 415.8 | 3396.2 | 3363.62 |

积分列只消去当前行动抽签，仍以各自的真实历史为条件。非禁读组评估期均核查 256 次且所有付费日的实际动作一致。guard 与同样冻结训练排序的禁读组相比多 52 次，扣除核查成本后逻辑净值多 443.6。与冻结且同日核查相比多 15 次，其中改选 106 次，赢 21、输 6、平 79。逐一移除来源仍领先冻结 15、19、2、9 次，但始终落后 adapt。masked 的所有行动与冻结完全一致。重置和静态评估时使用相同先验，结果相同。

[评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch132/verify.py)先复原每次预测与行为分布，再读结果，用历史分段的边际似然独立重建每一个后缀的权重。340 个真实不同结果上，guard 的单独排序预测 Brier 为 0.22642，平均偏差 −0.02481。相同历史下，世界模型的条件预测 Brier 为 0.19567。全样本中仅 50 次有可用胜负。聚合到本批时，单独排序器损失了有用信息。

## 失败来自哪里

[固定训练，每个核查位置重抽 64 组](../benchmarks/proactive/evidence-upgrade/phase3-batch132/sensitivity.json)。位置 0、1、2、3 表示每四天的第几天付费，各自比较另外三天。每组 768 个未核查任务，以下为平均命中差。共用原生行动随机数，训练与打乱位固定，模拟不计原机时耗。

| guard 减对照 | 位置 0 | 位置 1 | 位置 2 | 位置 3 |
|---|---:|---:|---:|---:|
| 冻结 | +18.48 | +17.53 | +17.42 | +4.98 |
| 直接跟随世界模型 | −12.11 | −9.91 | −4.56 | −20.61 |

[事后分解](../benchmarks/proactive/evidence-upgrade/phase3-batch132/decompose.json)先固定 guard 历史，只替换当天未核查选择，145 次阻止改选中错过 25 次成功、避免 10 次失败，净少命中 15 次。剩余 −3 次来自路径变化。首次看见胜负前的 270 个窗口占其中 102 次阻止和 −14 次净差。实际 16 条序列里 3 条始终未见胜负。按固定文件对和抽样律计算，各核查位置下，首次看到胜负前的未核查窗口总数期望为 204.27、284.87、193.36、364.87。收益对时机敏感，不能用日历上的经过天数替代新获得的证据量。

[仅用可见结果的支持域审计](../benchmarks/proactive/evidence-upgrade/phase3-batch132/support.json)另保留真实上下文、选择概率与目标概率。受影响窗口最低行为概率约 0.05，最大权重约 19。单窗未核查逻辑净值在 [−2.2,8.3]。在改选日改回训练顺序的有效样本量仅 5.57，条件命中差界为 [−52.2,43.2]。在阻止日听从世界模型的有效样本量为 7.78，界为 [−43.2,87.3]。两者均跨零。这种日志不能识别完整替代策略的长期优势。上面的实测对照来自分别执行各组，局部反事实另外使用离线留存的原始文件对。

### 探索性跨批回放

[事后比较](../benchmarks/proactive/evidence-upgrade/phase3-batch132/cross.json)增加一种诊断，在首次胜负前跟随世界模型，此后执行 guard。复核 B130 的 adapt、B131 的 early、B132 的 guard 全部原始动作和各步转移权重后，保持训练与任务固定，重抽 64 组、四个位置取平均。下表只比较各批内部同样多的未核查任务。

| 批次 | 窗口 | 冻结 | guard | 首次胜负前直接跟随 | 一直直接跟随 |
|---|---:|---:|---:|---:|---:|
| B130 | 1344 | 706.97 | 820.67 | 850.53 | 851.23 |
| B131 | 576 | 335.13 | 333.84 | 332.46 | 328.77 |
| B132 | 768 | 375.89 | 390.50 | 402.20 | 402.29 |

事后规则弥补了部分损失，仍未稳定战胜两个简单对照。对比已看过的任务不能用于晋升。下一轮应利用 [B127 的单标签对比估计](paired-probe-batch127.md)补充未出现完整胜负时的信息，独立检查该估计的噪声是否抵消覆盖率改善，再用未见来源检验。保留简单直接更新和冻结。

### 合成机制和恢复

[单独标注的合成机制](../benchmarks/proactive/evidence-upgrade/phase3-batch132/mechanism.json)每种情形 256 条路径。两个角色边际同步变化且相等时，至少改选一次的比例从 adapt 的 95.7% 降至 guard 的 12.5%，两者的期望收益差为零。训练排序仍占优且双方共同漂移时，每 48 个未核查窗相对知道真实边际概率的选择器，期望损失从 0.150 降至 0.014 次。突然反转时，损失从 3.118 升至 8.145 次。该对照用人为设定的概率机制，不属于独立来源结果。

[原生回归](../benchmarks/proactive/evidence-upgrade/phase3-batch132/regression.mjs)分别对两种先验穷举八次胜负的 256 个序列及所有分段路径。独立受控反转测试中零基第 37 窗开始改选，恢复后最后一次改选为第 66 窗。另验证无效核查、未执行、写入后确认丢失、重复结算和九种日志损坏。[独立注错](../benchmarks/proactive/evidence-upgrade/phase3-batch132/faults.json)拒绝 378 个篡改样本。[Node 22.18](../benchmarks/proactive/evidence-upgrade/phase3-batch132/recover22.json) 与 [Node 24.24](../benchmarks/proactive/evidence-upgrade/phase3-batch132/recover.json) 各恢复 16,896 个任务、528 个检查点，无重新抽签。每版对第一案例的 11 组另做 2,112 次提交、66 次重启和 3,190 条日志重放。

仓库根目录安装依赖后，Python 3.10 以上保持断言开启。复核本批可运行以下命令。

```powershell
node node_modules/typescript/bin/tsc --noEmit
$batch = "benchmarks/proactive/evidence-upgrade/phase3-batch132"
foreach ($name in 'verify','faults','support','decompose') { python -B "$batch/$name.py" }
foreach ($name in 'counter','regression','stale','crash','restart','recover','mechanism') { node --import tsx "$batch/$name.mjs" }
node --import tsx "$batch/stale.mjs" --unexecuted
foreach ($name in 'sensitivity','cross') { node "$batch/$name.mjs" }
```

[联合复核入口](../scripts/verify-paired-file-upgrade.py)覆盖 B125 至 B132。回退时对新系列停止选择 `paired-ranking.v1`，旧序列按原策略持久化状态继续恢复和对账。未确认的业务操作不得重新发起。结清后可按[原文件清单](../benchmarks/proactive/evidence-upgrade/phase3-batch132/previous-binding.json)恢复宿主并移除新增的排序模块。旧版无法识别新凭据。
