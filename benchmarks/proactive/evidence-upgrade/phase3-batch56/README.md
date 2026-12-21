# Batch56：候选筛选、恢复与结果预测的论文复核

研究结论、采用边界和下一步见[设计文档](../../../../docs/proactive-candidate-value-review-2026-12-06.md)。四篇新增一手预印本，一篇已读正式 ICML 论文复核；不声称穷尽文献、复现作者实验或建立生产优势。

验证对象分开保存：

- `sources.json`：版本、出版状态、阅读范围。
- `mechanism-node22.json`、`mechanism-node24.json`：七个独立有限机制诊断；模型调用和真实业务动作均为零。
- `native-independent-node22.json`、`native-independent-node24.json`：独立复算历史 batch53 原生文件试验，不是新试验。原有共享前缀、样本量与计量缺口保留。
- `baseline.json`：本轮前 730 个源码、构建、既有脚本及历史验证清单的内容指纹。只用于确认没有改动，不替代数值和物理状态检查。
- `validation-summary.json`、`progress.json`：跨 Node 数值比较、文件保护与后续验收边界。

在仓库根目录用一个新的输出路径运行；脚本拒绝覆盖报告：

```powershell
node scripts/run-candidate-value-review.mjs <fresh-mechanism-report.json>
node scripts/score-file-generation-native.mjs benchmarks/proactive/evidence-upgrade/phase3-batch53/native-generations-v2 <fresh-native-score.json>
```

Node 22 可执行文件：`C:/Users/28646/AppData/Local/Programs/cursor/resources/app/resources/helpers/node.exe`。本轮没有生产迁移、不修改历史运行状态、不重放业务操作，也没有新增模型或工具权限。既有完整验证注册表没有重新执行。

撤回本轮研究建议不会改变运行行为。保留所有历史费用、操作事实和投递凭据；后续筛选器的负结果也需要保留。
