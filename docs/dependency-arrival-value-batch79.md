# 证据应该提前读，还是等发布时读？

截至 2026 年 12 月 8 日，在 webpack 的 42 周时间外回放中，利用历史发布节奏的策略完成了全部 25 项声明判定，成本 17 个单位，低于五个预注册对照。其余三个面板没能复现这一优势。四面板学习晋升门槛未通过。具体可复用的收益来自相同不可变消费方修订的声明证据，在两个发布密集的面板分别省下 15 和 18 次读取。[逐臂结果](../benchmarks/proactive/evidence-upgrade/phase3-batch79/results.json)

## 哪些操作有运行证据

| 环节 | 本轮核验 | 适用边界 |
|---|---|---|
| Cordis 和文件运行时 | 隔离运行真实插件 apply。文件域在显式配置 valid-config 与检查缓存时，从实际字节生成收据、执行后提交；恢复时从原始观察逐笔验证并重建。发布控制器重新打开后校验原状态。 | 文件缓存每次仍需守卫读取可变文件的全部有界字节。 |
| 研究决策与执行 | 子进程通过项目决策账本在读取前冻结候选、预测、确定性行为分布、预算和时间。操作账本留下租户、读操作、尝试与完成证据。每个答复单独写入排他创建的验收文件。 | 研究程序通过受控 IPC 接收历史事件，没有接入 Cordis 默认信号或生产策略晋升。预测目标是本周是否出现至少一次上游发布。 |
| 结果与学习 | 周末消费已出现的发布事件，更新下一周预测。独立评分器从真实字节和发布时刻重建问题，复核答复文件、原读取、成本和 Brier 分数。 | 目标限定为该修订直接依赖声明允许或拒绝该候选版本。安装、测试与真实业务收益尚缺验证。 |
| 策略发布 | 保持既有策略。研究臂与静态臂均可按需读取或提前读取，执行同一套确定性规则与读取额度。 | 本次没有扩大世界模型、通用技能或多模态能力的运行范围。 |

[文件域运行入口](../src/runtime/file-change-domain.ts) · [发布与恢复](../src/runtime/file-finite-release.ts) · [运行子进程](../benchmarks/proactive/evidence-upgrade/phase3-batch79/review-actor.mjs) · [独立评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch79/score.mjs) · [此前的全链核查](cordis-evidence-architecture-2026-12-06.md)

## 先固定反例，再修改缓存提交

旧实现接到重复操作 ID 时只比对序列化收据。实际反例先完成检查，再沿用原收据并更换发起任务，旧实现接受了第二个归属。命中缓存时，收据中的来源还指向更早的生产者，尤其需要单独认出当前消费方。现在同时检查原始任务、决策、作用域、时间、有界字节摘要及收据语义；合法重试能在来源过期、被逐出及键顺序改变后通过。两种模式下冲突均维持原命中数、未命中数、守卫字节数和操作集。改动保留原有最多 128 个已应用操作的界限和序列化结构。独立故障回归、原有 13 项文件域验证及回滚构建均已执行。[实现](../src/runtime/file-inspection-cache.ts) · [故障回归](../scripts/verify-inspection-receipt-retries.mjs) · [13 项验证](../benchmarks/proactive/evidence-upgrade/phase3-batch79/cache-verification.json)

## 时间、权限与结果

先冻结四个消费方、三个上游、完整周历、预算和判据，再采集上游发布时间。以每周开始时已知的消费方修订为审查对象，按 registry 声明的原始发布时间逐条投递该周内出现的稳定三段版本。每臂先训练 21 周，再评估 42 周，两个阶段各有 63 次读取额度。执行器在提交读决策之后才收到该消费方的声明字节；评估使用的完整上游日历和独立裁判留在宿主。保存了三个完整 registry 响应，独立对照了 571 条版本记录、57 个归档成员与 SHA-512。消费方输入沿用前三份已检查的真实发布快照，测试按时间隔开；这些包名在此前研究中已出现。Mocha 和 Sass 共用 chokidar 的发布流。[冻结协议](../benchmarks/proactive/evidence-upgrade/phase3-batch79/protocol.json) · [上游归档核查](../benchmarks/proactive/evidence-upgrade/phase3-batch79/audit-providers.py)

各臂使用同一声明解释器，没有模型推理调用。主成本为每次读取 1 个单位，若在需求到达时读取再加 1 个等待单位。等待单位是协议价格，机器实测的全程 CPU、墙钟、评估期读取字节和逻辑身份检查均另行报告。不可变发布引用是实验输入；可变文件读取缓存的守卫成本不能用这里的元数据查询替代。一次全套回放产生 2,177 份独立决策收据，重新启动进程并更换全部收据 ID 后，28 条轨迹的语义分数一致。所有策略在 55 个消费方与发布配对上给出正确验收文件，其中 53 项允许、2 项拒绝。所有模型臂共享相同的源字节，收益差来自读取时机。[执行绑定](../benchmarks/proactive/evidence-upgrade/phase3-batch79/run-binding.json) · [独立重算](../benchmarks/proactive/evidence-upgrade/phase3-batch79/score.mjs)

| 消费方 | 评估发布数 | 自适应 | 冻结 | 每周重置 | 打乱反馈 | 静态预读 | 按需缓存 | 每次重读 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| webpack | 25 | 17 | 20 | 20 | 18 | 18 | 20 | 50 |
| stylelint | 28 | 19 | 20 | 20 | 20 | 18 | 20 | 56 |
| Mocha | 1 | 2 | 2 | 2 | 2 | 6 | 2 | 2 |
| Sass | 1 | 2 | 2 | 2 | 2 | 16 | 2 | 2 |

webpack 按需缓存把 25 次读取降至 10 次，13 个判定直接使用了更早一周的来源。stylelint 的相应数字为 28 次降至 10 次和 14 个跨周判定。另两个面板各只有一次需求，按需缓存与每次重读打平。全体面板的严格缓存门槛也未通过。

## 优势为何只出现在一处

webpack 的自适应策略实际读了 12 次，5 次发生在发布到达时。按需策略读了 10 次，全部发生在到达时。自适应多付两次读取，换掉五次等待。即便如此，它对有无发布的周级 Brier 分数为 0.2572，高于冻结策略的 0.2500。stylelint 则从冻结的 0.3227 改善至 0.2578，但静态预读仍少花 1 个单位。在 Mocha 和 Sass 上，42 个评估周都有 41 周没有发布，静态预读分别有 5 和 15 次在评估结束前未被使用。

对已经执行的各臂保持行为固定，令每次冷读的额外等待价为 w。webpack 的自适应、按需和预读成本分别为 12＋5w、10＋10w 和 18。自适应严格优于五个对照的区间只有 0.4＜w＜1.2。stylelint 的三条成本线为 14＋5w、10＋10w 和 18，在 w＝0.8 三者相等。不存在使这条自适应轨迹严格胜过全部对照的非负等待价。这里的连续价格分析为事后诊断，预注册结论使用 w＝1。确定性行为对未选动作的概率为零，单条日志无法识别替代策略收益。表格使用了各臂分别执行的回放。

另做了一个不读取当前声明的标签诊断。在有训练样例的 webpack、Mocha 和 Sass 上，始终猜该消费方训练期多数标签就能猜中评估期全部 27 项。stylelint 的训练期没有事件，该规则对 28 项全弃权。这些猜测都缺少当前声明的来源，不能计入独立验收。四个面板内的评估标签各自只有一个取值，也限制了对判定能力的推断。

## 理论约束与下一项可证伪预测

MemoryArena 把先前任务留下的证据与后续任务的实际行动配对。ATRBench 在当期请求未必需要某条信息时考察是否主动询问，并让将来的任务检验其价值。本实验给所有策略同一个到达后再读的机会，并保留整周没有需求的情形，因此也能测出多余的预读。[He 等，ICML 2026](https://proceedings.mlr.press/v306/he26am.html) · [Wu 等，EMNLP 2026](https://aclanthology.org/2026.emnlp-main.1505/)

Chen 与 Cheng 在 12 月 5 日更新的预印本中，把保存证据的价值定义在可执行行动和未来损失上，报告了强结构对照，以及依赖关系改变后没有复现的大幅增益。Lee 与 Kosorok 区分了廉价代理结果与定义收益的主要结果。本项目同样需要分开记账“有无发布”“答复正确”“等待有多贵”。两篇论文的任务和数据均不能充当该仓库的验收结果。[Situated Memory，v2](https://arxiv.org/abs/2611.37601v2) · [Post-Surrogate Primary-Outcome Acquisition，预印本](https://arxiv.org/abs/2610.06610)

下一项可检验的改动是让决策预测“在当前修订被替换前，提前读取究竟能避免几次付费等待”。在暂不考虑后续再次预读机会的单次选择中，读取成本为 c，冷读额外等待价为 w，需求先于失效出现的概率为 q，提前读取优于仅到达后读取的条件是 q(c＋w)＞c。真实每周都有新的选择机会，因此还需计入等待获得新信息的价值。应固定一次新消费者与时间分割，记录决策当时可见的修订年龄、过去修订间隔和上游到达间隔，比较持久到下次失效的需求预测、已有周预测和按需读取。当前四个面板已暴露答案，可作为开发反例。

## 复算与回滚

在仓库根目录，离线核对收据、完整上游索引、结果文件和九个篡改反例可运行下列命令。审计原 tarball 时可另加 `--archives <缓存目录>` 或 `--fetch`。回放生成的新记录与旧收据各自保留。

```powershell
$study = 'benchmarks/proactive/evidence-upgrade/phase3-batch79'
node --import tsx scripts/verify-inspection-receipt-retries.mjs
node --import tsx scripts/verify-file-inspection-cache.mjs --dist
python "$study/audit-providers.py"
node "$study/score.mjs"
python benchmarks/proactive/evidence-upgrade/phase3-batch80/replay.py .verifier-tmp/batch79-new-run --previous
node "$study/score.mjs" .verifier-tmp/batch79-new-run .verifier-tmp/batch79-new-score.json
```

在本批文件状态上反向应用补丁并重新构建，可撤回运行时代码、回归脚本和注册数量改动，保留评分材料。此前在隔离副本实际执行反向应用，复现旧任务身份反例，重建 ESM 与第 78 批逐字节一致。部署侧无需转换快照格式。回滚会重新引入已复现的归属缺陷。[回滚补丁](../benchmarks/proactive/evidence-upgrade/phase3-batch79/rollback.patch)

```powershell
git apply --reverse --check benchmarks/proactive/evidence-upgrade/phase3-batch79/rollback.patch
git apply --reverse benchmarks/proactive/evidence-upgrade/phase3-batch79/rollback.patch
node node_modules/tsdown/dist/run.mjs src/index.ts --format esm --dts
```
