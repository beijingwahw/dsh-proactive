# 世界模型能否学会何时读取依赖声明

2026 年 12 月 8 日。在四组预先选定的依赖上，新策略一共用了 25 个成本单位，按需读取用了 26，固定提前读取用了 20。十种策略各自验证了相同的 45 个发布判断，另有 4 次缺少直接依赖声明。四组均未达到事前登记的晋升门槛。新实现保留在研究回放入口。[冻结协议](../benchmarks/proactive/evidence-upgrade/phase3-batch82/protocol.json) · [独立评分](../benchmarks/proactive/evidence-upgrade/phase3-batch82/results.json)

## 论文怎样改变了实验

- Cai 等人在 EMNLP Findings 2026 把检索建模为可选动作，从相同交互前缀分别执行检索和跳过，比较后续结果。本批借用这种干预设计，保留两个独立执行进程的账本、读取次数和逐任务验收文件。论文测试的是交互环境里的经验检索，本批测试的是外生发布流里的清单读取。[Ask Only When Needed](https://aclanthology.org/2026.findings-emnlp.775/)
- Sengupta 的 11 月预印本表明，在部分任务中改变隐状态的表示可以缩小一步决策和深度规划的差距。其受控任务也给出一步策略失效的情形。本批让一步策略与八周策略共享联合概率，另设去除上下文分组的对照，分别检验表示与规划深度。[Depth or Description?，第 7–8 节](https://arxiv.org/html/2611.07155v1)
- Chen 与 Cheng 在 12 月 5 日修订的预印本中报告，换成新的模拟任务族后，规划记忆相对最近记忆的优势为 0.81 个百分点，配对区间跨零。这构成采用新消费方、时间切分和静态对照的理由。论文使用的参考计划没有进入本项目的决策输入。[Situated Memory for Future Agent Decisions，第二版](https://arxiv.org/abs/2611.37601v2)

## 执行与学习边界

四个消费方均未用于上一轮依赖声明研究，部分上游包及日历时段有重叠。每组 80 周，前 40 周训练、后 40 周评估。每次真实的上游稳定发布生成独立任务。每周以当时已发布的最大稳定消费方版本为准。归档保留原始注册表和清单，109 份包逐一核对 SHA-512，并用另一个 tar 读取器重新提取清单。覆盖 8 个包的 1,252 个注册表版本条目。评价对象是包中声明的直接依赖范围；安装后能否工作需要另一种验收。[来源核验](../benchmarks/proactive/evidence-upgrade/phase3-batch82/audit-sources.py)

周初，子进程只收到时间、不可变版本身份和已公开事件。WorldModel 从已结束且仍可能产生首次需求的窗口学习「上游发布」与「消费方版本替换」的联合分布。模型按上一周有无发布分组，在最近 32 个合格窗口上估计概率。同一周两件事都发生时，上游发布对应当周仍有效的消费方声明。规划器在既无发布又无替换时才向下一周递推，最多八周，试验终点截断。此模型学习的是发布与替换的节律；验收成功率和人工偏好尚未成为训练目标。[世界模型读取策略](../src/runtime/world-read-policy.ts)

决策账本在读取之前冻结信息来源、可选动作、成本、选择概率和预测。被选中的读取经操作账本发起，从外部宿主收到原始清单字节。每次可判定的发布都产生自己的验收文件，关联原始读取决策、操作与尝试。评分器从注册表时间、原始清单和验收文件重建事实，枚举未来首次预读时点核对规划器，使用保存的行动前预测计算 Brier 分数。确定性策略的未选动作缺少行为支持，策略差异来自分别执行的回放。[执行入口](../scripts/lib/declared-release-worker.mjs) · [独立评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch82/score.py)

## 固定预算的结果

每次读取消耗 1 单位，发布到达后读取额外计 1 单位等待成本。等待成本是预设价格。CPU、宿主墙钟和读取字节另行记录。各策略每阶段最多读取 80 次，外部模型调用为零。40 次主运行均在预算内，单次最高 CPU 为 640 毫秒，最高宿主用时约 524 毫秒，最多 4,064 次世界模型观测更新。训练期均按需读取，表内为评估期成本。[各策略资源与预测分数](../benchmarks/proactive/evidence-upgrade/phase3-batch82/results.json)

| 消费方 | 已验证／发布 | 完整 | 冻结 | 重置 | 打乱 | 一步 | 合并分组 | 旧规划器 | 周频率 | 总是预读 | 按需读 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| postcss-loader | 4/4 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| css-loader | 28/28 | 3 | 4 | 2 | 3 | 4 | 2 | 3 | 4 | 2 | 4 |
| eslint-webpack-plugin | 1/5 | 2 | 2 | 2 | 2 | 4 | 2 | 2 | 4 | 2 | 4 |
| postcss-preset-env | 12/12 | 18 | 16 | 14 | 16 | 16 | 17 | 16 | 17 | 14 | 16 |
| 合计 | 45/49 | 25 | 24 | 20 | 23 | 26 | 23 | 23 | 27 | 20 | 26 |

最活跃的学习对照出现在 postcss-preset-env。完整策略与打乱反馈策略同时可以预读的周共有 23 个，19 周的预测有差异，6 周的选择也随之改变。完整策略的多周 Brier 为 0.2458，打乱为 0.2545，实际成本分别为 18 和 16。冻结训练提高了该组的预测误差，但也降低了成本。完整策略的 4 次提前读取中，3 次在评估阶段都没有产出已核验判断。其余三组只有 3、2、7 个风险周，单个分数受样本组成影响很大。[行动差异与风险周计数](../benchmarks/proactive/evidence-upgrade/phase3-batch82/results.json)

## 同一决策的两条后续轨迹

以下是主实验完成后的定位实验。对完整策略轨迹中**全部 34 个实际同时可以「预读」和「等待」的周初**，从原始历史重跑两条分支，只强制改变当周选择。后续恢复同一策略、权限与剩余预算。评分器检验两条分支在干预之前的每份凭据、预测、上下文和成本，用稳定的业务节点核对各进程中新建的尝试及决策身份。被迫等待的分支在发布实际到达时仍可立即读取。68 次执行均独立核验通过。[成对执行](../benchmarks/proactive/evidence-upgrade/phase3-batch82/probe.mjs) · [前缀核验与结果](../benchmarks/proactive/evidence-upgrade/phase3-batch82/probe-results.json)

| 消费方 | 决策点 | 预读更省 | 等待更省 | 持平 | 原选择成本更高 |
|---|---:|---:|---:|---:|---:|
| postcss-loader | 3 | 1 | 2 | 0 | 1 |
| css-loader | 2 | 2 | 0 | 0 | 1 |
| eslint-webpack-plugin | 2 | 0 | 0 | 2 | 0 |
| postcss-preset-env | 27 | 13 | 14 | 0 | 15 |

在 postcss-preset-env 的 2026-09-13 决策上，预读分支总成本为 18，等待分支为 19。9 月 20 日、9 月 27 日和 10 月 4 日分别从各自原始历史重跑时，预读分支均为 18，等待分支均为 17。各分支的发布判断相同。这里能验证一次具体的证据获取增益，也能定位三次时机判断错误。不同前缀共享后续发布，同一轨迹上的局部差值不能相加当作整套策略收益。[逐周证据](../benchmarks/proactive/evidence-upgrade/phase3-batch82/probe-results.json)

## 验证、复现与回滚

12 类故意破坏的记录均被拒绝，包括更换结果来源为未来决策、改写联合计数、虚报模型更新数和反转验收结论后重新哈希。六种使用世界模型的策略逐周在空实例中由已完成的持久凭据重建，重复投递最后一条证据后，1,920 次行动前预测及其来源与原记录逐项相符。此检查覆盖策略状态的重建；生产进程的常驻保存与自动恢复仍由原宿主负责。40 次新进程重跑重新评分，除实际耗时外的全部指标复现。[重建与数值反例](../benchmarks/proactive/evidence-upgrade/phase3-batch82/policy-check.mjs)

从仓库根目录执行以下命令。前四条可用归档离线运行。重新核对原始 tar 包时，已有校验缓存可直接复用，缺少的归档按固定 URL 与 SRI 补取。新回放须使用空输出目录。

```powershell
$study = 'benchmarks/proactive/evidence-upgrade/phase3-batch82'
node --import tsx "$study/policy-check.mjs"
python -B "$study/score.py"
python -B "$study/score-probes.py"
python -B "$study/audit-sources.py" --fetch-missing
node "$study/run.mjs" .verifier-tmp/world-read-repeat
python -B "$study/score.py" --runs .verifier-tmp/world-read-repeat --out .verifier-tmp/world-read-repeat/results.json
node "$study/probe.mjs" .verifier-tmp/world-probe-repeat
python -B "$study/score-probes.py" --runs .verifier-tmp/world-probe-repeat
```

Cordis 默认配置没有启用研究策略。要撤回实验，停止使用本批独立入口即可。旧研究的 32 次回放已用其修复后绑定重跑并通过评分，原有 ESM 构建和公开 ABI 检查均通过。复用旧方案的入口如下。[上一批基线与生产投递回滚](revision-lifetime-read-batch80.md)

```powershell
$old = 'benchmarks/proactive/evidence-upgrade/phase3-batch80'
python -B "$old/replay.py" .verifier-tmp/lifetime-fallback --repaired
python -B "$old/score.py" --repaired --runs .verifier-tmp/lifetime-fallback --out .verifier-tmp/lifetime-fallback/results.json
```

下一轮值得检验的是决策时可见的证据有效期，尤其是消费方即将换版时，一次预读还能服务多少可验收任务。本批四组及其成对结果已用于诊断；检验新的策略或训练目标需要另行冻结任务和时间窗。
