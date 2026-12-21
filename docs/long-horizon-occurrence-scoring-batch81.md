# 长期任务按合法发生次数结算

原长期任务基准声明按发生次数计算 F1。旧评分实现却会为同一次任务的两次及时提交给两份信用，并允许一次过早或过晚的提交抵掉漏报。旧独立核验器复现了同样的错误。用一个截止时间 20 的目标举例，若只在 21 提交，正确记录是 0 个及时达成、1 个错误提交、1 个漏达和 1 个迟到；效用按冻结公式为 −4。旧两个评分器均把该目标的漏达记为零。[修复前反例](../benchmarks/proactive/evidence-upgrade/phase3-batch81/occurrence-before.json)

## 实现与验收

MemoryArena 的任务要求先前记忆能帮助完成后续子任务。12 月发布的 Continual Orchestration Bench 又把最终状态验收与调用效率分开。在这个仓库里，对应的可核验问题是：当前合法发生次数是否在时间窗内真正产生了所需效果。先据此计数，才有条件比较哪种策略从历史中获益。[MemoryArena，ICML 2026](https://proceedings.mlr.press/v306/he26am.html) · [Continual Orchestration Bench，预印本](https://arxiv.org/html/2612.00604v1)

生产评分按任务 ID 和合法发生键匹配已提交的效果，每个符合时间窗且权限允许的目标最多结算一次。独立裁判从固定目标集合出发，逐个查找及时提交，再从全部提交数计算错误提交数。跨目标时间重叠、复合键中带分隔符、无权限提交及拒绝尝试均有单独计分用例。八条轨迹分别经过两个实现，修复前 16 项断言有 10 项失败，修复后 16 项全部通过。[评分实现](../benchmarks/proactive/long-horizon.mjs) · [独立裁判](../benchmarks/proactive/long-horizon-score.mjs) · [固定用例](../benchmarks/proactive/long-horizon-cases.mjs)
 
自动观察的聚合值过去会从待验收结果的 `grade.autoObserve` 取回。现在宿主记录每次观察和执行返回时的观察序号、时间、计数与执行结果。独立评分器校验这些证据与原事件的对应关系，再聚合出统计。验收器还检查每条报告摘要的数值、两次执行的回放成员与固定任务一一对应，并重跑宿主采集。修改自报总数不会改变裁判的分数，丢失观察、调换序号或伪造执行结果会被拒绝。[登记的验证入口](../scripts/verify-long-horizon.mjs)

10 个合成世界、5 种策略的 50 条既有轨迹已全部重跑。7,357 条原动作与既有轨迹、各策略的汇总和比较完全一致。增加的宿主记录覆盖 9,020 次观察和 1,650 次批量执行。原数据没有触发新纠正的错误，因此此次改动提高了验收能力，任务收益没有上调。基准使用脚本策略、虚拟时钟和本地工具模拟。[批次验证记录](../benchmarks/proactive/evidence-upgrade/phase3-batch81/verification.json) · [当前长程报告](../benchmarks/proactive/long-horizon-report.json)

## 复算与回滚

在仓库根目录运行 `node scripts/verify-long-horizon.mjs` 可重算结果并重放所有策略。上一次完整验证覆盖 329 个登记脚本，其中 320 项通过、9 项失败。第 81 批在这次全量验证之后修正了长程评分，长程定向验证为 655 项通过。其余八个原失败项不随本项验收改变状态。[此前全量记录](../benchmarks/proactive/evidence-upgrade/phase3-batch80/full-registry.json.gz) · [历史版本与当前构建的对照复跑](../benchmarks/proactive/evidence-upgrade/phase3-batch80/controlled-replays.json)

历史轨迹、原报告和原源码均保存了原始字节。运行 `python benchmarks/proactive/evidence-upgrade/phase3-batch81/restore.py` 可检查当前状态，加 `--apply` 会还原六个对应路径。恢复工具核对新旧版本摘要，遇到未识别的本地改动会在写入前退出。已在隔离副本演练逐字节恢复并重复执行。上一版报告绑定的是历史 ESM；还原评分文件不会还原应用运行时。[恢复工具](../benchmarks/proactive/evidence-upgrade/phase3-batch81/restore.py) · [源码补丁](../benchmarks/proactive/evidence-upgrade/phase3-batch81/rollback.patch)
