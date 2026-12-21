# 主版本变化后，重新买一次证据值多少

在两个预先选定的新上游包上，只有一次主版本探测改变了后续任务的收益。它发生在 `find-up` 的时间评估分界之前。当周净收益为 0.75 个告警单位，后续 91 个有候选的窗口又增加了 54.75。另一条序列 `execa` 从未需要强制探测。两条序列的评估期都没有新触发，预定晋升条件未通过。[实验约定](../benchmarks/proactive/evidence-upgrade/phase3-batch97/protocol.json) · [独立评分](../benchmarks/proactive/evidence-upgrade/phase3-batch97/results.json)

## 可用证据与执行边界

本轮研究的问题是，系统已决定跳过时，哪种当场可见的变化值得一次重新核实。AdaExploreBench 在隐藏规则变化后检验代理能否重新探索。Continual Orchestration Bench 使用保留工作目标、改变组织规则的配对任务，并在最终状态判定成功。本项目选用当周公开的上游主版本作为触发信号，按原始包清单核验结果。主版本变化对调用者可见，实验对未公开漂移的适应能力没有给出估计。[AdaExploreBench](https://arxiv.org/html/2610.25950v1) · [Continual Orchestration Bench](https://arxiv.org/html/2612.00604v1)

对照策略按预先冻结的排除概率和 0.25 的价格决策。研究策略只在对照原本会跳过、已有购买历史、当前主版本高于该租户和上游所有已扣费主版本时额外购买一次。选择预测最高的合法候选，同分按包名字典序处理。已扣费的失败会耗用该主版本的探测机会，只有核验成功的声明能训练预测器。支持的版本范围沿用现有定义。回报衡量当周已核验的声明排除，实际软件故障或用户收益需要其他证据。

两臂均经 Cordis 的 `review_release` 工具运行，各自从空账本开始。每个非空窗口最多购买一份，模型调用为零。运行时保留真实选择概率、原始预测、消费前的证据游标、策略版本及此前付费见过的最大主版本。当前研究选项为 `releaseReview.probeMajorChanges`，缺省关闭。将其设为 `false` 并重启可恢复原来的决策规则；已受理窗口继续使用原凭据。复现实验使用互相独立的数据目录，以免两种策略共享反馈。[运行时](../src/runtime/release-review-runtime.ts) · [网关回归](../scripts/verify-release-major-probe.mjs)

## 队列和结果

在获取新队列结果前固定了 2 个上游包、12 个候选消费包和周历。独立审计依据 14 份注册表和 503 份经归档完整性校验的原始清单，重建了每条 257 周的候选集合。评估期严格晚于 2024 年 1 月 7 日。两种策略的行动前预测由 Python 评分器按各自实际已经购买的历史逐项复算。连续运行与跨进程重启运行的 346 个非空窗口逐项相符。[队列审计](../benchmarks/proactive/evidence-upgrade/phase3-batch97/cohort.py) · [评分实现](../benchmarks/proactive/evidence-upgrade/phase3-batch97/grade.py)

| 序列 | 按价格购买，全程净收益 | 增加主版本探测，全程净收益 | 评估期净收益变化 | 评估期减少的漏报窗口 |
| --- | ---: | ---: | ---: | ---: |
| execa | 28.00 | 28.00 | 0 | 0 |
| find-up | −0.50 | 55.00 | +53.50 | 73 |

分数已扣除每次购买的 0.25 个单位。两臂的原始计时也已归档。净收益未将机器时间换算成告警单位。漏报窗口指跳过了整个窗口，而当周至少有一个合法候选实际排除了上游版本。

## 一次触发的贡献

2023 年 11 月 19 日，系统看到 `find-up` 7.0.0，此前只付费查过主版本 6。当周 `eslint` 的原始预测恰好是 0.25，对照因而跳过。研究策略购买清单，读取到 `^5.0.0`，核验该声明排除了 7.0.0。之后两条路径都沿用同一个按价格购买的规则，再无强制探测。

在附加诊断中，从同一决策前历史分别保留或遮蔽这一条反馈，原样重放固定的未来发布流。两条分支的后续选择逐项匹配两次真实网关运行。随后 12 个日历周有 4 次合法决策，4 次选择改变，后续净收益增加 1.00。到序列结束共改变 81 次选择，后续净收益增加 54.75。这些数值描述同一次历史干预的不同视界。预注册的评估期触发分析保留空事件集合，内容价值记为 `null`。[逐事件记录与消融](../benchmarks/proactive/evidence-upgrade/phase3-batch97/diagnostics.json)

独立重放还显示，在 `find-up` 上只保留二值排除反馈也得到 55.00；启用相同探测规则后，冻结学习为 52.50，打乱反馈为 40.50，逐步重置为 41.50。静态每周买字典序首选同样为 41.50，始终跳过为 0。可归因的发现是这一次付费核实打破了停止采样的状态；保留完整范围在这条序列上的附加优势为零。`execa` 上原策略和研究策略都得到 28.00，静态每周购买为 −9.00。消融值由固定发布流和各策略自行决定的动作重放得到。

## 为什么不晋升

协议要求每条序列至少有 3 次互不重叠、拥有完整 12 周未来且发生在评估期的强制读取。在结果出来后复核实验设计发现，仅用周历、主版本和候选数就能给出样本量上界。`find-up` 最多只能提供 2 个这样的机会，即使策略能在最有利的周触发，也达不到预设要求。`execa` 的日历上界为 3，实际触发为 0。新增的可复用检查只接受公开字段，能在后续实验购买任何标签前发现此类设计问题。该上界不保证策略实际会触发。[公开周历的支持上界](../benchmarks/proactive/evidence-upgrade/phase3-batch97/support.json) · [穷举反例](../benchmarks/proactive/evidence-upgrade/phase3-batch97/support-cases.py)

## 复验

关闭研究选项后，先前已核验的付费反馈仍会影响预测。要复现试验前的对照轨迹，可在隔离的数据目录加载试验前快照并回放；原账本继续保留已经发生的购买和结果。

```powershell
$b = 'benchmarks/proactive/evidence-upgrade/phase3-batch97'
python -B "$b/audit-delivery.py"
node scripts/verify-release-major-probe.mjs
python -B "$b/grade.py"
python -B "$b/diagnose.py"
python -B "$b/support.py" "$b/public-calendar.json"
python -B "$b/support-cases.py"
$run = New-Item -ItemType Directory -Path (Join-Path '.verifier-tmp' ([guid]::NewGuid().ToString()))
foreach ($arm in 'priced','probe','resumed') {
  node "$b/replay.mjs" $arm (Join-Path $run.FullName $arm)
}
python -B "$b/grade.py" $run.FullName
```

运行 `python -B "$b/cohort.py" collect` 可依据已冻结的注册表恢复归档缓存，随后用 `audit` 核对原始成员。历史 B96 使用过且本轮修改的运行时、构建产物和评估代码保存在 `previous-sources.tar.gz`，路径相对于仓库根目录，可按 B96 的绑定清单核验。当前 B96 三臂归档仍可独立评分。
