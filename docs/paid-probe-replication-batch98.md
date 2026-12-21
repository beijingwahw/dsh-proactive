# 预测更准，买这条证据值不值

在两个事先选定的新上游包上，主版本核查没有复现上一轮 `find-up` 的增益。`jsdom` 的原策略已经买到了有价值的证据。`happy-dom` 提供了多次独立探测机会，额外读取改善了概率预测，却没有改变随后 12 周的行动，全程多花了 3.50 个告警单位。晋升门槛在两条序列上均未通过。[独立评分](../benchmarks/proactive/evidence-upgrade/phase3-batch98/results.json)

## 在查看结果前确定样本

沿用 B97 的政策、价格、时间分界和验收门槛，先固定四个候选上游包、各自的六个消费包以及入选顺序。注册表采集器从完整的 npm 响应中只输出稳定版本和发布时间。独立的入选程序只读这个投影，计算 2024 年 1 月 7 日之后具备完整 12 周未来、互不重叠的机会数上界。它在获取归档清单之前固化了入选者及每周候选。这个上界允许在理想时点触发，实际策略需要同时满足跳过和主版本变化条件。

| 预定顺序 | 上游包 | 日历上界 | 处理结果 |
| ---: | --- | ---: | --- |
| 1 | jsdom | 7 | 入选 |
| 2 | happy-dom | 7 | 入选 |
| 3 | vite | 4 | 前两个名额已满 |
| 4 | type-fest | 2 | 上界低于 3 |

采集后，第二套程序用注册表重新构建每周候选，并以动态规划重算日历上界。两个入选序列各覆盖 257 周，共有 318 个非空决策窗口。采集时按注册表的 SHA-512 校验 777 个原始发布归档，再核对清单根目录、成员类型、名称、版本和字节。模型调用为零，每个策略在每个非空窗口最多读取一份清单，每次成本 0.25 个告警单位。只有当前直接依赖声明可核验地排除上游版本才能获得 1 个单位。本机耗时单列在结果中。[实验约定](../benchmarks/proactive/evidence-upgrade/phase3-batch98/protocol.json) · [入选时固化的周历](../benchmarks/proactive/evidence-upgrade/phase3-batch98/admission.json)

## 主版本探测的增量

| 发布序列 | 按价格购买，全程净收益 | 增加主版本探测，全程净收益 | 评估期增量 | 评估期完整探测 / 互不重叠探测 |
| --- | ---: | ---: | ---: | ---: |
| jsdom | +10.25 | +10.25 | 0 | 0 / 0 |
| happy-dom | −2.00 | −5.50 | −2.25 | 8 / 5 |

在 `jsdom` 的 69 个评估窗口中，有 6 个窗口存在可发现的排除声明。原策略花 3.75 个单位读取 15 份清单，发现全部 6 个，净得 2.25。各个主版本的首次非空窗口都已有普通购买，额外规则没有触发。在固定发布流上独立重放各自的历史，冻结学习得到 −14.50、逐步重置 −15.25、打乱反馈 +0.25、始终跳过 0。这支持此序列上持续更新预测的价值。[消融结果](../benchmarks/proactive/evidence-upgrade/phase3-batch98/diagnostics.json)

在 `happy-dom` 的 110 个评估窗口，评分器对全部 223 个合法候选逐一判读，142 个声明允许当时的上游版本，81 个没有声明这项直接依赖。实际可发现的排除声明为零。始终跳过得到 0，评估期原策略也得到 0，额外核查花了 2.25。评估期 Brier 分数从 0.02907 降到 0.01143。五次互不重叠探测覆盖的 45 个后续非空窗口中，42 个窗口的至少一个候选预测发生变化，行动变化为零；这五次购买合计净亏 1.25。其余触发与重叠情况均列在逐事件记录中。[所有候选的判定及逐窗口预测变化](../benchmarks/proactive/evidence-upgrade/phase3-batch98/opportunity.json)

## 核验一次购买值在哪里

每次合格探测都从同一个冻结决策出发，分别运行付费且可见、付费但遮蔽、跳过三条路径。随后 12 周使用已有 TypeScript 定价策略。每次先产出候选、原始预测、行动、实际选择概率及预算，选择购买后才将对应声明发给决策进程。Python 评分器独立重建分支历史、候选预测和每次扣费。两种付费路径的未来净收益差给出内容增量；可见路径相对跳过的全程差还包含当周收益和成本。发布日历和清单是固定外生数据，因此可以重放这些反事实。单条确定性日志对未选动作仍缺少概率支持。

为核对评分器确实能发现有用的证据，同一个分支执行器还重放了 B97 的 `find-up` 阳性对照，复现随后 4 次选择变化、1.00 单位未来收益和 1.75 单位含当周收益。该事件来自上一轮的训练时段，仅用于校验仪器。[阳性对照](../benchmarks/proactive/evidence-upgrade/phase3-batch98/positive-control.py)

2026 年 12 月 6 日修订的 ActiveEvidence 用成对的后续轨迹度量付费预览，并单独报告控制器评分与实际任务结果。AdaExploreBench 对自选与强制探测的比较也说明，有必要分别检查行动是否改变和下游任务是否改善。本次发布审查只检验公开版本漂移，本地告警单位无法表达用户采纳、实际运行故障或询问的认知成本。[ActiveEvidence v3](https://arxiv.org/abs/2610.20532v3) · [AdaExploreBench](https://arxiv.org/html/2610.25950v1)

## 复现与回滚

默认配置继续使用原有的按价格购买规则。本轮新增的是队列筛选、分支执行器和独立评分。宿主若已显式启用实验，可将 `releaseReview.probeMajorChanges` 设为 `false` 并重启；过去已购买的证据仍归原操作和尝试。重现对照策略从空数据目录启动。

Node 24.22.3 与 22.22.1 各自运行普通购买、额外探测及跨进程重启三个实验臂。每臂 318 个窗口的策略版本、候选、行动前预测、概率、预算、实际动作、原始证据和定性结果逐项吻合。独立运行保有各自的原始决策及尝试身份。[跨版本比对](../benchmarks/proactive/evidence-upgrade/phase3-batch98/cross-version.json)

```powershell
$b = 'benchmarks/proactive/evidence-upgrade/phase3-batch98'
python -B "$b/verify.py"
node "$b/branch-cases.mjs"
python -B "$b/grade-cases.py"
python -B "$b/positive-control.py"
$run = New-Item -ItemType Directory -Path (Join-Path '.verifier-tmp' ([guid]::NewGuid().ToString()))
foreach ($arm in 'priced','probe','resumed') {
  node "$b/replay.mjs" $arm (Join-Path $run.FullName $arm)
}
python -B "$b/verify.py" --record $run.FullName
python -B "$b/compare.py" $b $run.FullName
```

离线复验使用已归档的原始清单。要从发布归档重新验证来源，可依次运行 `fetch-index.py`、`admit.py` 和 `collect.py`。最后一步会从本地已校验缓存或 npm 获取原始 tarball，仅解析成员内容。
