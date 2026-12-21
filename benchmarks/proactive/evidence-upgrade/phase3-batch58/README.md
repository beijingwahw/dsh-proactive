# Batch58：外层进程树费用与预注册分摊

[核算规则、完整结果与限制](../../../../docs/file-lifecycle-envelope-accounting.md)。

- `native-envelope-v1.protocol.json`：采集前固定的代码、外层预算、六臂身份、等分规则和每臂保守归属上限。
- `native-envelope-v1-budget/`：外层原始请求、OS 报告及已关闭预算；费用没有重复加到子账。
- `native-envelope-v1/study/`：受测范围内生成并完成的六个独立学习生命周期、原始文件、决策、消费者及关闭的子预算。
- `native-envelope-v1/study-audit.json`：在外层退出前完成的独立业务复算；最终评分再次从物理证据重算，未直接接受该自报数值。
- `independent-node*-final.json`：跨运行时最终独立重算；`v1` 是完整代码清单检查加固前的结果，执行时冻结源码仍保留在各归档中。
- `cost-node*.json`、`score-faults-node*.json`：每个运行时 9 项计费反例和 9 项外层篡改检查。
- `nested-native-probe/`：原生嵌套并发计量探针，不是业务试验或论文复现。
- `recovery-node*.json`：六组、240 条记录、400 个事件及七个预算根的恢复证据。
- `early-launch-failure.json`：协议尚未写出时，外层控制调用在领取启动许可前失败。费用不可识别，明确排除，没有按零收费。
- `before.json`：新核算器尚未实现时的测试失败，不称为生产缺陷反例。

使用新输出路径复算，原运行不得重放：

```powershell
node scripts/score-file-lifecycle-envelope.mjs benchmarks/proactive/evidence-upgrade/phase3-batch58/native-envelope-v1 <fresh-score.json>
node scripts/run-file-envelope-score-faults.mjs benchmarks/proactive/evidence-upgrade/phase3-batch58/native-envelope-v1 <fresh-faults.json>
node scripts/replay-file-envelope-batch58.mjs <fresh-recovery.json>
node scripts/verify-nested-lifecycle-cost.mjs --report <fresh-cost-checks.json>
```

新采集必须等待 `--prepare <new-root>` 进程确认正常结束，再运行 `--launch <new-root>`；工具返回会话句柄并不代表准备完成。已声明启动、失败或未知的尝试都不能自动重启。

六臂均在注册预算内；完整学习后续 15/16，其余均为 11/16，归属净值相对冻结 +29.21141102、静态 +24.45635212 work-credit。只有一条新合成任务流，没有总体区间、模型调用、缓存基线、跨任务泛化或自动晋升。最外层测量、授权和退出后结算仍未计量，`fullSystemCostsMeasured:false`。
