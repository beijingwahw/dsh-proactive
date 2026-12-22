# Current frontier entrypoint

[当短期和长期预测一起出错](terminal-hull.md)说明如何用已核验的终局判断两个模型是否都有遗漏，并单独核算转移预测与放弃查证的价值。仅供离线研究，默认关闭，尚未运行。

[查证哪份文件，才能改善接下来的选择](paired-source.md)比较两路查证对本次和下次行动的价值，记录长期与短期预测的分歧是否改变实际购买。仅供离线研究，默认关闭，尚未运行。

[当旧经验开始失效，又重新适用](switching-memory.md)介绍如何让长期和短期预测共同决定是否查证，并把保留反馈的价值与规划的价值分开计算。仅供离线研究，默认关闭，尚未运行。

[在下一段任务开始前决定保留哪些经验](prospective-prior.md)将选择与后续评价分开，在第三段剩余额度内选择是否复核一条历史读数，第四段分别核算选策略与复核的价值。默认关闭，尚未运行。

[一次查证对后续任务的价值](history-transfer.md#一次查证对后续任务的价值)介绍六种规则在共享证据下的整段比较，以及只允许额外复核一个读数时如何衡量选择错误的最坏损失。该分析只用于已核验的历史档案，尚无实测收益。

[过去学到的变化速度，会改变下一次查证吗](history-transfer.md)说明四段按时间排列的历史如何进入同一条执行路径，以及如何分开比较预测、查证、文件选择和条件收益。新增协议默认关闭，尚无实测结果。

[剩余预算还能否支持一次有效比较](single-route.md#先判定剩余预算还有没有机会支持研究目标)介绍单路径学习的可选停采条件、查证与选路如何共用样本，以及如何从已执行事实重建学习状态。文中列出相关预印本和适用边界。尚无本轮实测收益。

[让撤销在重启后仍然有效](single-route.md#让撤销在重启后仍然有效)记录了配对晋升接口可选的 SQLite 存储方式、并发写入条件和回退边界。该接口独立于单路径采集，默认不启用。

[让过去的反馈在下一次分配前发挥作用](shadow-veto.md)说明如何在双文件研究宿主按固定顺序保存六种建议、重新核对完整前缀并区分重复日历与首次接触。建议没有执行权限。未运行、编译或评分。

[怎样知道系统错过了一次值得买的查证](first-veto.md)记录首次否决前的共同历史、参考策略的随机结果、到日历末尾的净收益和跨批次学习对照。新增可选离线协议，尚无本轮实测结论。

[这次查证，值得占用下一次的额度吗](forecast-release.md)介绍新版两步购买决策、先登记预测再分发随机数、按真实付费比例评分和否决机会的收益边界。仅双文件域可选，未执行或评分。

[把查证和学习分开计价](signal-release-trial.md)介绍三种随机分配、后继决策重建和按预登记顺序汇总的入口。同一任务上分开报告改变查证、改变动作和改变净收益。短预算有明确的不可达条件。默认关闭，未运行或评分。

公开入口增加 `SIGNAL_RELEASE_TRIAL` 和 `needsTrialDraw`。后者在评估期的查证策略开启时使用，旧的 `trialOpportunity` 只判断配对时机和可用额度。同步在[接口清单](../scripts/lib/approved-root-exports.mjs)列明信号版本常量、`priceActiveInformation`、`boundSignalGain`、`downstreamValue`、`forecastSignalWindow`、`planSignalRead`、`signalResponse`、`signalResponses`、`matchesSignalResponse` 和 `matchesTrialQuery`。保留原始接口快照。

[同样是 90% 的一致率，哪次查证值得买](age-guarded-query.md)说明双文件域按预定延迟学习证据可靠性、按实际动作收益决定是否查证，并为长期未复查的来源保留回访机会。默认关闭，未运行或评分。

[前沿理论映射](frontier-research.md)列出任务导向实验设计、外部行动者风险、稳健主动设计和多源工具选择与当前实现的对应关系，并标明仍未验证的门槛。

[下一次决策能从这条证据中赚回多少](downstream-query.md)记录按后续决策净收益选择来源的实现，包含同一历史下的局部对照、整段策略对照和缺失证据的可行范围。可选源码，尚无运行或评分结论。

[有限的查证机会，应该分给哪份文件](directed-query.md)记录依据决策分歧调整查证概率的实现，以及如何在局部和整个时间段分别估计信息价值。默认关闭，尚无运行或评分结论。

[当证据的有效期也不确定，哪一次查证值得付费](guarded-query.md)记录双文件域的稳健查证、按时间逐次替换策略的收益归因，以及共同抽签下的收益分布。默认关闭，未运行或评分。

[学习每个证据来源能信多久](renewing-channel.md)记录双文件域的时效学习、付费查证估价和后续任务归因。新路径保留四种固定变化率和等权混合的行动前预测，并追踪何时学习变化速度会改变实际决策。默认关闭，尚无本轮执行或收益结论。

[一次查证怎样影响后续任务](paired-query-trial.md)记录双文件域新增的三选一随机分配、缺失信号下的收益范围和追到任务结束的学习归因。默认关闭。未运行试验或评分，没有新增收益结论。

[提前读取能改善哪些后续决策](adaptive-signal.md)记录第二版双文件决策。它将提前信号与最终版本分开，分别估计即时收益、证据学习价值和保留配额的价值。新增跨周面板和两条对照，当前没有运行或评分结论。

[证据能用多久，下一次查证留给谁](adaptive-window-budget.md)记录双文件任务中新接入的决策与独立评分路径。当前只完成源码改动，尚无本轮运行结果，默认策略不变。

根入口清单补录 `deriveClockBound`、`anchorRunEndAtMs`、`isWithinClockBound` 和 `evaluateActiveInformationValue`。后者仅在增量可以确定为单点时给出数值期望。读取 `expectedDelta` 的调用方需要处理空值。轨迹日志的 `hashAt` 供消费方核对游标与裁剪边界。

[查证何时能改善决策](evidence-reliability.md)记录可靠性学习、行动和查证联合规划、跨文件学习与隐藏结果推断的四轮实验。新算法修复了一类无效付费，在新八批合成任务上比直接前版净增 31.5 分，落后单文件对照 315 分。保留默认策略。

[第三批文件任务](evidence-stream.md)用同一份训练记录比较 12 种策略。新模型在禁查时比原完整学习多达成 11 次。付费查证与持续学习的独立增量均未通过验收。默认策略不变。

[训练成本与后续决策实验](evidence-investment.md)将训练时放弃当前收益的代价纳入报价。两批冻结任务分别核算训练、后续行动和付费查证的增量，保留未触发查证的失败样本。

[跨组证据实验](evidence-renewal.md)让文件策略从验收结果估计旧规律仍然适用的概率和变化速度。报告同时列出查证收益、训练代价、最强对照和失败样本。仅在显式配置下启用。

See [the four-window file experiment](evidence-horizon.md) for the opt-in training and observation policies, separate collection and sensing costs, independent replay, and the reversal failure. The result is specific to fixed synthetic tasks.

本仓库的主动智能主线现在收敛为一条可核验闭环。

## 延迟互补证据试验

`evidence-synergy.v1` 是文件域的显式实验开关。它把一次查证建模为一个跨窗口的互补证据实验，冻结候选集合、行为概率、原始预测、预算和策略版本，等目标窗口结算后才更新后验。`evidence-synergy-myopic.v1` 是不允许跨组学习的对照。实现和独立评分器分别位于 [`file-evidence-synergy.ts`](../src/runtime/file-evidence-synergy.ts)、[`evidence-synergy-oracle.mjs`](../scripts/evidence-synergy-oracle.mjs) 和 [`verify-file-synergy.mjs`](../scripts/verify-file-synergy.mjs)。

本轮重跑固定任务哈希为 `71525a62435417cb87dbf86eaccad997385e87435833ae54b3edb845e049e582`，共 320 条评估序列。重跑后的净值仍显示稳定关联为正、反转与空关联为负，完整结果归档于 [`file-synergy-v1`](../benchmarks/proactive/evidence-upgrade/file-synergy-v1/)。

这项设计来自近期主动特征获取与贝叶斯实验设计的共同结论。互补信息只有在下游行动价值足够高时才值得购买，[SynAFA 的研究](https://arxiv.org/abs/2609.32301)也报告了信息指标与固定决策器效用可能脱钩。[MA-BED](https://arxiv.org/abs/2612.11654) 支持把中间行动和损失纳入实验设计。[ARED](https://arxiv.org/abs/2612.11038) 强调在模型失配时直接针对行动鲁棒性，[usage-aware BED](https://arxiv.org/abs/2610.22032) 则要求设计显式考虑下游使用者。

固定的 5 条件、8 次重复、8 条独立序列共 320 条评估序列由 [`file-synergy-panel.mjs`](../scripts/file-synergy-panel.mjs) 生成。稳定关联和轻噪声条件保留了完整学习、单组学习、禁用读取、冻结、重置、打乱反馈、静态、旧分区策略和屏蔽内容对照。反转条件产生明显负迁移，空关联条件没有被计为收益。首批真实磁盘运行包含 36 个窗口、重启检查点和 8 类收据篡改，`verify-file-synergy.mjs` 通过。该结果只证明一个固定文件域反例上的闭环正确性，不能证明跨任务泛化，也没有自动晋升策略。

低变化率的反例已固化。读取价格会同时乘以输入可用率、目标变化率和可验证结果可得率，历史组长度与当前窗口严格对齐。未知结果不能作为失败或成功学习，恢复先保留原始收据。回滚时关闭 `evidence-synergy.v1`，让已在途操作完成对账，再为新任务选择既有版本。旧状态不能直接载入此实验版本。

```text
observation
  -> decision receipt
  -> operation identity and attempt ledger
  -> tool result or explicit unknown
  -> verified outcome
  -> learning event with the original forecast
  -> bounded rollback or promotion review
```

## Active runtime surface

- `CounterfactualDecisionLedger` freezes the candidate set, policy version,
  action-before probabilities, context and budget before dispatch.
- `OperationLedger` keeps the tenant, operation instance, legal occurrence and
  independent attempt identities. An unknown result is reconciled before a
  retry, and a known effect cannot be demoted by a later timeout.
- `PlasticityLoop` consumes only the original forecast, keeps a durable event
  cursor, and restores a complete checkpoint when a bounded learning batch
  fails its probe.
- `InspectionReserve` is the independently replayed research domain for
  decision-informed evidence acquisition. It is not a production promotion.
- `ExecutionStateTree` keeps active, failed, unknown and revised execution
  branches separate. Only `goal-verified` evidence with independent
  confirmation can produce promotion evidence.
- `exportFileTrajectory(snapshot)` exposes a read-only, hash-chained
  settlement view with the frozen action, original/query receipts, operation
  attempts and raw-evidence digests. Its cursor is explicitly
  `record-ordinal`, so it is suitable for independent scoring and restart
  comparison, but it does not claim a durable high-throughput event stream.
- `FileTrajectoryJournal` is the explicit durable bridge for that export. It
  binds source identity to the tenant, task and business operation instance.
  A late result is a new revision, so the original unknown fact remains in the
  append-only hash chain,
  a cursor gap after pruning and a retained idempotency digest across restart.
- `FileTrajectoryRuntime` binds that journal to a real domain snapshot provider
  through explicit `sync()`, `after()` and `restore()` operations. It leaves
  the default domain checkpoint schema unchanged.

这些控制平面组件均从 `src/index.ts` 以增量、可选方式导出。默认 Cordis
管线保持不变。

## Evidence boundary

The current B181 result demonstrates semantic replay and recovery, while its
promotion and learning gates remain closed. Its reserve path beats `never` in
the frozen replay but does not beat `support` and has no identified offline
policy effect. Timing-only contrasts are not treated as information gains.

Run the independent verifier from the repository root.

```powershell
python -B scripts/verify-inspection-reserve-batch181.py
npm run verify:execution-state
npm run verify:file-trajectory
npm run verify:file-trajectory-journal
npm run verify:file-trajectory-runtime
npm run verify:file-trajectory-runtime-live
npm run verify:file-trajectory-batch
npm run verify:file-trajectory-paired
npm run verify:file-trajectory-world-model
node scripts/score-file-trajectory.mjs <trajectory-export.json>
```

The historical batches and their frozen manifests are retained as immutable
audit inputs. They are not active runtime entrypoints and are not evidence of a
production capability by themselves.

## Current research boundary

The generic POMDP consultation, active-inference helpers, generic world-model
learning and deliberation skill settlement are still advisory or library-level
surfaces. The file-change domain is the only existing domain with a fuller
trajectory path. Its next required bridge is action-to-state transition
learning with time-split prediction checks and an outcome ledger that carries
verified-goal evidence into policy evaluation. Until those checks pass, no
long-term policy advantage is identifiable.

The independent trajectory scorer preserves unknown behavior probabilities and
reports `identifiable: false` when support or effective sample size is
insufficient. It scores the frozen action-before prediction and only counts
independently verified goal outcomes toward policy value.

It also separates a policy return estimate from a policy-effect claim. The
single-policy score reports support, ESS, bounded return and real costs while
marking the effect as unidentifiable without a comparator. The independent
`compareFileTrajectories` path only reports a paired policy delta when both
exports share tenant identity, task identity, frozen baseline, task window and
independently recomputed raw outcomes.

The paired delta is descriptive. A caller flag cannot establish random
assignment. Comparisons require matching raw file worlds and complete task
sets. The target-action estimator requires support on every logged history
and refuses post-inspection conditioning on a precommitted action.

The randomized information scorer now requires a frozen evaluation policy,
the recorded host lottery source and numerator, exactly one active query arm,
matching 0.5 propensities, and an independently recomputed trajectory outcome.
It rejects a draw mismatch, unknown cost, unsupported task state or missing
operation evidence. This prevents an adaptive post-treatment policy from being
mistaken for an information experiment.

`FileTrajectoryWorldModel` is now a real-trajectory adapter for the existing
world-model learner. It reconstructs state from raw file bytes, binds actions
to frozen receipts, learns transitions from the training time split, and scores
later transitions out of sample. It rejects invalid evidence, unknown states
and actions, and tampered export chains. It remains an analysis adapter and
does not silently change production policy selection. Its snapshot carries a
digest of the training transition evidence, and restore relearns the numerical
model before accepting it. For prospective checks call `predict(tenantId,
receipt)` before dispatch and pass those forecasts to `score(exported,
forecasts)`. The separate training and evaluation roots in the regression
produced four held-out forecasts with transition Brier 2/9 and goal Brier 0.
The export alone cannot attest the external storage time of those forecasts.

It also rejects missing action-before predictions or cost fields, validates
time-split boundaries when supplied, checks that the selected action is in the
recorded support, and reports a bounded verified-change return. A policy-effect
comparison remains explicitly unidentifiable without a counterfactual
comparator.

The batch regression now exercises two training and four evaluation tasks in
the real `FileChangeDomain`. It obtains an independently recomputed
identifiable evaluation score with action probabilities, effective sample
size, costs, categories and verified-goal rate. This is a semantic regression
fixture, not evidence of a durable policy improvement.

The paired regression runs the same six tasks through `full` and `static`
arms. Both arms currently score 0.5 verified-change rate and the paired delta
is 0. The result is a baseline and a failure case for the learning hypothesis,
not evidence that learning has improved the policy.

## First independent learning and transfer result

The fixed-task skill-transfer protocol was executed with real local file effects,
identical zero-token resources and an independent scorer. All six arms stayed
within their task budgets. The cold arm verified 14 of 20 target goals, while
full, frozen, shuffled and static transfer arms each verified 5 and reset
verified 2. The source training result therefore failed to improve this fixed
distribution-shifted target suite. The result is retained as a rollback and
failure-boundary case. It does not support automatic promotion or a claim of
long-term learning benefit.

The active information regression records four verified query labels with a
mean decision increment of zero and a cost of 0.4 work-credit per query.
Information acquisition is charged as a cost until a randomized paired
evaluation demonstrates a verified downstream benefit.

The randomized information regression uses a frozen host lottery with
propensity 0.5 for query versus no-query, retains the lottery source and
numerator in each receipt, and scores raw file outcomes with an independent
scorer. After eight training tasks, the evaluation has 64 pre-registered
tasks with 38 query and 26 control rows. The scorer reports arm-level verified
goal and net-value contrasts, while refusing a causal policy claim because a
JSON export cannot independently prove that the lottery source was external
and unconditioned on hidden task outcomes. The result is a mechanism diagnostic,
not a deployment effect or cross-domain policy guarantee.

## Adaptive transfer gate

`FileChangeLearner` now exposes an opt-in `adaptive` mode. It imports a skill
as a prior, freezes the action-before receipt, scores verified target outcomes
prequentially with a bounded Brier gate, and records the gate state in the
decision context. After two consecutive high-error target outcomes it opens a
local regime, preserves the audit and calibration history, resets stale local
predictors, and keeps the registered orthogonal preference for all later
evaluation actions. This persistent v1 preference is retained for replay.
The reset never invents a result and never erases the original execution
facts.

The recovery regression also reopens the domain midway through the same
trajectory. It compares the frozen action, raw and conditional predictions,
behavior probabilities, policy version, world forecast and regime receipt,
then independently recomputes the file outcome. UUIDs and elapsed wall-clock
fields are excluded because they are runtime identities rather than decision
semantics. A tampered `preferred` regime field is rejected during recovery.

The independent fixed-drift file regression uses 12 source tasks and 16 target
tasks with identical local execution and host action entropy. It scored
`adaptive=13/16`, `full=10/16`, `static=0/16`, and `cold=14/16`. This is a
bounded synthetic mechanism test with real file effects. It demonstrates a
useful transfer-recovery case and a one-goal gap to cold, while providing no
population-level causal claim. The adaptive gate is therefore opt-in and has
no automatic policy-promotion path.

The same regression includes a stable-target control with the source regime
unchanged. It scored 16/16 and kept the adaptive gate closed with zero drift
failures. This guards against turning every verified failure or ordinary
target-domain trajectory into a change-point signal.

A separate pre-registered multi-trajectory verifier covers stable, immediate
reversal and delayed reversal targets. It reports 16/16 with the gate closed
for stable, 13/16 with the gate opened after two settled failures for immediate
reversal, and 13/16 with the gate opening after delayed reversal evidence. This
is stronger than a selected single trajectory while remaining a mechanism
study rather than a population-level causal estimate.

This architecture is organized around a provenance-first control loop. A
portable skill is treated as a prior with declared scope, every target action
is preceded by a frozen prediction and behavior probability, drift is detected
from settled verified outcomes, and recovery changes only the local regime.
Generic POMDP, active-inference and world-model APIs remain advisory until a
domain supplies the same receipt, support, time split and independent scoring
contracts.

## Reversible transfer and the value of a later decision

The opt-in `coupled-task-evidence.v1` filter uses a 12-cell joint posterior
for two configuration roles. With `informationLookahead: 'locked-successor.v1'`
the domain stores the action-stage draw before purchasing a read. The read
can change the current forecast and the *next* action. The study reports
ten study arms and eight matched two-window worlds, including negative returns.
See [the design, raw numbers and rollback instructions](coupled-learning.md).
Run `node --import tsx scripts/verify-file-coupled-learning.mjs` to reproduce.
An interrupted aggregate run keeps a separate progress log under
`.verifier-tmp/verify-<uuid>.log`. Only a final record with `passed: true`
certifies the selected inventory, which may be a single script.



## 文件轨迹晋升证据边界

新增的 `FilePolicyPromotionEnvelope` 是文件域的显式、可选晋升证据提供器。它绑定租户、候选与基线的实际策略版本、同序任务集合、事件哈希链、独立评分器的支持域与有效样本量、已知工作积分成本和有界回报。评分器必须声明因果效应可识别并携带预注册设计摘要，描述性配对差值不能进入晋升。缺失结果、未知行为概率、支持不足、成本未知或版本错配只返回 `unidentifiable`。候选回报下界没有严格超过基线回报上界和预注册门槛时不会接受。该组件只生成 `GoalEvidenceVerdict`，不会自动部署、改变 Cordis 默认路径或把工具完成兑换为目标达成。显式回滚与快照恢复均保留证据身份。

独立回归为 [`verify-file-policy-promotion-envelope.mjs`](../scripts/verify-file-policy-promotion-envelope.mjs)，运行 `node --import tsx scripts/verify-file-policy-promotion-envelope.mjs`。它覆盖接受、版本和任务身份绑定、未知/支持/成本拒绝、重启重放、哈希篡改和回滚。该边界仍不构成跨任务或自然部署收益证明。

`FileTrajectoryPolicyConsumer` 现在通过 `beforeCommit` 钩子把独立主机核验的目标事件交给宿主事务。`FileTrajectoryPolicyLearningBridge` 将学习状态、已应用事件索引和稳定游标作为一个恢复快照提交。持久化失败时三者均保持旧值，重启后同一事件可重放而不会重复计入。工具完成、未知结果、人工确认、取消和 `Promise` 返回值都不会进入该学习馈送。回归脚本为 [`verify-file-trajectory-policy-learning-bridge.mjs`](../scripts/verify-file-trajectory-policy-learning-bridge.mjs)。

真实文件域入口现已提供 `FileChangeDomain.syncTrajectory` 与
`syncTrajectoryAndLearn`。它们只在域快照完成结算后同步到稳定日志，再交给上述独立核验学习桥，避免把导出器误当成运行时学习。批次回归直接沿该入口验证目标事件计数、实际策略版本归因和重复消费幂等。

`evaluateActiveInformationValue` 把主动观测、询问、等待或低风险实验的报价固定在行动前上下文。它要求候选集合、获取行为概率、每个结果分支的概率来源与证据摘要，以及包含执行、等待、失败和核验成本的下游净回报区间。只在信息后的风险下界严格超过基线回报上界和门槛时选择获取。缺少行为概率或分支支持时返回 `unidentifiable`，不会补成均匀分布。该模块只提供可验证的选择门，不宣称任何环境中的普遍信息价值。回归脚本为 [`verify-active-information-value.mjs`](../scripts/verify-active-information-value.mjs)。
