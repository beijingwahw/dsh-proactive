# 前置采集预算与真实负例

规范原生准入为 `native-admission-v1`，预算根为 `native-budget-v1`。独立 `native-score-node22.json`／`native-score-node24.json` 数值一致：基线与候选目标均为 2/2，候选额外取证后净差 −1.62087095 work-credit。候选被拒绝，部署保持 baseline；没有重复抽样直到正值。

`native-faults-v1/results.json` 保存三个独立基础设施探针。非零退出与超时有真实进程成本，启动失败成本未知；业务状态均未核实，预留保持，重新启动被拒绝。它们不属于准入重试，不提供目标奖励。

`before-semantic.json` 为先行四项失败；`before-input-counterexample.json`、`before-chronology-counterexample.json` 为先写入后拒绝导致账本不可读的反例。最终源码／构建的 24 项预算检查和五项集成检查采用 `after-*-final*.json`、`integration-final-*.json`；中间报告保留。两个 `independent-audit-node*.json` 各拒绝 11 种篡改，并独立重算真实故障费用。

`recovery-clock-failure.json` 记录历史回放脚本过期假设的修正，原证据没有改变。`recovery-node*.json` 与 `related-summary.json` 检查状态恢复和相关旧回归；`batch38-score-current.json` 保留旧负结果重算。最终清单见 `validation-summary.json`，剩余计划见 `progress.json`。

契约及回滚在仓库 `docs/file-collection-budget-contract.md`。外层宿主与最后授权成本仍未全覆盖，失败收集的通用业务对账器、稳定结果流及跨代学习仍待接通。整体研究目标未完成。

Node 22／24 各逐值恢复 179 个状态、4,566 条记录、22 个发布日志和六个采集预算根；154 项相关回归通过。`native-source-archive.json` 对应 `native-source-snapshot/` 的 224 个实测版本文件。最终加固运行时与实测版本分别记录，归档不改变原始结果。
