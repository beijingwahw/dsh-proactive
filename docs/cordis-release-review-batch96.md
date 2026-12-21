# 一次依赖审查值不值得买

本轮把 npm 版本声明审查接入 Cordis 的 `schedulerTools.invoke('review_release', {provider, at})`，并用已有的两个真实发布序列核验冷启动成本。一次审查最多读取一份当周候选的原始 `package.json`。当直接依赖的受支持稳定版本范围排除当周上游版本时，获得一个告警单位。每次购买扣 0.25 个单位。这个目标只涉及声明，实际安装、运行故障以及用户采纳告警需要另外验证。

## 真实入口和权限

宿主显式配置 `releaseReview: {catalogRoot, calibrateThrough}`，重启插件即可启用。`calibrateThrough` 为可省略的 UTC 毫秒截止时间。设置后，截止日及之前的窗口按购买次数轮换候选；省略时从第一次就按预测与价格决定。调用方需要租户上下文、`tool:invoke:review_release` 能力和至少 0.25 的单次成本额度。

目录由宿主管理。清单路径为 `offers/<hash>.json`，其中 hash 是 UTF-8 编码的 `JSON.stringify([tenant,provider,at])` 的 SHA-256。清单声明 `schema: "release-offer.v1"`、租户、上游包名、周日零时、上游版本和候选数组。每个候选提供包名、版本和摘要；`members/<digest>.json` 保存对应原始字节。新窗口按同一租户与上游的时间顺序准入。当前工具由宿主或获授权的代理调用，生产环境自主发现和触发该工具的比例待测。[运行时实现](../src/runtime/release-review-runtime.ts) · [可执行宿主示例](../benchmarks/proactive/evidence-upgrade/phase3-batch96/cordis-host.mjs)

决策事务先保存原始上下文、候选、预测、策略版本、真实选择概率和可见证据游标。购买事务再把原始字节或读取失败、业务操作和尝试身份一起提交。默认隐私出口会扰动数值，外部工具只返回定性结论与原始决策的 SHA-256 引用。核算时，宿主按租户、上游和窗口取回凭据并核对摘要。独立评分器还会重新判读字节、逐个重建当时可见的预测，并检查选择与扣费。

## 冷启动和长期收益

训练与评估的界线是 2024 年 1 月 7 日 UTC，评估限于该日之后。两种策略使用相同的候选、周预算和单价，模型调用均为零。两者各自执行、各自积累历史。定价策略的比较是在观察到轮换成本后提出的回顾性检验，复用了既有队列。[定价实验约定](../benchmarks/proactive/evidence-upgrade/phase3-batch96/priced-protocol.json) · [独立评分结果](../benchmarks/proactive/evidence-upgrade/phase3-batch96/results.json)

| 发布序列与策略 | 前期净收益 | 评估期读取 / 已核验排除 | 评估期净收益 | 全程净收益 |
| --- | ---: | ---: | ---: | ---: |
| chokidar，前期轮换 | −19.25 | 9 / 7 | +4.75 | −14.50 |
| chokidar，从首次定价 | −0.50 | 0 / 0 | 0 | −0.50 |
| yargs-parser，前期轮换 | −2.75 | 22 / 18 | +12.50 | +9.75 |
| yargs-parser，从首次定价 | +5.50 | 23 / 18 | +12.25 | +17.75 |

定价在两条序列的全程收益分别增加 14 和 8。始终跳过的收益为 0。对 chokidar，定价策略早期付费两次，随后跳过全部 74 个评估窗口，其中 17 个至少有一份排除性声明。这是停止采样以后失去更新机会的可复现失败。对 yargs-parser，两种策略都找到了 18 个评估期告警，主要收益差异发生在前期。只有独立评分器可以用所有候选计算遗漏和 Brier 分数。单条确定性日志对未选动作的行为概率为零，无法据此识别另一策略的全程价值。

这一实验借鉴了 AgentCL 对任务间知识依赖的区分，以及 Continual Orchestration Bench 对旧经验在规则变化后失效的测量。本项目把这种依赖具体化为“上次买到的依赖声明能否预测下一版”，并要求本周收益有本周证据。技能采用研究进一步区分注册、读取和通过验收；本轮只验证了显式调用到独立验收这一段。[AgentCL](https://arxiv.org/abs/2606.02461) · [Continual Orchestration Bench](https://arxiv.org/abs/2612.00604) · [From Availability to Utility](https://arxiv.org/abs/2612.01715)

## 恢复与回滚

- 数据目录的 `release-review-v1.sqlite` 保存决策和已购买结果。共享执行账本使用已有的单宿主所有者契约。结果已提交而共享快照失败时，调用返回已知结论并标记 `projection: "pending"`。载入上次成功的快照后，重放同一窗口会修复原尝试。若整个共享尝试已丢失，则保留原始证据及待核对标记。
- 被中断的购买在本地独占写事务中查不到已提交记录，才允许新尝试。该保证针对本地账本扣费。进程中断可能造成不可变文件再次读取。文件缺失和摘要错误分别产生基础设施失败和能力失败，已知购买成本保留，训练标签缺失。
- 回滚时将 `releaseReview` 改为 `false` 并重启。保留数据目录的 SQLite 数据库及配套的共享操作账本快照，重新启用时从原决策继续。快照复制应在宿主停止写入后进行。默认注册的 19 个工具和 1271 个根运行时导出均逐项核对。

## 复验

从仓库根目录执行以下命令。回放输出目录须为新目录。每个 worker 只收到按时间排列的上游包名和窗口时间，实际读取经过宿主管理的清单和付费入口。实验在本机运行，宿主、插件和文件系统同属一个信任边界。耗时按本机实测单列，告警单位未折算为货币或 CPU 成本。

```powershell
$b = 'benchmarks/proactive/evidence-upgrade/phase3-batch96'
node scripts/verify-release-review-tool.mjs
python -B "$b/grade.py"
python -B "$b/grade-cases.py"
$run = New-Item -ItemType Directory -Path (Join-Path '.verifier-tmp' ([guid]::NewGuid().ToString()))
foreach ($mode in 'continuous','resumed','priced') {
  node "$b/replay.mjs" $mode (Join-Path $run.FullName $mode)
}
python -B "$b/grade.py" $run.FullName
```

三个评分反例分别篡改预测并同步更新摘要、把有效完成改报为命中、替换已购买的原始文件。独立评分器全部拒绝。跨进程重启的 236 个窗口与连续运行逐项吻合。评估覆盖本地、单宿主和这两个既有序列，默认策略晋升仍需新序列上的全程净收益及可接受的漏报证据。[故障注入](../benchmarks/proactive/evidence-upgrade/phase3-batch96/faults.mjs) · [评分反例](../benchmarks/proactive/evidence-upgrade/phase3-batch96/grade-cases.py)
