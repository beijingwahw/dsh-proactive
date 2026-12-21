# 条件变化后，智能体应当依据什么晋升所学策略

2026 年 12 月 8 日。对 dsh-proactive 的方向判断是把“历史经验在什么条件下还能改善下一次选择”作为可检验的能力。一个策略可以在某种等待价格下胜过按需读取，在另一种价格下输给固定预读。上线决策要知道比较对象、适用条件，以及独立核验是否已经完成。

## 论文提供的依据

12 月 1 日发表的 Continual Orchestration Bench 在八类企业工作流上研究历史经验遇到规则变化的情况。作者报告，受测记忆方法最多弥合无记忆基线至最大收益差距的 30%。即使提供相关的历史成功记录，规则改变后收益也下降。该研究每个模型与方法在相应任务流上仅运行一次，规则变化时间固定。由此值得检验的是经验的适用范围，具体优势仍须由项目自己的任务测量。[论文及局限性](https://arxiv.org/html/2612.00604v1)

12 月 1 日修订的系统评估预印本在四类科学任务上组合改变信息、推理、验证、时间和模型。相同配置重跑时，42% 的配置出现了能否完成任务的变化。本批固定归档、行动权限和读取额度，改变等待价格后重新执行选择。12 月 4 日发布的 CASE 预印本用可核验的中间问题测试能力边界。本批借用了从失败产生针对性反例的实验思路，门禁的数值测试使用独立的整数判据。[系统配置评估](https://arxiv.org/abs/2610.01618v2) · [CASE 原始论文](https://arxiv.org/abs/2612.06757)

## 运行时修改

- 独立证据提供方提交候选总收益、对照总收益、差值与门槛。原实现允许差值在绝对误差范围内波动，却直接用提交的差值决定是否超过门槛。例如，两方收益均为 −2、门槛为 0 时，上报的正残差足以批准候选。现在还要用原始两项收益重算，严格超过门槛才能接受。真实的微小正收益仍可通过。[证据校验](../src/policy/goal-evidence.ts)
- 原实现在晋升与重启时将复核返回值按真值判断。一个将来才返回 false 的 Promise，或包含否定结论的对象，都可能立即批准策略。现在同步复核必须返回布尔 true。配置了部署状态查询时，还须读到正确的策略身份及明确确认。候选读回失败时走原有补偿链。[晋升与恢复实现](../src/policy/policy-evolver.ts) · [金丝雀门禁反例](../scripts/verify-goal-policy-gate.mjs)
- 默认 Cordis 装配要求结果绑定实际决策和执行版本。旧 A/B 接口可以按轮到哪个分支接收流量，对已返回的代理分数重新分配归属。严格模式现在拒绝启动这种分流。严格模式恢复旧的活跃实验时归档其已有计数并标为退出，再次重启读取同一份档案。普通模式仍可运行原有 A/B。[严格模式回归](../scripts/verify-canary-evidence.mjs)

目标收益核验需要宿主配置独立证据提供方。默认 Cordis 的工具完成与质量反馈用于运行健康判断。文件域集成测试实际切换查询程序、读取验收文件、回滚并重启，覆盖了配置目标核验的路径。[ESM 文件域验证](../benchmarks/proactive/evidence-upgrade/phase3-batch84/file-goal-dist.json)

## 等待价格改变后的实际结果

选取第 82、83 批已研究过的全部八组归档。预先为此次比较固定两个价格、六种策略及通过条件。每个价格均重新启动训练和评估子进程，每项运行有独立的真实决策凭据、工具读取与验收文件。总计 96 次执行。每次读取计 1 单位，发布到达后才读再付表中价格。等待价格是实验设定。[冻结协议](../benchmarks/proactive/evidence-upgrade/phase3-batch84/protocol.json) · [独立评分器](../benchmarks/proactive/evidence-upgrade/phase3-batch84/score-prices.py)

| 每次冷读取的额外成本 | 完整学习 | 冻结学习 | 打乱反馈 | 只看公开发布 | 固定预读 | 按需读取 |
|---:|---:|---:|---:|---:|---:|---:|
| 0.5 | 23.5 | 23.5 | 23.5 | 23.5 | 26 | 25.5 |
| 2 | 31 | 38 | 31 | 31 | 26 | 51 |

两个价格下，每种策略均面对同样的 79 次评估发布，75 次可以验收，另 4 次缺少直接依赖声明，集中于 eslint-webpack-plugin。表中包含为这些发布实际发生的成本。每个价格有 7 组完成验收但未超过全部对照，另 1 组覆盖不足。严格晋升门槛共 0/16 通过。[逐组成本、验收数与选择](../benchmarks/proactive/evidence-upgrade/phase3-batch84/results.json)

高等待价格下，对冻结学习的 7 单位优势全部来自 postcss-preset-env。在该组，完整学习花费 18，冻结学习花费 25，固定预读花费 14。降低等待价格后，完整和冻结均为 12，固定预读为 14。完整学习在这组有 9 个周初改变了是否预读的选择。比较使用的是相同发布时间上的独立执行，能说明成本结构改变了动作与对照排名。这些已看过的归档不能提供新任务上的泛化估计。[两档价格下的原始执行](../benchmarks/proactive/evidence-upgrade/phase3-batch84/runs)

## 回归与复现

独立整数判据生成的 1,890 个合成边界案例中，有 405 个应获批准。旧实现错误放行 81 例。修复后误放行和误拒绝均为零。这是指定输入集合上的错误计数。目标门禁 19/19、严格金丝雀 13/13、构建后的文件域集成 11/11 通过。TypeScript、ESM、公开 ABI 检查和原有普通 A/B 回归通过。本批执行的是定向回归。[修复前后记录](../benchmarks/proactive/evidence-upgrade/phase3-batch84/verification.json)

```powershell
$b = 'benchmarks/proactive/evidence-upgrade/phase3-batch84'
node --import tsx "$b/threshold-cases.mjs"
node --import tsx scripts/verify-goal-policy-gate.mjs --dist
node --import tsx scripts/verify-canary-evidence.mjs
python -B "$b/score-prices.py"
node "$b/run.mjs" .verifier-tmp/price-repeat
python -B "$b/score-prices.py" --runs .verifier-tmp/price-repeat --out .verifier-tmp/price-repeat/results.json
```

回滚补丁仅涉及两个运行时源文件。在隔离副本中已反向应用并逐字节核对修复前源码，独立整数测试重新出现原来的 81 个错误放行。回滚代码会恢复旧门禁行为，已经归档的 A/B 历史是已发生的决策记录。[回滚补丁](../benchmarks/proactive/evidence-upgrade/phase3-batch84/rollback.patch)

```powershell
git -c core.autocrlf=false apply --reverse --check benchmarks/proactive/evidence-upgrade/phase3-batch84/rollback.patch
git -c core.autocrlf=false apply --reverse benchmarks/proactive/evidence-upgrade/phase3-batch84/rollback.patch
npm run build
```
