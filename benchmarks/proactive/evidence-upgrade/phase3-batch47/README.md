# 剩余信息与方案比较

截至 2026-12-06 的论文取舍见仓库 `docs/proactive-residual-information-review-2026-12-06.md`。

`mechanisms-node22.json` 和 `mechanisms-node24.json` 是四个精确合成机制、五种策略的全分布数值计算。真实模式只供独立评分器使用；策略输入仅有观测状态、剩余任务数与声明模型。自报分数不参与评分，四种无效凭据被拒绝。它不是生产策略回归、模型训练成果或原生成本试验，不提供总体统计优势。

复现：`node scripts/run-residual-information-review.mjs <new-output.json>`。报告路径必须不存在。无需网络或额外依赖，无业务副作用。

`baseline.json` 记录研究开始时的 224 个源码、构建及配置文件；最终逐项核对见 `validation-summary.json`。上批真实负例和恢复验证已收尾，本批不修改生产逻辑。整体研究目标仍未完成。
